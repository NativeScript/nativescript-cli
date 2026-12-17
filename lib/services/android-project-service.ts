import * as path from "path";
import * as shell from "shelljs";
import * as _ from "lodash";
import * as constants from "../constants";
import * as semver from "semver";
import * as projectServiceBaseLib from "./platform-project-service-base";
import { DeviceAndroidDebugBridge } from "../common/mobile/android/device-android-debug-bridge";
import { Configurations, LiveSyncPaths } from "../common/constants";
import { getShortPluginName, getUniqueAarNames, hook } from "../common/helpers";
import { performanceLog } from ".././common/decorators";
import {
	AndroidPluginBuildLocation,
	IProjectData,
	IProjectDataService,
	IValidatePlatformOutput,
} from "../definitions/project";
import {
	IPlatformData,
	IBuildOutputOptions,
	INodeModulesDependenciesBuilder,
	IPlatformEnvironmentRequirements,
	IValidBuildOutputData,
} from "../definitions/platform";
import {
	IAndroidToolsInfo,
	IAndroidResourcesMigrationService,
	IOptions,
	IDependencyData,
} from "../declarations";
import { IAndroidBuildData } from "../definitions/build";
import { IPluginData } from "../definitions/plugins";
import {
	IErrors,
	IFileSystem,
	IAnalyticsService,
	IDictionary,
	IRelease,
	ISpawnResult,
} from "../common/declarations";
import {
	IAndroidPluginBuildService,
	IPluginBuildOptions,
} from "../definitions/android-plugin-migrator";
import {
	createGradleFacts,
	getGradleFactsFilePath,
	serializeGradleFacts,
} from "./android/gradle-facts";
import { IFilesHashService } from "../definitions/files-hash-service";
import {
	IGradleCommandService,
	IGradleBuildService,
} from "../definitions/gradle";
import { IInjector } from "../common/definitions/yok";
import { inject } from "../common/di";
import { injector } from "../common/yok";
import { AndroidPluginMirrorService } from "../contracts/internal/android-plugin-mirror-service";
import { NativeFileHashesMemo } from "../contracts/internal/native-file-hashes-memo";
import { IProjectChangesInfo } from "../definitions/project-changes";
import {
	DEV_CLEARTEXT_MARKER,
	devCleartextManifest,
	hasDevCleartext,
	needsDevCleartext,
	withDevCleartext,
} from "./android/dev-cleartext-manifest";
import { INotConfiguredEnvOptions } from "../common/definitions/commands";

interface NativeDependency {
	name: string;
	directory: string;
	dependencies: string[];
}

interface IAndroidPluginLocation {
	/**
	 * For a plugin without aar sources, the name its aar would get if it had
	 * some: such plugins take no part in making aar names unique.
	 */
	aarName: string;
	packageDir: string;
	/**
	 * Where Gradle reads the plugin's Android files and where its aar is built to.
	 */
	nativeDir: string;
	/**
	 * Set when plugins are built in platforms/android.
	 */
	mirrorDir?: string;
}

interface IAndroidPluginLayout {
	key: string;
	platformDir: string;
	pluginBuildLocation: AndroidPluginBuildLocation;
	plugins: Map<string, IAndroidPluginLocation>;
	/**
	 * Plugins whose mirror changed since they were last prepared.
	 */
	changedMirrors: Set<string>;
}

//
// we sort the native dependencies topologically to make sure they are processed in the right order
// native dependenciess need to be sorted so the deepst dependencies are built before it's parents
//
// for example, given this dep structure (assuming these are all native dependencies that need to be built)
// (note: we list all dependencies at the root level, so the leaf nodes are essentially references to the root nodes)
//
//   |- dep1
//   |- dep2
//   |- |- dep3
//   |- |- dep4
//   |- |- |- dep5
//   |- dep3
//   |- dep4
//   |- |- dep5
//   |- dep5
//
// It is sorted:
//
//   |- dep1
//   |- dep3
//   |- dep5
//   |- dep4        # depends on dep5, so dep5 must be built first, ie above ^
//   |- |- dep5
//   |- dep2        # depends on dep3, dep4 (and dep5 through dep4) so all of them must be built first before dep2 is built
//   |- |- dep3
//   |- |- dep4
//   |- |- |- dep5
//
// for more details see: https://wikiless.org/wiki/Topological_sorting?lang=en
//
function topologicalSortNativeDependencies(
	dependencies: NativeDependency[],
	start: NativeDependency[] = [],
	depth = 0,
	total = 0, // do not pass in, we calculate it in the initial run!
): NativeDependency[] {
	// we set the total on the initial call - and never increment it, as it's used for esacaping the recursion
	if (total === 0) {
		total = dependencies.length;
	}

	const sortedDeps = dependencies.reduce(
		(sortedDeps, currentDependency: NativeDependency) => {
			const allSubDependenciesProcessed = currentDependency.dependencies.every(
				(subDependency) => {
					return sortedDeps.some((dep) => dep.name === subDependency);
				},
			);
			if (allSubDependenciesProcessed) {
				sortedDeps.push(currentDependency);
			}
			return sortedDeps;
		},
		start,
	);

	const remainingDeps = dependencies.filter(
		(nativeDep) => !sortedDeps.includes(nativeDep),
	);

	// recurse if we still have remaining deps
	// the second condition here prevents infinite recursion
	if (remainingDeps.length && sortedDeps.length < total) {
		return topologicalSortNativeDependencies(
			remainingDeps,
			sortedDeps,
			depth + 1,
			total,
		);
	}

	return sortedDeps;
}

/**
 * Plugins may compile against @nativescript/core's aar without declaring a
 * dependency on it (`nativescript.plugin("@nativescript/core").artifacts`), so
 * core and its own native dependencies are prepared before everything else.
 * Keeps the topological order within both groups.
 */
function withCoreFirst(sortedDeps: NativeDependency[]): NativeDependency[] {
	const byName = new Map(sortedDeps.map((dep) => [dep.name, dep]));
	const coreClosure = new Set<string>();
	const visit = (name: string) => {
		if (coreClosure.has(name) || !byName.has(name)) {
			return;
		}

		coreClosure.add(name);
		byName.get(name).dependencies.forEach(visit);
	};
	visit(constants.SCOPED_TNS_CORE_MODULES);

	return [
		...sortedDeps.filter((dep) => coreClosure.has(dep.name)),
		...sortedDeps.filter((dep) => !coreClosure.has(dep.name)),
	];
}

export class AndroidProjectService
	extends projectServiceBaseLib.PlatformProjectServiceBase
	implements IPlatformProjectService<IAndroidBuildData>
{
	private static VALUES_DIRNAME = "values";
	private static VALUES_VERSION_DIRNAME_PREFIX =
		AndroidProjectService.VALUES_DIRNAME + "-v";
	private static ANDROID_PLATFORM_NAME = "android";
	private static MIN_RUNTIME_VERSION_WITH_GRADLE = "1.5.0";

	private androidPluginMirrorService = inject(AndroidPluginMirrorService);
	private nativeFileHashesMemo = inject(NativeFileHashesMemo);

	constructor(
		private $androidToolsInfo: IAndroidToolsInfo,
		private $errors: IErrors,
		$fs: IFileSystem,
		private $logger: ILogger,
		$projectDataService: IProjectDataService,
		private $options: IOptions,
		private $injector: IInjector,
		private $devicePlatformsConstants: Mobile.IDevicePlatformsConstants,
		private $androidPluginBuildService: IAndroidPluginBuildService,
		private $platformEnvironmentRequirements: IPlatformEnvironmentRequirements,
		private $androidResourcesMigrationService: IAndroidResourcesMigrationService,
		private $filesHashService: IFilesHashService,
		private $gradleCommandService: IGradleCommandService,
		private $gradleBuildService: IGradleBuildService,
		private $analyticsService: IAnalyticsService,
		private $nodeModulesDependenciesBuilder: INodeModulesDependenciesBuilder,
		private $staticConfig: Config.IStaticConfig,
	) {
		super($fs, $projectDataService);
	}

	private pluginAarNames: {
		projectDir: string;
		names: Map<string, string>;
	} = null;

	private pluginLayout: IAndroidPluginLayout = null;

	private _platformData: IPlatformData = null;
	public getPlatformData(projectData: IProjectData): IPlatformData {
		if (!projectData && !this._platformData) {
			throw new Error(
				"First call of getPlatformData without providing projectData.",
			);
		}
		if (projectData && projectData.platformsDir) {
			const projectRoot = this.$options.hostProjectPath
				? this.$options.hostProjectPath
				: path.join(
						projectData.platformsDir,
						AndroidProjectService.ANDROID_PLATFORM_NAME,
					);

			const appDestinationDirectoryArr = [
				projectRoot,
				this.$options.hostProjectModuleName,
				constants.SRC_DIR,
				constants.MAIN_DIR,
				constants.ASSETS_DIR,
			];
			const configurationsDirectoryArr = [
				projectRoot,
				this.$options.hostProjectModuleName,
				constants.SRC_DIR,
				constants.MAIN_DIR,
				constants.MANIFEST_FILE_NAME,
			];
			const deviceBuildOutputArr = [
				projectRoot,
				this.$options.hostProjectModuleName,
				constants.BUILD_DIR,
				constants.OUTPUTS_DIR,
				constants.APK_DIR,
			];

			const packageName = this.getProjectNameFromId(projectData);
			const runtimePackage = this.$projectDataService.getRuntimePackage(
				projectData.projectDir,
				constants.PlatformTypes.android,
			);

			this._platformData = {
				frameworkPackageName: runtimePackage.name,
				normalizedPlatformName: "Android",
				platformNameLowerCase: "android",
				appDestinationDirectoryPath: path.join(...appDestinationDirectoryArr),
				platformProjectService: <any>this,
				projectRoot: projectRoot,
				getBuildOutputPath: (buildOptions: IBuildOutputOptions) => {
					if (buildOptions.androidBundle) {
						return path.join(
							projectRoot,
							this.$options.hostProjectModuleName,
							constants.BUILD_DIR,
							constants.OUTPUTS_DIR,
							constants.BUNDLE_DIR,
						);
					}

					return path.join(...deviceBuildOutputArr);
				},
				getValidBuildOutputData: (
					buildOptions: IBuildOutputOptions,
				): IValidBuildOutputData => {
					const buildMode = buildOptions.release
						? Configurations.Release.toLowerCase()
						: Configurations.Debug.toLowerCase();

					if (buildOptions.androidBundle) {
						return {
							packageNames: [
								`${this.$options.hostProjectModuleName}${constants.AAB_EXTENSION_NAME}`,
								`${this.$options.hostProjectModuleName}-${buildMode}${constants.AAB_EXTENSION_NAME}`,
							],
						};
					}

					return {
						packageNames: [
							`${packageName}-${buildMode}${constants.APK_EXTENSION_NAME}`,
							`${projectData.projectName}-${buildMode}${constants.APK_EXTENSION_NAME}`,
							`${projectData.projectName}${constants.APK_EXTENSION_NAME}`,
							`${this.$options.hostProjectModuleName}-${buildMode}${constants.APK_EXTENSION_NAME}`,
						],
						regexes: [
							new RegExp(
								`(${packageName}|${this.$options.hostProjectModuleName})-.*-(${Configurations.Debug}|${Configurations.Release})(-unsigned)?${constants.APK_EXTENSION_NAME}`,
								"i",
							),
						],
					};
				},
				configurationFileName: constants.MANIFEST_FILE_NAME,
				configurationFilePath: path.join(...configurationsDirectoryArr),
				relativeToFrameworkConfigurationFilePath: path.join(
					constants.SRC_DIR,
					constants.MAIN_DIR,
					constants.MANIFEST_FILE_NAME,
				),
				fastLivesyncFileExtensions: [".jpg", ".gif", ".png", ".bmp", ".webp"], // http://developer.android.com/guide/appendix/media-formats.html
			};
		}

		return this._platformData;
	}

	public getCurrentPlatformVersion(
		platformData: IPlatformData,
		projectData: IProjectData,
	): string {
		const currentPlatformData: IDictionary<any> =
			this.$projectDataService.getRuntimePackage(
				projectData.projectDir,
				<constants.PlatformTypes>platformData.platformNameLowerCase,
			);

		return currentPlatformData && currentPlatformData[constants.VERSION_STRING];
	}

	public async validateOptions(): Promise<boolean> {
		return true;
	}

	public getAppResourcesDestinationDirectoryPath(
		projectData: IProjectData,
	): string {
		const appResourcesDirStructureHasMigrated =
			this.$androidResourcesMigrationService.hasMigrated(
				projectData.getAppResourcesDirectoryPath(),
			);

		if (appResourcesDirStructureHasMigrated) {
			return this.getUpdatedAppResourcesDestinationDirPath(projectData);
		} else {
			return this.getLegacyAppResourcesDestinationDirPath(projectData);
		}
	}

	public async validate(
		projectData: IProjectData,
		options: IOptions,
		notConfiguredEnvOptions?: INotConfiguredEnvOptions,
	): Promise<IValidatePlatformOutput> {
		this.validatePackageName(projectData.projectIdentifiers.android);
		this.validateProjectName(projectData.projectName);

		const checkEnvironmentRequirementsOutput =
			await this.$platformEnvironmentRequirements.checkEnvironmentRequirements({
				platform: this.getPlatformData(projectData).normalizedPlatformName,
				projectDir: projectData.projectDir,
				options,
				notConfiguredEnvOptions,
			});

		this.$androidToolsInfo.validateInfo({
			showWarningsAsErrors: true,
			projectDir: projectData.projectDir,
			validateTargetSdk: true,
		});

		return {
			checkEnvironmentRequirementsOutput,
		};
	}

	public async createProject(
		frameworkDir: string,
		frameworkVersion: string,
		projectData: IProjectData,
	): Promise<void> {
		const packageName =
			projectData.nsConfig.android?.runtimePackageName ||
			constants.SCOPED_ANDROID_RUNTIME_NAME;
		if (
			packageName === constants.SCOPED_ANDROID_RUNTIME_NAME &&
			semver.lt(
				frameworkVersion,
				AndroidProjectService.MIN_RUNTIME_VERSION_WITH_GRADLE,
			)
		) {
			this.$errors.fail(
				`The NativeScript CLI requires Android runtime ${AndroidProjectService.MIN_RUNTIME_VERSION_WITH_GRADLE} or later to work properly.`,
			);
		}

		this.$fs.ensureDirectoryExists(
			this.getPlatformData(projectData).projectRoot,
		);
		const androidToolsInfo = this.$androidToolsInfo.getToolsInfo({
			projectDir: projectData.projectDir,
		});
		const targetSdkVersion =
			androidToolsInfo && androidToolsInfo.targetSdkVersion;
		this.$logger.trace(`Using Android SDK '${targetSdkVersion}'.`);

		this.copy(
			this.getPlatformData(projectData).projectRoot,
			frameworkDir,
			"*",
			"-R",
		);

		// TODO: Check if we actually need this and if it should be targetSdk or compileSdk
		this.cleanResValues(targetSdkVersion, projectData);
	}

	private getResDestinationDir(projectData: IProjectData): string {
		const appResourcesDirStructureHasMigrated =
			this.$androidResourcesMigrationService.hasMigrated(
				projectData.getAppResourcesDirectoryPath(),
			);

		if (appResourcesDirStructureHasMigrated) {
			const appResourcesDestinationPath =
				this.getUpdatedAppResourcesDestinationDirPath(projectData);
			return path.join(
				appResourcesDestinationPath,
				constants.MAIN_DIR,
				constants.RESOURCES_DIR,
			);
		} else {
			return this.getLegacyAppResourcesDestinationDirPath(projectData);
		}
	}

	private cleanResValues(
		targetSdkVersion: number,
		projectData: IProjectData,
	): void {
		const resDestinationDir = this.getResDestinationDir(projectData);
		const directoriesInResFolder = this.$fs.readDirectory(resDestinationDir);
		const directoriesToClean = directoriesInResFolder
			.map((dir) => {
				return {
					dirName: dir,
					sdkNum: parseInt(
						dir.substr(
							AndroidProjectService.VALUES_VERSION_DIRNAME_PREFIX.length,
						),
					),
				};
			})
			.filter(
				(dir) =>
					dir.dirName.match(
						AndroidProjectService.VALUES_VERSION_DIRNAME_PREFIX,
					) &&
					dir.sdkNum &&
					(!targetSdkVersion || targetSdkVersion < dir.sdkNum),
			)
			.map((dir) => path.join(resDestinationDir, dir.dirName));

		this.$logger.trace("Directories to clean:");

		this.$logger.trace(directoriesToClean);

		_.map(directoriesToClean, (dir) => this.$fs.deleteDirectory(dir));
	}

	public async interpolateData(projectData: IProjectData): Promise<void> {
		// Interpolate the apilevel and package
		this.interpolateConfigurationFile(projectData);
		const appResourcesDirectoryPath =
			projectData.getAppResourcesDirectoryPath();

		let stringsFilePath: string;

		const appResourcesDestinationDirectoryPath =
			this.getAppResourcesDestinationDirectoryPath(projectData);
		if (
			this.$androidResourcesMigrationService.hasMigrated(
				appResourcesDirectoryPath,
			)
		) {
			stringsFilePath = path.join(
				appResourcesDestinationDirectoryPath,
				constants.MAIN_DIR,
				constants.RESOURCES_DIR,
				"values",
				"strings.xml",
			);
		} else {
			stringsFilePath = path.join(
				appResourcesDestinationDirectoryPath,
				"values",
				"strings.xml",
			);
		}

		shell.sed("-i", /__NAME__/, projectData.projectName, stringsFilePath);
		shell.sed(
			"-i",
			/__TITLE_ACTIVITY__/,
			projectData.projectName,
			stringsFilePath,
		);

		const gradleSettingsFilePath = path.join(
			this.getPlatformData(projectData).projectRoot,
			"settings.gradle",
		);
		shell.sed(
			"-i",
			/__PROJECT_NAME__/,
			this.getProjectNameFromId(projectData),
			gradleSettingsFilePath,
		);

		try {
			// will replace applicationId in app/App_Resources/Android/app.gradle if it has not been edited by the user
			const appGradleContent = this.$fs.readText(projectData.appGradlePath);
			if (appGradleContent.indexOf(constants.PACKAGE_PLACEHOLDER_NAME) !== -1) {
				//TODO: For compatibility with old templates. Once all templates are updated should delete.
				shell.sed(
					"-i",
					new RegExp(constants.PACKAGE_PLACEHOLDER_NAME),
					projectData.projectIdentifiers.android,
					projectData.appGradlePath,
				);
			}
		} catch (e) {
			this.$logger.trace(
				`Templates updated and no need for replace in app.gradle.`,
			);
		}
	}

	public interpolateConfigurationFile(projectData: IProjectData): void {
		const manifestPath =
			this.getPlatformData(projectData).configurationFilePath;
		shell.sed(
			"-i",
			/__PACKAGE__/,
			projectData.projectIdentifiers.android,
			manifestPath,
		);
	}

	private getProjectNameFromId(projectData: IProjectData): string {
		let id: string;
		if (
			projectData &&
			projectData.projectIdentifiers &&
			projectData.projectIdentifiers.android
		) {
			const idParts = projectData.projectIdentifiers.android.split(".");
			id = idParts[idParts.length - 1];
		}

		return id;
	}

	public afterCreateProject(projectRoot: string): void {
		return null;
	}

	public async updatePlatform(
		currentVersion: string,
		newVersion: string,
		canUpdate: boolean,
		projectData: IProjectData,
		addPlatform?: Function,
		removePlatforms?: (platforms: string[]) => Promise<void>,
	): Promise<boolean> {
		const packageName =
			projectData.nsConfig.android?.runtimePackageName ||
			constants.SCOPED_ANDROID_RUNTIME_NAME;
		if (
			packageName === constants.SCOPED_ANDROID_RUNTIME_NAME &&
			semver.eq(
				newVersion,
				AndroidProjectService.MIN_RUNTIME_VERSION_WITH_GRADLE,
			)
		) {
			const platformLowercase =
				this.getPlatformData(projectData).normalizedPlatformName.toLowerCase();
			await removePlatforms([platformLowercase.split("@")[0]]);
			await addPlatform(platformLowercase);
			return false;
		}

		return true;
	}

	@performanceLog()
	@hook("buildAndroid")
	public async buildProject(
		projectRoot: string,
		projectData: IProjectData,
		buildData: IAndroidBuildData,
	): Promise<void> {
		const platformData = this.getPlatformData(projectData);
		await this.$gradleBuildService.buildProject(
			platformData.projectRoot,
			buildData,
		);

		const outputPath = platformData.getBuildOutputPath(buildData);
		await this.$filesHashService.saveHashesForProject(
			this._platformData,
			outputPath,
		);
		await this.trackKotlinUsage(projectRoot);
	}

	public async buildForDeploy(
		projectRoot: string,
		projectData: IProjectData,
		buildData?: IAndroidBuildData,
	): Promise<void> {
		return this.buildProject(projectRoot, projectData, buildData);
	}

	public isPlatformPrepared(
		projectRoot: string,
		projectData: IProjectData,
	): boolean {
		return this.$fs.exists(
			path.join(
				this.getPlatformData(projectData).appDestinationDirectoryPath,
				this.$options.hostProjectModuleName,
			),
		);
	}

	public getFrameworkFilesExtensions(): string[] {
		return [".jar", ".dat"];
	}

	public async prepareProject(): Promise<void> {
		// Intentionally left empty.
	}

	public ensureConfigurationFileInAppResources(
		projectData: IProjectData,
	): void {
		const appResourcesDirectoryPath = projectData.appResourcesDirectoryPath;
		const appResourcesDirStructureHasMigrated =
			this.$androidResourcesMigrationService.hasMigrated(
				appResourcesDirectoryPath,
			);
		let originalAndroidManifestFilePath;

		if (appResourcesDirStructureHasMigrated) {
			originalAndroidManifestFilePath = path.join(
				appResourcesDirectoryPath,
				this.$devicePlatformsConstants.Android,
				"src",
				"main",
				this.getPlatformData(projectData).configurationFileName,
			);
		} else {
			originalAndroidManifestFilePath = path.join(
				appResourcesDirectoryPath,
				this.$devicePlatformsConstants.Android,
				this.getPlatformData(projectData).configurationFileName,
			);
		}

		const manifestExists = this.$fs.exists(originalAndroidManifestFilePath);

		if (!manifestExists) {
			this.$logger.warn(
				"No manifest found in " + originalAndroidManifestFilePath,
			);
			return;
		}
		// Overwrite the AndroidManifest from runtime.
		if (!appResourcesDirStructureHasMigrated) {
			this.$fs.copyFile(
				originalAndroidManifestFilePath,
				this.getPlatformData(projectData).configurationFilePath,
			);
		}
	}

	public prepareAppResources(projectData: IProjectData): void {
		const platformData = this.getPlatformData(projectData);
		const projectAppResourcesPath = projectData.getAppResourcesDirectoryPath(
			projectData.projectDir,
		);
		const platformsAppResourcesPath =
			this.getAppResourcesDestinationDirectoryPath(projectData);

		this.cleanUpPreparedResources(projectData);

		this.$fs.ensureDirectoryExists(platformsAppResourcesPath);

		const appResourcesDirStructureHasMigrated =
			this.$androidResourcesMigrationService.hasMigrated(
				projectAppResourcesPath,
			);
		if (appResourcesDirStructureHasMigrated) {
			this.$fs.copyFile(
				path.join(
					projectAppResourcesPath,
					platformData.normalizedPlatformName,
					constants.SRC_DIR,
					"*",
				),
				platformsAppResourcesPath,
			);
		} else {
			this.$fs.copyFile(
				path.join(
					projectAppResourcesPath,
					platformData.normalizedPlatformName,
					"*",
				),
				platformsAppResourcesPath,
			);
			// https://github.com/NativeScript/android-runtime/issues/899
			// App_Resources/Android/libs is reserved to user's aars and jars, but they should not be copied as resources
			this.$fs.deleteDirectory(path.join(platformsAppResourcesPath, "libs"));
		}

		const androidToolsInfo = this.$androidToolsInfo.getToolsInfo({
			projectDir: projectData.projectDir,
		});
		const compileSdkVersion =
			androidToolsInfo && androidToolsInfo.compileSdkVersion;
		this.cleanResValues(compileSdkVersion, projectData);
	}

	public async preparePluginNativeCode(
		pluginData: IPluginData,
		projectData: IProjectData,
	): Promise<void> {
		// build Android plugins which contain AndroidManifest.xml and/or resources
		const pluginPlatformsFolderPath = this.getPluginPlatformsFolderPath(
			pluginData,
			AndroidProjectService.ANDROID_PLATFORM_NAME,
		);
		if (!this.$fs.exists(pluginPlatformsFolderPath)) {
			return;
		}

		const layout = this.getPluginLayout(projectData);
		const plugin = layout.plugins.get(pluginData.name);
		if (!plugin && layout.pluginBuildLocation === "platforms") {
			// Gradle only reads the plugins listed in dependencies.json, and only
			// those get a copy in platforms/android to build into.
			this.$logger.trace(
				`Skipping ${pluginData.name}: it does not declare Android support in its package.json.`,
			);
			return;
		}

		const options = this.getPluginBuildOptions(
			pluginData,
			pluginPlatformsFolderPath,
			projectData,
			layout,
		);

		if (await this.$androidPluginBuildService.buildAar(options)) {
			this.$logger.info(`Built aar for ${options.pluginName}`);
		}
		layout.changedMirrors.delete(pluginData.name);

		if (layout.pluginBuildLocation !== "platforms") {
			this.$androidPluginBuildService.migrateIncludeGradle(options);
		}
	}

	public shouldRepreparePlugin(
		pluginData: IPluginData,
		projectData: IProjectData,
	): boolean {
		const pluginPlatformsFolderPath = this.getPluginPlatformsFolderPath(
			pluginData,
			AndroidProjectService.ANDROID_PLATFORM_NAME,
		);
		const layout = this.getPluginLayout(projectData);
		if (layout.changedMirrors.has(pluginData.name)) {
			return true;
		}

		if (
			!this.getPluginAarNames(projectData).has(pluginData.name) ||
			(layout.pluginBuildLocation === "platforms" &&
				!layout.plugins.has(pluginData.name))
		) {
			return false;
		}

		return this.$androidPluginBuildService.hasOutdatedAar(
			this.getPluginBuildOptions(
				pluginData,
				pluginPlatformsFolderPath,
				projectData,
				layout,
			),
		);
	}

	private getPluginBuildOptions(
		pluginData: IPluginData,
		pluginPlatformsFolderPath: string,
		projectData: IProjectData,
		layout: IAndroidPluginLayout,
	): IPluginBuildOptions {
		const options: IPluginBuildOptions = {
			gradlePath: this.$options.gradlePath,
			gradleArgs: this.$options.gradleArgs,
			projectDir: projectData.projectDir,
			pluginName: pluginData.name,
			platformsAndroidDirPath: pluginPlatformsFolderPath,
			aarOutputDir:
				layout.pluginBuildLocation === "platforms"
					? layout.plugins.get(pluginData.name).nativeDir
					: pluginPlatformsFolderPath,
			tempPluginDirPath: this.getTempPluginDirPath(projectData),
			gradleFactsFile: getGradleFactsFilePath(layout.platformDir),
		};

		const aarName = this.getPluginAarNames(projectData).get(pluginData.name);
		if (aarName) {
			options.aarName = aarName;
		}

		if (layout.pluginBuildLocation === "platforms") {
			options.pluginBuildLocation = "platforms";
		}

		return options;
	}

	private getAndroidPlatformDir(projectData: IProjectData): string {
		return this.$options.hostProjectPath
			? this.$options.hostProjectPath
			: path.join(
					projectData.platformsDir,
					AndroidProjectService.ANDROID_PLATFORM_NAME,
				);
	}

	private getPluginBuildLocation(
		projectData: IProjectData,
	): AndroidPluginBuildLocation {
		const location =
			projectData.nsConfig?.android?.pluginBuildLocation ?? "node_modules";
		if (location !== "node_modules" && location !== "platforms") {
			this.$errors.fail(
				'Invalid value %s for android.pluginBuildLocation in nativescript.config: use "node_modules" or "platforms".',
				JSON.stringify(location),
			);
		}

		return location;
	}

	private getPluginLayoutKey(projectData: IProjectData): string {
		return JSON.stringify([
			projectData.projectDir,
			this.getAndroidPlatformDir(projectData),
			this.getPluginBuildLocation(projectData),
		]);
	}

	/**
	 * Normally computed by beforePrepareAllPlugins; computed here from the
	 * project's production dependencies when a plugin is prepared without it.
	 */
	private getPluginLayout(projectData: IProjectData): IAndroidPluginLayout {
		if (
			!this.pluginLayout ||
			this.pluginLayout.key !== this.getPluginLayoutKey(projectData)
		) {
			const dependencies = this.filterUniqueDependencies(
				this.$nodeModulesDependenciesBuilder.getProductionDependencies(
					projectData.projectDir,
					projectData.ignoredDependencies,
					projectData.nsConfig?.nativeDependencies,
				),
			);
			if (this.pluginAarNames?.projectDir !== projectData.projectDir) {
				this.setPluginAarNames(projectData, dependencies);
			}

			this.pluginLayout = this.createPluginLayout(
				projectData,
				dependencies.filter(AndroidProjectService.isNativeAndroidDependency),
			);
		}

		return this.pluginLayout;
	}

	private createPluginLayout(
		projectData: IProjectData,
		nativeDependencyData: IDependencyData[],
	): IAndroidPluginLayout {
		this.nativeFileHashesMemo.clear();
		const platformDir = this.getAndroidPlatformDir(projectData);
		const pluginBuildLocation = this.getPluginBuildLocation(projectData);
		const mirrorsRoot = path.join(
			platformDir,
			constants.ANDROID_PLUGIN_MIRRORS_DIR_NAME,
		);

		const aarNames = this.getPluginAarNames(projectData);
		// Every mirrored plugin needs its own directory, including those without
		// aar sources, which have no aar name.
		let mirrorNames: Map<string, string>;
		if (pluginBuildLocation === "platforms") {
			try {
				mirrorNames = getUniqueAarNames(
					nativeDependencyData.map((dep) => dep.name),
				);
			} catch (err) {
				this.$errors.fail(err.message);
			}
		}

		const plugins = new Map<string, IAndroidPluginLocation>();
		for (const dep of nativeDependencyData) {
			const mirrorDir = mirrorNames
				? path.join(mirrorsRoot, mirrorNames.get(dep.name))
				: undefined;
			plugins.set(dep.name, {
				aarName: aarNames.get(dep.name) ?? getShortPluginName(dep.name),
				packageDir: dep.directory,
				mirrorDir,
				nativeDir: path.join(
					mirrorDir ?? dep.directory,
					constants.PLATFORMS_DIR_NAME,
					AndroidProjectService.ANDROID_PLATFORM_NAME,
				),
			});
		}

		const key = this.getPluginLayoutKey(projectData);
		const changedMirrors = new Set<string>();
		if (pluginBuildLocation === "platforms") {
			// A sync reports a mirror as changed only once, so a plugin whose build
			// failed keeps its marker from the previous layout.
			if (this.pluginLayout?.key === key) {
				for (const name of this.pluginLayout.changedMirrors) {
					if (plugins.has(name)) {
						changedMirrors.add(name);
					}
				}
			}

			const tempPluginDirPath = this.getTempPluginDirPath(projectData);
			const synced = this.androidPluginMirrorService.syncMirrors(
				mirrorsRoot,
				nativeDependencyData.map((dep) => {
					const upstreamNativeDir = path.join(
						dep.directory,
						constants.PLATFORMS_DIR_NAME,
						AndroidProjectService.ANDROID_PLATFORM_NAME,
					);
					// Only plugins with aar sources have an aar name, and only those can
					// have leftovers: a prebuilt-only plugin keeps every file it ships.
					const staleAars = aarNames.has(dep.name)
						? this.$androidPluginBuildService.getStaleAars({
								pluginName: dep.name,
								aarName: aarNames.get(dep.name),
								platformsAndroidDirPath: upstreamNativeDir,
								aarOutputDir: upstreamNativeDir,
								tempPluginDirPath,
							})
						: [];
					for (const { aarPath } of staleAars) {
						this.$logger.trace(
							`Not copying ${aarPath} into the plugin mirror: it is an aar the CLI built for ${dep.name} under another name.`,
						);
					}
					return {
						pluginName: dep.name,
						packageDir: dep.directory,
						mirrorDir: plugins.get(dep.name).mirrorDir,
						excludedNativeFiles: staleAars.map((staleAar) =>
							path.basename(staleAar.aarPath),
						),
					};
				}),
				({ pluginName }) => {
					const { nativeDir } = plugins.get(pluginName);
					this.$androidPluginBuildService.migrateIncludeGradle({
						pluginName,
						platformsAndroidDirPath: nativeDir,
						aarOutputDir: nativeDir,
						tempPluginDirPath,
					});
				},
			);
			for (const name of synced) {
				changedMirrors.add(name);
			}
		} else if (this.$fs.exists(mirrorsRoot)) {
			this.$fs.deleteDirectory(mirrorsRoot);
		}

		return {
			key,
			platformDir,
			pluginBuildLocation,
			plugins,
			changedMirrors,
		};
	}

	private getTempPluginDirPath(projectData: IProjectData): string {
		return path.join(projectData.platformsDir, "tempPlugin");
	}

	/**
	 * Normally computed by beforePrepareAllPlugins; computed here from the
	 * project's production dependencies when a plugin is prepared without it.
	 */
	private getPluginAarNames(projectData: IProjectData): Map<string, string> {
		if (this.pluginAarNames?.projectDir !== projectData.projectDir) {
			this.setPluginAarNames(
				projectData,
				this.filterUniqueDependencies(
					this.$nodeModulesDependenciesBuilder.getProductionDependencies(
						projectData.projectDir,
						projectData.ignoredDependencies,
						projectData.nsConfig?.nativeDependencies,
					),
				),
			);
		}

		return this.pluginAarNames.names;
	}

	/**
	 * Names must be unique among every package preparePluginNativeCode builds
	 * an aar for, not only those in dependencies.json, since they share
	 * platforms/tempPlugin. Packages that only ship prebuilt aars take no name.
	 */
	private setPluginAarNames(
		projectData: IProjectData,
		dependencies: IDependencyData[],
	): void {
		const aarPluginNames = dependencies
			.filter(
				(dep) =>
					dep.nativescript &&
					this.$androidPluginBuildService.hasAarSources(
						path.join(
							dep.directory,
							constants.PLATFORMS_DIR_NAME,
							AndroidProjectService.ANDROID_PLATFORM_NAME,
						),
					),
			)
			.map((dep) => dep.name);

		let names: Map<string, string>;
		try {
			names = getUniqueAarNames(aarPluginNames);
		} catch (err) {
			this.$errors.fail(err.message);
		}

		this.pluginAarNames = { projectDir: projectData.projectDir, names };
	}

	public async processConfigurationFilesFromAppResources(): Promise<void> {
		return;
	}

	public async removePluginNativeCode(
		pluginData: IPluginData,
		projectData: IProjectData,
	): Promise<void> {
		// not implemented
	}

	public async beforePrepareAllPlugins(
		projectData: IProjectData,
		dependencies?: IDependencyData[],
	): Promise<IDependencyData[]> {
		if (dependencies) {
			dependencies = this.filterUniqueDependencies(dependencies);
			this.setPluginAarNames(projectData, dependencies);
			this.warnAboutShippedBuildOutputs(projectData, dependencies);
			return this.provideDependenciesJson(projectData, dependencies);
		}
	}

	/**
	 * Must run before any plugin is built: a build replaces the temp project
	 * the package's aars are compared with, and in "node_modules" mode
	 * overwrites the package's aar.
	 */
	private warnAboutShippedBuildOutputs(
		projectData: IProjectData,
		dependencies: IDependencyData[],
	): void {
		const aarNames = this.getPluginAarNames(projectData);
		const tempPluginDirPath = this.getTempPluginDirPath(projectData);
		for (const dep of dependencies) {
			const aarName = aarNames.get(dep.name);
			if (!aarName) {
				continue;
			}

			const nativeDir = path.join(
				dep.directory,
				constants.PLATFORMS_DIR_NAME,
				AndroidProjectService.ANDROID_PLATFORM_NAME,
			);
			const files = this.$androidPluginBuildService
				.getShippedBuildOutputAars({
					pluginName: dep.name,
					aarName,
					platformsAndroidDirPath: nativeDir,
					aarOutputDir: nativeDir,
					tempPluginDirPath,
				})
				.map(
					(aarPath) =>
						`${constants.PLATFORMS_DIR_NAME}/${AndroidProjectService.ANDROID_PLATFORM_NAME}/${path.basename(aarPath)}`,
				);
			if (files.length === 1) {
				this.$logger.warn(
					`${dep.name} ships ${files[0]}, which looks like an aar the NativeScript CLI builds from the plugin's sources. The CLI replaces it with its own build. Plugin authors: leave it out of the published package (package.json "files" or .npmignore).`,
				);
			} else if (files.length > 1) {
				this.$logger.warn(
					`${dep.name} ships ${files.join(" and ")}, which look like aars the NativeScript CLI builds from the plugin's sources. The CLI replaces them with its own build. Plugin authors: leave them out of the published package (package.json "files" or .npmignore).`,
				);
			}
		}
	}

	public async handleNativeDependenciesChange(
		projectData: IProjectData,
		opts: IRelease,
	): Promise<void> {
		return;
	}

	private filterUniqueDependencies(
		dependencies: IDependencyData[],
	): IDependencyData[] {
		const depsDictionary = dependencies.reduce(
			(dict, dep) => {
				const collision = dict[dep.name];
				// in case there are multiple dependencies to the same module, the one declared in the package.json takes precedence
				if (!collision || collision.depth > dep.depth) {
					dict[dep.name] = dep;
				}
				return dict;
			},
			<IDictionary<IDependencyData>>{},
		);
		return _.values(depsDictionary);
	}

	private provideDependenciesJson(
		projectData: IProjectData,
		dependencies: IDependencyData[],
	): IDependencyData[] {
		const platformDir = this.getAndroidPlatformDir(projectData);
		const dependenciesJsonPath = path.join(
			platformDir,
			constants.DEPENDENCIES_JSON_NAME,
		);
		let nativeDependencyData = dependencies.filter(
			AndroidProjectService.isNativeAndroidDependency,
		);

		const layout = this.createPluginLayout(projectData, nativeDependencyData);
		this.pluginLayout = layout;

		let nativeDependencies = nativeDependencyData.map(
			({ name, directory, dependencies }) => {
				return {
					name,
					directory: path.relative(
						platformDir,
						layout.plugins.get(name).mirrorDir ?? directory,
					),
					dependencies: dependencies.filter((dep) => {
						// filter out transient dependencies that don't have native dependencies
						return (
							nativeDependencyData.findIndex(
								(nativeDep) => nativeDep.name === dep,
							) !== -1
						);
					}),
				} as NativeDependency;
			},
		);
		nativeDependencies = topologicalSortNativeDependencies(nativeDependencies);
		const jsonContent = JSON.stringify(nativeDependencies, null, 4);
		this.$fs.writeFile(dependenciesJsonPath, jsonContent);
		this.writeGradleFacts(projectData, layout, nativeDependencies, jsonContent);

		// we sort all the dependencies to respect the topological sorting of the native dependencies
		const buildOrder = withCoreFirst(nativeDependencies);
		return dependencies.sort(function (a, b) {
			return (
				buildOrder.findIndex((n) => n.name === a.name) -
				buildOrder.findIndex((n) => n.name === b.name)
			);
		});
	}

	private writeGradleFacts(
		projectData: IProjectData,
		layout: IAndroidPluginLayout,
		sortedNativeDependencies: NativeDependency[],
		dependenciesJsonContent: string,
	): void {
		const runtimePackage = this.$projectDataService.getRuntimePackage(
			projectData.projectDir,
			constants.PlatformTypes.android,
		);
		const facts = createGradleFacts({
			factsDir: path.resolve(layout.platformDir),
			cliVersion: this.$staticConfig.version,
			runtime: { name: runtimePackage?.name, version: runtimePackage?.version },
			projectDir: path.resolve(projectData.projectDir),
			appDir: path.resolve(projectData.getAppDirectoryPath()),
			appResourcesDir: path.resolve(projectData.getAppResourcesDirectoryPath()),
			dependenciesJsonContent,
			plugins: sortedNativeDependencies.map((dep) => {
				const plugin = layout.plugins.get(dep.name);
				return {
					name: dep.name,
					packageDir: path.resolve(plugin.packageDir),
					nativeDir: path.resolve(plugin.nativeDir),
					aarName: plugin.aarName,
					dependencies: dep.dependencies,
				};
			}),
		});

		// Rewritten only on change so Gradle tasks that take it as an input stay up to date.
		const factsPath = getGradleFactsFilePath(layout.platformDir);
		const content = serializeGradleFacts(facts);
		if (
			!this.$fs.exists(factsPath) ||
			this.$fs.readText(factsPath) !== content
		) {
			this.$fs.writeFile(factsPath, content);
		}
	}

	private static isNativeAndroidDependency({
		nativescript,
	}: IDependencyData): boolean {
		return (
			nativescript &&
			(nativescript.android ||
				(nativescript.platforms && nativescript.platforms.android))
		);
	}

	public async stopServices(projectRoot: string): Promise<ISpawnResult> {
		const result = await this.$gradleCommandService.executeCommand(
			["--stop", "--quiet"],
			{
				cwd: projectRoot,
				message: "Gradle stop services...",
				stdio: "pipe",
			},
		);

		return result;
	}

	public async cleanProject(projectRoot: string): Promise<void> {
		await this.$gradleBuildService.cleanProject(projectRoot, <any>{
			release: false,
		});
	}

	public async cleanDeviceTempFolder(
		deviceIdentifier: string,
		projectData: IProjectData,
	): Promise<void> {
		const adb = this.$injector.resolve(DeviceAndroidDebugBridge, {
			identifier: deviceIdentifier,
		});
		const deviceRootPath = `${LiveSyncPaths.ANDROID_TMP_DIR_NAME}/${projectData.projectIdentifiers.android}`;
		await adb.executeShellCommand(["rm", "-rf", deviceRootPath]);
	}

	public async checkForChanges(
		changesInfo: IProjectChangesInfo,
		prepareData: IPrepareData,
		projectData: IProjectData,
	): Promise<void> {
		// Native prepare skips `prepareDevServerAccess` for a host project.
		if (this.$options.hostProjectPath) {
			return;
		}
		const manifestPath = this.getDebugManifestPath(projectData);
		const current = this.$fs.exists(manifestPath)
			? this.$fs.readText(manifestPath)
			: null;
		// The build is what carries the permission, so a change has to rebuild.
		if (
			needsDevCleartext(projectData, prepareData) !== hasDevCleartext(current)
		) {
			changesInfo.appResourcesChanged = true;
		}
	}

	/**
	 * Lets a Vite HMR debug build fetch its code from the dev server over
	 * plain HTTP, through the debug source set's manifest in the native
	 * project. Runs after `prepareAppResources`, which restores the app's own
	 * debug manifest, if any, from App_Resources.
	 */
	public prepareDevServerAccess(
		projectData: IProjectData,
		prepareData: IPrepareData,
	): void {
		const manifestPath = this.getDebugManifestPath(projectData);
		const current = this.$fs.exists(manifestPath)
			? this.$fs.readText(manifestPath)
			: null;
		if (!needsDevCleartext(projectData, prepareData)) {
			if (current !== null && current.includes(DEV_CLEARTEXT_MARKER)) {
				this.$fs.deleteFile(manifestPath);
			}
			return;
		}
		if (hasDevCleartext(current)) {
			return;
		}
		this.$fs.writeFile(
			manifestPath,
			current === null ? devCleartextManifest() : withDevCleartext(current),
		);
	}

	private getDebugManifestPath(projectData: IProjectData): string {
		return path.join(
			this.getPlatformData(projectData).projectRoot,
			this.$options.hostProjectModuleName,
			constants.SRC_DIR,
			"debug",
			constants.MANIFEST_FILE_NAME,
		);
	}

	public getDeploymentTarget(projectData: IProjectData): semver.SemVer {
		return;
	}

	private copy(
		projectRoot: string,
		frameworkDir: string,
		files: string,
		cpArg: string,
	): void {
		const paths = files.split(" ").map((p) => path.join(frameworkDir, p));
		shell.cp(cpArg, paths, projectRoot);
	}

	private validatePackageName(packageName: string): void {
		//Make the package conform to Java package types
		//Enforce underscore limitation
		if (!/^[a-zA-Z]+(\.[a-zA-Z0-9][a-zA-Z0-9_]*)+$/.test(packageName)) {
			this.$errors.fail(
				`Package name must look like: com.company.Name. Got: ${packageName}`,
			);
		}

		//Class is a reserved word
		if (/\b[Cc]lass\b/.test(packageName)) {
			this.$errors.fail("class is a reserved word");
		}
	}

	private validateProjectName(projectName: string): void {
		if (projectName === "") {
			this.$errors.fail("Project name cannot be empty");
		}

		//Classes in Java don't begin with numbers
		if (/^[0-9]/.test(projectName)) {
			this.$errors.fail("Project name must not begin with a number");
		}
	}

	private getLegacyAppResourcesDestinationDirPath(
		projectData: IProjectData,
	): string {
		const resourcePath: string[] = [
			this.$options.hostProjectModuleName,
			constants.SRC_DIR,
			constants.MAIN_DIR,
			constants.RESOURCES_DIR,
		];

		return path.join(
			this.getPlatformData(projectData).projectRoot,
			...resourcePath,
		);
	}

	private getUpdatedAppResourcesDestinationDirPath(
		projectData: IProjectData,
	): string {
		const resourcePath: string[] = [
			this.$options.hostProjectModuleName,
			constants.SRC_DIR,
		];

		return path.join(
			this.getPlatformData(projectData).projectRoot,
			...resourcePath,
		);
	}

	/**
	 * The purpose of this method is to delete the previously prepared user resources.
	 * The content of the `<platforms>/android/.../res` directory is based on user's resources and gradle project template from android-runtime.
	 * During preparation of the `<path to user's App_Resources>/Android` we want to clean all the users files from previous preparation,
	 * but keep the ones that were introduced during `platform add` of the android-runtime.
	 * Currently the Gradle project template contains resources only in values and values-v21 directories.
	 * So the current logic of the method is cleaning al resources from `<platforms>/android/.../res` that are not in `values.*` directories
	 * and that exist in the `<path to user's App_Resources>/Android/.../res` directory
	 * This means that if user has a resource file in values-v29 for example, builds the project and then deletes this resource,
	 * it will be kept in platforms directory. Reference issue: `https://github.com/NativeScript/nativescript-cli/issues/5083`
	 * Same is valid for files in `drawable-<resolution>` directories - in case in user's resources there's drawable-hdpi directory,
	 * which is deleted after the first build of app, it will remain in platforms directory.
	 */
	private cleanUpPreparedResources(projectData: IProjectData): void {
		let resourcesDirPath = path.join(
			projectData.appResourcesDirectoryPath,
			this.getPlatformData(projectData).normalizedPlatformName,
		);
		if (
			this.$androidResourcesMigrationService.hasMigrated(
				projectData.appResourcesDirectoryPath,
			)
		) {
			resourcesDirPath = path.join(
				resourcesDirPath,
				constants.SRC_DIR,
				constants.MAIN_DIR,
				constants.RESOURCES_DIR,
			);
		}

		const valuesDirRegExp = /^values/;
		if (this.$fs.exists(resourcesDirPath)) {
			const resourcesDirs = this.$fs
				.readDirectory(resourcesDirPath)
				.filter((resDir) => !resDir.match(valuesDirRegExp));
			const resDestinationDir = this.getResDestinationDir(projectData);
			_.each(resourcesDirs, (currentResource) => {
				this.$fs.deleteDirectory(path.join(resDestinationDir, currentResource));
			});
		}
	}

	private async trackKotlinUsage(projectRoot: string): Promise<void> {
		const buildStatistics = this.tryGetAndroidBuildStatistics(projectRoot);

		try {
			if (buildStatistics && buildStatistics.kotlinUsage) {
				const analyticsDelimiter = constants.AnalyticsEventLabelDelimiter;
				const hasUseKotlinPropertyInAppData = `hasUseKotlinPropertyInApp${analyticsDelimiter}${buildStatistics.kotlinUsage.hasUseKotlinPropertyInApp}`;
				const hasKotlinRuntimeClassesData = `hasKotlinRuntimeClasses${analyticsDelimiter}${buildStatistics.kotlinUsage.hasKotlinRuntimeClasses}`;
				await this.$analyticsService.trackEventActionInGoogleAnalytics({
					action: constants.TrackActionNames.UsingKotlin,
					additionalData: `${hasUseKotlinPropertyInAppData}${analyticsDelimiter}${hasKotlinRuntimeClassesData}`,
				});
			}
		} catch (e) {
			this.$logger.trace(
				`Failed to track android build statistics. Error is: ${e.message}`,
			);
		}
	}

	private tryGetAndroidBuildStatistics(projectRoot: string): any {
		const staticsFilePath = path.join(
			projectRoot,
			constants.ANDROID_ANALYTICS_DATA_DIR,
			constants.ANDROID_ANALYTICS_DATA_FILE,
		);
		let buildStatistics;

		if (this.$fs.exists(staticsFilePath)) {
			try {
				buildStatistics = this.$fs.readJson(staticsFilePath);
			} catch (e) {
				this.$logger.trace(
					`Unable to read android build statistics file. Error is ${e.message}`,
				);
			}
		}

		return buildStatistics;
	}
}

injector.register("androidProjectService", AndroidProjectService);
