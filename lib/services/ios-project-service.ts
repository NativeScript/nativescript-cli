import * as path from "path";
import * as shell from "shelljs";
import * as _ from "lodash";
import * as constants from "../constants";
import { Configurations } from "../common/constants";
import * as helpers from "../common/helpers";
import { attachAwaitDetach } from "../common/helpers";
import * as projectServiceBaseLib from "./platform-project-service-base";
import { PlistSession, Reporter } from "../tools/plist-merge/plist-session";
import { EOL, userInfo } from "os";
import * as plist from "plist";
import * as fastGlob from "fast-glob";
import { IOSProvisionService } from "./ios-provision-service";
import { IOSEntitlementsService } from "./ios-entitlements-service";
import { IOSBuildData } from "../data/build-data";
import {
	DEFAULT_TVOS_BUILD_XCCONFIG,
	DEFAULT_TVOS_INFO_PLIST,
} from "./ios/tvos-app-resources";
import { IOSPrepareData } from "../data/prepare-data";
import {
	BUILD_XCCONFIG_FILE_NAME,
	CONFIG_FILE_NAME_DISPLAY,
	IosProjectConstants,
} from "../constants";
import { hook } from "../common/helpers";
import {
	removePbxGroupWithFiles,
	removePluginFromPbxProject,
} from "../helpers/pbxproj-removal";
import {
	IPlatformData,
	IValidBuildOutputData,
	IPlatformEnvironmentRequirements,
} from "../definitions/platform";
import {
	IProjectData,
	ICocoaPodsService,
	IProjectDataService,
	IIOSExtensionsService,
	IIOSWatchAppService,
	IIOSNativeTargetService,
	IValidatePlatformOutput,
	IProjectConfigService,
} from "../definitions/project";

import { IBuildData } from "../definitions/build";
import {
	IXcprojService,
	IXcconfigService,
	IDependencyData,
	IOptions,
} from "../declarations";
import { IPluginData, IPluginsService } from "../definitions/plugins";
import {
	IFileSystem,
	IChildProcess,
	IErrors,
	IHostInfo,
	IPlistParser,
	ISysInfo,
	IRelease,
} from "../common/declarations";
import { IInjector } from "../common/definitions/yok";
import { injector } from "../common/yok";
import { INotConfiguredEnvOptions } from "../common/definitions/commands";
import { IProjectChangesInfo } from "../definitions/project-changes";
import { ITempService } from "../definitions/temp-service";
import {
	DERIVED_DATA_RELATIVE_PATH,
	getCompilationCachePath,
	getDerivedDataPath,
} from "./ios/ios-build-paths";
import {
	IOS_MAC_BUILD_DIR_NAME,
	iOSRuntimeCanRunOnMac,
} from "../common/mobile/ios/mac/ios-mac-constants";
import {
	metadataSectionFlag,
	setMetadataSectionFlag,
} from "./ios/embed-metadata-linker-flag";

interface INativeSourceCodeGroup {
	name: string;
	path: string;
	files: string[];
}

export const DevicePlatformSdkName = "iphoneos";
export const SimulatorPlatformSdkName = "iphonesimulator";
export const VisionDevicePlatformSdkName = "xros";
export const VisionSimulatorPlatformSdkName = "xrsimulator";
export const TvDevicePlatformSdkName = "appletvos";
export const TvSimulatorPlatformSdkName = "appletvsimulator";

const ADDED_NATIVE_SOURCES_FILE_NAME = ".ns-native-sources.json";

const FRAMEWORK_EXTENSIONS = [".framework", ".xcframework"];

const getPlatformSdkName = (buildData: IBuildData): string => {
	const forDevice =
		!buildData ||
		buildData.buildForDevice ||
		buildData.buildForMac ||
		buildData.buildForAppStore;
	const devicePlatformsConstants = injector.resolve("devicePlatformsConstants");
	const isvisionOS = devicePlatformsConstants.isvisionOS(buildData.platform);
	const istvOS = devicePlatformsConstants.istvOS(buildData.platform);

	if (isvisionOS) {
		return forDevice
			? VisionDevicePlatformSdkName
			: VisionSimulatorPlatformSdkName;
	}
	if (istvOS) {
		return forDevice ? TvDevicePlatformSdkName : TvSimulatorPlatformSdkName;
	}

	return forDevice ? DevicePlatformSdkName : SimulatorPlatformSdkName;
};

const getConfigurationName = (release: boolean): string => {
	return release ? Configurations.Release : Configurations.Debug;
};

export class IOSProjectService
	extends projectServiceBaseLib.PlatformProjectServiceBase
	implements IPlatformProjectService<IOSBuildData, IOSPrepareData>
{
	private static IOS_PROJECT_NAME_PLACEHOLDER = "__PROJECT_NAME__";
	private static IOS_PLATFORM_NAME = "ios";
	// CLI-managed folder under the platform root where we write generated
	// artifacts (e.g. plugin modulemaps) so we never write into node_modules
	private static GENERATED_PLUGINS_DIR_NAME = ".plugins";

	constructor(
		$fs: IFileSystem,
		private $options: IOptions,
		private $childProcess: IChildProcess,
		private $cocoapodsService: ICocoaPodsService,
		private $errors: IErrors,
		private $logger: ILogger,
		private $injector: IInjector,
		$projectDataService: IProjectDataService,
		private $devicePlatformsConstants: Mobile.IDevicePlatformsConstants,
		private $hostInfo: IHostInfo,
		private $xcprojService: IXcprojService,
		private $iOSProvisionService: IOSProvisionService,
		private $iOSSigningService: IiOSSigningService,
		private $pbxprojDomXcode: IPbxprojDomXcode,
		private $xcode: IXcode,
		private $iOSEntitlementsService: IOSEntitlementsService,
		private $platformEnvironmentRequirements: IPlatformEnvironmentRequirements,
		private $plistParser: IPlistParser,
		private $xcconfigService: IXcconfigService,
		private $xcodebuildService: IXcodebuildService,
		private $iOSExtensionsService: IIOSExtensionsService,
		private $iOSWatchAppService: IIOSWatchAppService,
		private $iOSNativeTargetService: IIOSNativeTargetService,
		private $sysInfo: ISysInfo,
		private $tempService: ITempService,
		private $spmService: ISPMService,
		private $mobileHelper: Mobile.IMobileHelper,
		private $projectConfigService: IProjectConfigService,
	) {
		super($fs, $projectDataService);
	}

	private _platformsDirCache: string = null;
	private _platformOverrideCache: string = null;
	private _platformData: IPlatformData = null;

	public getPlatformData(projectData: IProjectData): IPlatformData {
		if (!projectData && !this._platformData) {
			throw new Error(
				"First call of getPlatformData without providing projectData.",
			);
		}

		const currentOverride = this.$options.platformOverride ?? null;
		if (
			projectData &&
			projectData.platformsDir &&
			(this._platformsDirCache !== projectData.platformsDir ||
				this._platformOverrideCache !== currentOverride)
		) {
			const platform = this.$mobileHelper.normalizePlatformName(
				this.$options.platformOverride ?? this.$devicePlatformsConstants.iOS,
			);
			const projectRoot = this.$options.hostProjectPath
				? this.$options.hostProjectPath
				: path.join(projectData.platformsDir, platform.toLowerCase());
			const runtimePackage = this.$projectDataService.getRuntimePackage(
				projectData.projectDir,
				platform.toLowerCase() as constants.SupportedPlatform,
			);

			this._platformData = {
				frameworkPackageName: runtimePackage.name,
				normalizedPlatformName: platform,
				platformNameLowerCase: platform.toLowerCase(),
				appDestinationDirectoryPath: path.join(
					projectRoot,
					projectData.projectName,
				),
				platformProjectService: <any>this,
				projectRoot: projectRoot,
				getBuildOutputPath: (options: IBuildData): string => {
					const config = getConfigurationName(!options || options.release);
					return path.join(
						getDerivedDataPath(projectRoot, projectData.projectName),
						"Build",
						"Products",
						...(options?.buildForMac ? [IOS_MAC_BUILD_DIR_NAME] : []),
						`${config}-${getPlatformSdkName(options)}`,
					);
				},
				getValidBuildOutputData: (
					buildOptions: IBuildData,
				): IValidBuildOutputData => {
					if (buildOptions?.buildForMac) {
						return { packageNames: [`${projectData.projectName}.app`] };
					}

					const forDevice =
						!buildOptions ||
						!!buildOptions.buildForDevice ||
						!!buildOptions.buildForAppStore;
					if (forDevice) {
						const ipaFileName = _.find(
							this.$fs.readDirectory(
								this._platformData.getBuildOutputPath(buildOptions),
							),
							(entry) => path.extname(entry) === ".ipa",
						);
						return {
							packageNames: [ipaFileName, `${projectData.projectName}.ipa`],
						};
					}

					return {
						packageNames: [
							`${projectData.projectName}.app`,
							`${projectData.projectName}.zip`,
						],
					};
				},
				frameworkDirectoriesExtensions: FRAMEWORK_EXTENSIONS,
				frameworkDirectoriesNames: [
					"Metadata",
					"metadataGenerator",
					"NativeScript",
					"internal",
				],
				targetedOS: ["darwin"],
				configurationFileName: constants.INFO_PLIST_FILE_NAME,
				configurationFilePath: path.join(
					projectRoot,
					projectData.projectName,
					projectData.projectName + `-${constants.INFO_PLIST_FILE_NAME}`,
				),
				relativeToFrameworkConfigurationFilePath: path.join(
					"__PROJECT_NAME__",
					"__PROJECT_NAME__-Info.plist",
				),
				fastLivesyncFileExtensions: [
					".tiff",
					".tif",
					".jpg",
					"jpeg",
					"gif",
					".png",
					".bmp",
					".BMPf",
					".ico",
					".cur",
					".xbm",
				], // https://developer.apple.com/library/ios/documentation/UIKit/Reference/UIImage_Class/
			};
			this._platformsDirCache = projectData.platformsDir;
			this._platformOverrideCache = currentOverride;
		}

		return this._platformData;
	}

	public async validateOptions(
		projectId: string,
		provision: true | string,
		teamId: true | string,
	): Promise<boolean> {
		if (provision && teamId) {
			this.$errors.fail(
				"The options --provision and --teamId are mutually exclusive.",
			);
		}

		if (provision === true) {
			await this.$iOSProvisionService.listProvisions(projectId);
			this.$errors.fail(
				"Please provide provisioning profile uuid or name with the --provision option.",
			);
		}

		if (teamId === true) {
			await this.$iOSProvisionService.listTeams();
			this.$errors.fail(
				"Please provide team id or team name with the --teamId options.",
			);
		}

		return true;
	}

	public getAppResourcesDestinationDirectoryPath(
		projectData: IProjectData,
	): string {
		return path.join(
			this.getPlatformData(projectData).projectRoot,
			projectData.projectName,
			"Resources",
		);
	}

	public async validate(
		projectData: IProjectData,
		options: IOptions,
		notConfiguredEnvOptions?: INotConfiguredEnvOptions,
	): Promise<IValidatePlatformOutput> {
		if (!this.$hostInfo.isDarwin) {
			return;
		}

		const checkEnvironmentRequirementsOutput =
			await this.$platformEnvironmentRequirements.checkEnvironmentRequirements({
				platform: this.getPlatformData(projectData).normalizedPlatformName,
				projectDir: projectData.projectDir,
				options,
				notConfiguredEnvOptions,
			});

		if (
			checkEnvironmentRequirementsOutput &&
			checkEnvironmentRequirementsOutput.canExecute
		) {
			const xcodeWarning = await this.$sysInfo.getXcodeWarning();
			if (xcodeWarning) {
				this.$logger.warn(xcodeWarning);
			}
		}
		return {
			checkEnvironmentRequirementsOutput,
		};
	}

	public async createProject(
		frameworkDir: string,
		frameworkVersion: string,
		projectData: IProjectData,
	): Promise<void> {
		this.$fs.ensureDirectoryExists(
			path.join(
				this.getPlatformData(projectData).projectRoot,
				IOSProjectService.IOS_PROJECT_NAME_PLACEHOLDER,
			),
		);
		shell.cp(
			"-R",
			path.join(frameworkDir, "*"),
			this.getPlatformData(projectData).projectRoot,
		);
	}

	//TODO: plamen5kov: revisit this method, might have unnecessary/obsolete logic
	public async interpolateData(projectData: IProjectData): Promise<void> {
		const projectRootFilePath = path.join(
			this.getPlatformData(projectData).projectRoot,
			IOSProjectService.IOS_PROJECT_NAME_PLACEHOLDER,
		);
		// Starting with NativeScript for iOS 1.6.0, the project Info.plist file resides not in the platform project,
		// but in the hello-world app template as a platform specific resource.
		if (
			this.$fs.exists(
				path.join(
					projectRootFilePath,
					IOSProjectService.IOS_PROJECT_NAME_PLACEHOLDER + "-Info.plist",
				),
			)
		) {
			this.replaceFileName("-Info.plist", projectRootFilePath, projectData);
		}
		this.replaceFileName("-Prefix.pch", projectRootFilePath, projectData);
		if (
			this.$fs.exists(
				path.join(
					projectRootFilePath,
					IOSProjectService.IOS_PROJECT_NAME_PLACEHOLDER + ".entitlements",
				),
			)
		) {
			this.replaceFileName(".entitlements", projectRootFilePath, projectData);
		}

		const xcschemeDirPath = path.join(
			this.getPlatformData(projectData).projectRoot,
			IOSProjectService.IOS_PROJECT_NAME_PLACEHOLDER +
				IosProjectConstants.XcodeProjExtName,
			"xcshareddata/xcschemes",
		);
		const xcschemeFilePath = path.join(
			xcschemeDirPath,
			IOSProjectService.IOS_PROJECT_NAME_PLACEHOLDER +
				IosProjectConstants.XcodeSchemeExtName,
		);

		if (this.$fs.exists(xcschemeFilePath)) {
			this.$logger.trace(
				"Found shared scheme at xcschemeFilePath, renaming to match project name.",
			);
			this.$logger.trace("Checkpoint 0");
			this.replaceFileContent(xcschemeFilePath, projectData);
			this.$logger.trace("Checkpoint 1");
			this.replaceFileName(
				IosProjectConstants.XcodeSchemeExtName,
				xcschemeDirPath,
				projectData,
			);
			this.$logger.trace("Checkpoint 2");
		} else {
			this.$logger.trace(
				"Copying xcscheme from template not found at " + xcschemeFilePath,
			);
		}

		this.replaceFileName(
			IosProjectConstants.XcodeProjExtName,
			this.getPlatformData(projectData).projectRoot,
			projectData,
		);

		const pbxprojFilePath = this.getPbxProjPath(projectData);
		this.replaceFileContent(pbxprojFilePath, projectData);

		const internalDirPath = path.join(projectRootFilePath, "..", "internal");
		const xcframeworksFilePath = path.join(internalDirPath, "XCFrameworks.zip");
		if (this.$fs.exists(xcframeworksFilePath)) {
			await this.$fs.unzip(xcframeworksFilePath, internalDirPath);
			this.$fs.deleteFile(xcframeworksFilePath);
		}
	}

	public interpolateConfigurationFile(projectData: IProjectData): void {
		return undefined;
	}

	public async cleanProject(projectRoot: string): Promise<void> {
		return null;
	}

	public afterCreateProject(
		projectRoot: string,
		projectData: IProjectData,
	): void {
		this.$fs.rename(
			path.join(projectRoot, IOSProjectService.IOS_PROJECT_NAME_PLACEHOLDER),
			path.join(projectRoot, projectData.projectName),
		);
	}

	@hook("buildIOS")
	public async buildProject(
		projectRoot: string,
		projectData: IProjectData,
		buildData: IOSBuildData,
	): Promise<void> {
		const platformData = this.getPlatformData(projectData);
		this.ensureWorkspaceDerivedDataLocation(projectData, platformData);

		// On a first build, the runtime (and any other Swift packages) download
		// here. Pre-resolve under a clear spinner so the subsequent
		// "Xcode build..." step doesn't appear to hang while that happens.
		await this.$spmService.ensureSPMDependenciesResolved(
			platformData,
			projectData,
		);

		const handler = (data: any) => {
			this.emit(constants.BUILD_OUTPUT_EVENT_NAME, data);
		};

		if (buildData.buildForMac) {
			this.warnIfRuntimeCannotRunOnMac(projectData);
			if (buildData.iCloudContainerEnvironment) {
				this.$logger.warn(
					"--i-cloud-container-environment has no effect when building for the Mac: it is applied when exporting an archive, and Mac builds aren't archived.",
				);
			}
			await this.$iOSSigningService.setupSigningForDevice(
				projectRoot,
				projectData,
				buildData,
			);
			await attachAwaitDetach(
				constants.BUILD_OUTPUT_EVENT_NAME,
				this.$childProcess,
				handler,
				this.$xcodebuildService.buildForMac(
					platformData,
					projectData,
					<any>buildData,
				),
			);
		} else if (buildData.buildForDevice) {
			await this.$iOSSigningService.setupSigningForDevice(
				projectRoot,
				projectData,
				buildData,
			);
			await attachAwaitDetach(
				constants.BUILD_OUTPUT_EVENT_NAME,
				this.$childProcess,
				handler,
				buildData.buildForAppStore &&
					this.$devicePlatformsConstants.istvOS(buildData.platform)
					? this.$xcodebuildService.buildForAppStore(
							platformData,
							projectData,
							<any>buildData,
						)
					: this.$xcodebuildService.buildForDevice(
							platformData,
							projectData,
							<any>buildData,
						),
			);
		} else if (buildData.buildForAppStore) {
			await attachAwaitDetach(
				constants.BUILD_OUTPUT_EVENT_NAME,
				this.$childProcess,
				handler,
				this.$xcodebuildService.buildForAppStore(
					platformData,
					projectData,
					<any>buildData,
				),
			);
		} else {
			await attachAwaitDetach(
				constants.BUILD_OUTPUT_EVENT_NAME,
				this.$childProcess,
				handler,
				this.$xcodebuildService.buildForSimulator(
					platformData,
					projectData,
					<any>buildData,
				),
			);
		}

		this.validateApplicationIdentifier(projectData);
	}

	private warnIfRuntimeCannotRunOnMac(projectData: IProjectData): void {
		const { version } = this.$projectDataService.getRuntimePackage(
			projectData.projectDir,
			constants.PlatformTypes.ios,
		);
		if (!iOSRuntimeCanRunOnMac(version)) {
			this.$logger.warn(
				`@nativescript/ios ${version} stops at launch on a Mac. Use @nativescript/ios 9.1.1 or later, or @nativescript/ios@next.`,
			);
		}
	}

	public isPlatformPrepared(
		projectRoot: string,
		projectData: IProjectData,
	): boolean {
		return this.$fs.exists(
			path.join(
				projectRoot,
				projectData.projectName,
				constants.APP_FOLDER_NAME,
			),
		);
	}

	public cleanDeviceTempFolder(deviceIdentifier: string): Promise<void> {
		return Promise.resolve();
	}

	private async isDynamicFramework(frameworkPath: string): Promise<boolean> {
		const isDynamicFrameworkBundle = async (frameworkBinaryPath: string) => {
			const fileResult = (
				await this.$childProcess.spawnFromEvent(
					"file",
					[frameworkBinaryPath],
					"close",
				)
			).stdout;
			const isDynamicallyLinked = _.includes(fileResult, "dynamically linked");
			return isDynamicallyLinked;
		};

		if (path.extname(frameworkPath) === ".xcframework") {
			let isDynamic = true;
			const plistJson = this.$plistParser.parseFileSync(
				path.join(frameworkPath, "Info.plist"),
			);
			for (const library of plistJson.AvailableLibraries) {
				const singlePlatformFramework = path.join(
					frameworkPath,
					library.LibraryIdentifier,
					library.LibraryPath,
				);
				if (this.$fs.exists(singlePlatformFramework)) {
					const frameworkName = path.basename(
						singlePlatformFramework,
						path.extname(singlePlatformFramework),
					);
					let frameworkBinaryPath = path.join(
						singlePlatformFramework,
						frameworkName,
					);
					if (library.BinaryPath) {
						frameworkBinaryPath = path.join(
							frameworkPath,
							library.LibraryIdentifier,
							library.BinaryPath,
						);
					}
					isDynamic = await isDynamicFrameworkBundle(frameworkBinaryPath);
					break;
				}
			}
			return isDynamic;
		} else {
			const frameworkName = path.basename(
				frameworkPath,
				path.extname(frameworkPath),
			);
			return await isDynamicFrameworkBundle(
				path.join(frameworkPath, frameworkName),
			);
		}
	}

	// Track added frameworks by name to prevent duplicates in monorepo/workspace setups
	// where the same plugin may exist in multiple node_modules paths
	private _addedFrameworks: Set<string> = new Set();

	/**
	 * Clears the framework and static library tracking sets. Should be called at the start of a new prepare cycle.
	 */
	public clearFrameworksCache(): void {
		this._addedFrameworks.clear();
		this._addedStaticLibs.clear();
	}

	/**
	 * Xcode fails the whole build when a linked xcframework has no library for
	 * the platform being built.
	 */
	private isMissingTvOSLibrary(
		frameworkPath: string,
		projectData: IProjectData,
	): boolean {
		if (
			path.extname(frameworkPath) !== ".xcframework" ||
			!this.$devicePlatformsConstants.istvOS(
				this.getPlatformData(projectData).normalizedPlatformName,
			)
		) {
			return false;
		}

		const { AvailableLibraries } = this.$plistParser.parseFileSync(
			path.join(frameworkPath, "Info.plist"),
		);
		return !AvailableLibraries.some(
			(library: { SupportedPlatform: string }) =>
				library.SupportedPlatform === "tvos",
		);
	}

	private async addFramework(
		frameworkPath: string,
		projectData: IProjectData,
	): Promise<void> {
		if (this.$hostInfo.isWindows) {
			return;
		}

		// Check if framework with same name already added (prevents duplicate output errors in monorepos)
		const frameworkName = path.basename(frameworkPath);
		if (this._addedFrameworks.has(frameworkName)) {
			this.$logger.trace(
				`Framework ${frameworkName} already added, skipping duplicate from ${frameworkPath}`,
			);
			return;
		}
		if (this.isMissingTvOSLibrary(frameworkPath, projectData)) {
			this.$logger.warn(
				`Skipping ${frameworkPath} because it has no tvOS library. Native APIs it provides will not be available on tvOS.`,
			);
			return;
		}
		this._addedFrameworks.add(frameworkName);

		this.validateFramework(frameworkPath);

		const project = this.createPbxProj(projectData);
		const frameworkAddOptions: IXcode.Options = { customFramework: true };
		const dynamic = await this.isDynamicFramework(frameworkPath);
		if (dynamic) {
			frameworkAddOptions["embed"] = true;
			frameworkAddOptions["sign"] = true;
		}

		if (this.$options.hostProjectPath) {
			// always mark xcframeworks for embedding
			frameworkAddOptions["embed"] = true;
			frameworkAddOptions["sign"] = false;
		}

		// Note: we used to prepend "$(SRCROOT)/" to the framework path, but seems like it's not needed anymore
		// "$(SRCROOT)/" +
		const frameworkRelativePath = this.getLibSubpathRelativeToProjectPath(
			frameworkPath,
			projectData,
		);
		project.addFramework(frameworkRelativePath, frameworkAddOptions);

		// filePathsArray, buildPhaseType, comment, target, optionsOrFolderType, subfolderPath
		// project.addBuildPhase(
		// 	[],
		// 	"PBXShellScriptBuildPhase",
		// 	"Debug SRCROOT",
		// 	undefined,
		// 	{
		// 		shellPath: "/bin/sh",
		// 		shellScript: `echo "SRCROOT: $SRCROOT"`,
		// 	}
		// );

		this.savePbxProj(project, projectData);
	}

	// Track added static libraries by name to prevent duplicates in monorepo/workspace setups
	private _addedStaticLibs: Set<string> = new Set();

	private async addStaticLibrary(
		staticLibPath: string,
		projectData: IProjectData,
	): Promise<void> {
		// Check if static library with same name already added (prevents duplicate errors in monorepos)
		const libraryName = path.basename(staticLibPath, ".a");
		if (this._addedStaticLibs.has(libraryName)) {
			this.$logger.trace(
				`Static library ${libraryName} already added, skipping duplicate from ${staticLibPath}`,
			);
			return;
		}
		this._addedStaticLibs.add(libraryName);

		// Copy files to lib folder.
		const headersSubpath = path.join(
			path.dirname(staticLibPath),
			"include",
			libraryName,
		);

		// Add static library to project file and setup header search paths
		const project = this.createPbxProj(projectData);
		const relativeStaticLibPath = this.getLibSubpathRelativeToProjectPath(
			staticLibPath,
			projectData,
		);
		project.addFramework(relativeStaticLibPath);

		const relativeHeaderSearchPath = path.join(
			this.getLibSubpathRelativeToProjectPath(headersSubpath, projectData),
		);
		project.addToHeaderSearchPaths({ relativePath: relativeHeaderSearchPath });

		// Write the generated modulemap into a CLI-managed folder under the
		// platform root (never into node_modules). The modulemap references the
		// plugin's headers in-place via relative paths, so nothing is copied.
		const modulemapDir = path.join(
			this.getPlatformData(projectData).projectRoot,
			IOSProjectService.GENERATED_PLUGINS_DIR_NAME,
			libraryName,
		);
		const hasModulemap = this.generateModulemap(
			headersSubpath,
			libraryName,
			modulemapDir,
		);
		if (hasModulemap) {
			// Put the modulemap dir on the header search path so clang discovers
			// the module there instead of inside node_modules.
			project.addToHeaderSearchPaths({
				relativePath: this.getLibSubpathRelativeToProjectPath(
					modulemapDir,
					projectData,
				),
			});
		}
		this.savePbxProj(project, projectData);
	}

	public async prepareProject(
		projectData: IProjectData,
		prepareData: IOSPrepareData,
	): Promise<void> {
		const platformData = this.getPlatformData(projectData);
		const projectRoot = this.$options.hostProjectPath
			? this.$options.hostProjectPath
			: platformData.projectRoot;

		const pluginsData = this.getAllProductionPlugins(projectData);
		const pbxProjPath = this.getPbxProjPath(projectData);

		this.$iOSExtensionsService.removeExtensions({ pbxProjPath });
		await this.addExtensions(projectData, pluginsData);

		const resourcesDirectoryPath = projectData.getAppResourcesDirectoryPath();

		const provision = prepareData && prepareData.provision;
		const teamId = prepareData && prepareData.teamId;
		if (provision) {
			await this.$iOSSigningService.setupSigningFromProvision(
				projectRoot,
				projectData,
				provision,
				prepareData.mobileProvisionData,
			);
		}
		if (teamId) {
			await this.$iOSSigningService.setupSigningFromTeam(
				projectRoot,
				projectData,
				teamId,
			);
		}

		const project = this.createPbxProj(projectData);

		if (this.$options.hostProjectPath) {
			try {
				project.addPbxGroup([], "NativeScript", "NativeScript", null, {
					isMain: true,
					filesRelativeToProject: true,
					uuid: "NATIVESCRIPTNATIVESCRIPT",
				});

				/**
				 * 1. Add platforms/ios/{projectname}/app build to the host app
				 */
				// Note: allow customization of this targetFolderName
				// const targetFolderName = "app";

				const buildFolderPath = path.join(
					this.$options.hostProjectPath,
					projectData.projectName,
					// targetFolderName
				);

				project.addResourceFile(
					buildFolderPath,
					{},
					"NATIVESCRIPTNATIVESCRIPT",
				);

				// filePathsArray, buildPhaseType, comment, target, optionsOrFolderType, subfolderPath
				// project.addBuildPhase(
				// 	[],
				// 	"PBXShellScriptBuildPhase",
				// 	"Copy Metadata (DEBUG)",
				// 	undefined,
				// 	{
				// 		shellPath: "/bin/sh",
				// 		shellScript: `cp ./platforms/ios/build/Debug-iphonesimulator/metadata-arm64.bin $CONFIGURATION_BUILD_DIR`,
				// 		outputPaths: [
				// 			JSON.stringify("$(CONFIGURATION_BUILD_DIR)/metadata-arm64.bin"),
				// 			// JSON.stringify("$(CONFIGURATION_BUILD_DIR)/metadata-arm64e.bin"),
				// 			// JSON.stringify("$(CONFIGURATION_BUILD_DIR)/metadata-i386.bin"),
				// 			// JSON.stringify("$(CONFIGURATION_BUILD_DIR)/metadata-x86_64.bin"),
				// 		],
				// 	}
				// );

				const metadataPath = path.relative(
					this.$options.hostProjectPath,
					buildFolderPath,
				);
				setMetadataSectionFlag(
					project,
					metadataSectionFlag(`${metadataPath}/metadata-arm64.bin`),
				);

				// // no shorthand way to get UUID of build phase that i can tell
				// // methods return the phase as an object but ommitted the actual key (uuid we need)
				// // this does it same way nativescript-dev-xcode does but gets the uuid we need
				// const resourcesBuildPhaseKeys = Object.keys(
				// 	project.hash.project.objects["PBXResourcesBuildPhase"]
				// );
				// // console.log('resourcesBuildPhaseKeys:', resourcesBuildPhaseKeys);
				// const buildPhaseUUID = resourcesBuildPhaseKeys[0];

				// const comment = `${targetFolderName} in Resources`;
				// project.hash.project.objects["PBXResourcesBuildPhase"][
				// 	buildPhaseUUID
				// ].files.forEach((f: any) => {
				// 	console.log(f);
				// });
				// if (
				// 	!project.hash.project.objects["PBXResourcesBuildPhase"][
				// 		buildPhaseUUID
				// 	].files.find((f: any) => f.comment === comment)
				// ) {
				// 	project.addResourceFile(buildFolderPath, {}, buildPhaseUUID);
				// }

				/**
				 * 2. Ensure metadata is copied as a file
				 * 		The apps metadata-{arch}.bin should be added as a file reference.
				 */
				// TODO

				this.savePbxProj(project, projectData);
			} catch (err) {
				this.$logger.error(
					`Error adding the NativeScript group to the host project ${this.$options.hostProjectPath}. The host project may be left partially configured.`,
					err,
				);
			}
		}

		const resources = project.pbxGroupByName("Resources");
		if (resources && !this.$options.hostProjectPath) {
			const references = project.pbxFileReferenceSection();

			const xcodeProjectImages = _.map(<any[]>resources.children, (resource) =>
				this.replace(references[resource.value].name),
			);
			this.$logger.trace("Images from Xcode project");
			this.$logger.trace(xcodeProjectImages);

			const appResourcesImages = this.$fs.readDirectory(
				this.getAppResourcesDestinationDirectoryPath(projectData),
			);
			this.$logger.trace("Current images from App_Resources");
			this.$logger.trace(appResourcesImages);

			const imagesToAdd = _.difference(appResourcesImages, xcodeProjectImages);
			this.$logger.trace(
				`New images to add into xcode project: ${imagesToAdd.join(", ")}`,
			);
			_.each(imagesToAdd, (image) =>
				project.addResourceFile(
					path.relative(
						this.getPlatformData(projectData).projectRoot,
						path.join(
							this.getAppResourcesDestinationDirectoryPath(projectData),
							image,
						),
					),
				),
			);

			const imagesToRemove = _.difference(
				xcodeProjectImages,
				appResourcesImages,
			);
			this.$logger.trace(
				`Images to remove from xcode project: ${imagesToRemove.join(", ")}`,
			);
			_.each(imagesToRemove, (image) =>
				project.removeResourceFile(
					path.join(
						this.getAppResourcesDestinationDirectoryPath(projectData),
						image,
					),
				),
			);

			this.savePbxProj(project, projectData);

			let resourcesNativeCodePath = path.join(
				resourcesDirectoryPath,
				platformData.normalizedPlatformName,
				constants.NATIVE_SOURCE_FOLDER,
			);

			if (!this.$fs.exists(resourcesNativeCodePath)) {
				resourcesNativeCodePath = path.join(
					resourcesDirectoryPath,
					this.$devicePlatformsConstants.iOS,
					constants.NATIVE_SOURCE_FOLDER,
				);
			}

			const nativeSource = this.$projectConfigService.getValue(
				`${this._platformData.platformNameLowerCase}.NativeSource`,
				[],
			);

			await this.prepareAppNativeSources(
				resourcesNativeCodePath,
				nativeSource ?? [],
				projectData,
			);
		}

		const addedWatchApp = await this.$iOSWatchAppService.addWatchAppFromPath({
			watchAppFolderPath: path.join(
				resourcesDirectoryPath,
				platformData.normalizedPlatformName,
			),
			projectData,
			platformData,
			pbxProjPath,
		});

		if (addedWatchApp) {
			this.$logger.warn(
				"The support for Apple Watch App is currently in Beta. For more information about the current development state and any known issues, please check the relevant GitHub issue: https://github.com/NativeScript/nativescript-cli/issues/4589",
			);
		}

		this.ensureWorkspaceDerivedDataLocation(projectData, platformData);
	}

	public prepareAppResources(projectData: IProjectData): void {
		const platformData = this.getPlatformData(projectData);
		const projectAppResourcesPath = projectData.getAppResourcesDirectoryPath(
			projectData.projectDir,
		);
		const platformsAppResourcesPath =
			this.getAppResourcesDestinationDirectoryPath(projectData);

		this.$fs.deleteDirectory(platformsAppResourcesPath);
		this.$fs.ensureDirectoryExists(platformsAppResourcesPath);

		const platformAppResourcesPath = path.join(
			projectAppResourcesPath,
			platformData.normalizedPlatformName,
		);

		// this allows App_Resources/visionOS
		if (this.$fs.exists(platformAppResourcesPath)) {
			this.$fs.copyFile(
				path.join(platformAppResourcesPath, "*"),
				platformsAppResourcesPath,
			);
		} else {
			// otherwise falls back to App_Resources/iOS
			this.$fs.copyFile(
				path.join(
					projectAppResourcesPath,
					this.$devicePlatformsConstants.iOS,
					"*",
				),
				platformsAppResourcesPath,
			);
		}

		this.$fs.deleteFile(
			path.join(platformsAppResourcesPath, platformData.configurationFileName),
		);
		this.$fs.deleteFile(
			path.join(platformsAppResourcesPath, constants.PODFILE_NAME),
		);

		this.$fs.deleteDirectory(
			path.join(platformsAppResourcesPath, constants.NATIVE_SOURCE_FOLDER),
		);
		this.$fs.deleteDirectory(
			path.join(platformsAppResourcesPath, constants.NATIVE_EXTENSION_FOLDER),
		);
		this.$fs.deleteDirectory(path.join(platformsAppResourcesPath, "watchapp"));
		this.$fs.deleteDirectory(
			path.join(platformsAppResourcesPath, "watchextension"),
		);
	}

	public async processConfigurationFilesFromAppResources(
		projectData: IProjectData,
		opts: IRelease,
	): Promise<void> {
		await this.mergeInfoPlists(projectData, opts);
		await this.$iOSEntitlementsService.merge(projectData);
		await this.mergeProjectXcconfigFiles(projectData);
	}

	public ensureConfigurationFileInAppResources(
		projectData?: IProjectData,
	): void {
		if (!projectData) {
			return;
		}

		const platformData = this.getPlatformData(projectData);
		if (
			!this.$devicePlatformsConstants.istvOS(platformData.platformNameLowerCase)
		) {
			return;
		}

		const tvOSAppResourcesPath = path.join(
			projectData.appResourcesDirectoryPath,
			platformData.normalizedPlatformName,
		);
		if (this.$fs.exists(tvOSAppResourcesPath)) {
			return;
		}

		// The directory's existence is what marks it initialized, so a partial
		// write must not leave it behind.
		try {
			this.$fs.writeFile(
				path.join(tvOSAppResourcesPath, platformData.configurationFileName),
				DEFAULT_TVOS_INFO_PLIST,
			);
			this.$fs.writeFile(
				path.join(tvOSAppResourcesPath, constants.BUILD_XCCONFIG_FILE_NAME),
				DEFAULT_TVOS_BUILD_XCCONFIG,
			);
		} catch (error) {
			this.$fs.deleteDirectory(tvOSAppResourcesPath);
			throw error;
		}
		this.$logger.info(
			`Created ${path.relative(projectData.projectDir, tvOSAppResourcesPath)} with a default Info.plist and build.xcconfig.`,
		);
	}

	private async mergeInfoPlists(
		projectData: IProjectData,
		buildOptions: IRelease,
	): Promise<void> {
		const projectDir = projectData.projectDir;
		const infoPlistPath = path.join(
			projectData.appResourcesDirectoryPath,
			this.getPlatformData(projectData).normalizedPlatformName,
			this.getPlatformData(projectData).configurationFileName,
		);
		this.ensureConfigurationFileInAppResources(projectData);

		const reporterTraceMessage = "Info.plist:";
		const reporter: Reporter = {
			log: (txt: string) =>
				this.$logger.trace(`${reporterTraceMessage} ${txt}`),
			warn: (txt: string) =>
				this.$logger.warn(`${reporterTraceMessage} ${txt}`),
		};

		const session = new PlistSession(reporter);
		const makePatch = (plistPath: string) => {
			if (!this.$fs.exists(plistPath)) {
				this.$logger.trace("No plist found at: " + plistPath);
				return;
			}

			this.$logger.trace("Schedule merge plist at: " + plistPath);
			session.patch({
				name: path.relative(projectDir, plistPath),
				read: () => this.$fs.readText(plistPath),
			});
		};

		const allPlugins = this.getAllProductionPlugins(projectData);
		for (const plugin of allPlugins) {
			const pluginInfoPlistPath = path.join(
				plugin.pluginPlatformsFolderPath(IOSProjectService.IOS_PLATFORM_NAME),
				this.getPlatformData(projectData).configurationFileName,
			);
			makePatch(pluginInfoPlistPath);
		}

		makePatch(infoPlistPath);

		if (projectData.projectIdentifiers && projectData.projectIdentifiers.ios) {
			session.patch({
				name: "CFBundleIdentifier from package.json nativescript.id",
				read: () =>
					`<?xml version="1.0" encoding="UTF-8"?>
						<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
						<plist version="1.0">
						<dict>
							<key>CFBundleIdentifier</key>
							<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
						</dict>
						</plist>`,
			});
		}

		if (
			!buildOptions.release &&
			projectData.projectIdentifiers &&
			projectData.projectIdentifiers.ios
		) {
			session.patch({
				name: "CFBundleURLTypes from package.json nativescript.id",
				read: () =>
					`<?xml version="1.0" encoding="UTF-8"?>
						<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
						<plist version="1.0">
						<dict>
							<key>CFBundleURLTypes</key>
							<array>
								<dict>
									<key>CFBundleTypeRole</key>
									<string>Editor</string>
									<key>CFBundleURLSchemes</key>
									<array>
										<string>${projectData.projectIdentifiers.ios.replace(
											/[^A-Za-z0-9]/g,
											"",
										)}</string>
									</array>
								</dict>
							</array>
						</dict>
						</plist>`,
			});
		}

		const plistContent = session.build();

		this.$logger.trace(
			"Info.plist: Write to: " +
				this.getPlatformData(projectData).configurationFilePath,
		);
		this.$fs.writeFile(
			this.getPlatformData(projectData).configurationFilePath,
			plistContent,
		);
	}

	private getAllProductionPlugins(projectData: IProjectData): IPluginData[] {
		return (<IPluginsService>(
			this.$injector.resolve("pluginsService")
		)).getAllProductionPlugins(
			projectData,
			this.getPlatformData(projectData).platformNameLowerCase,
		);
	}

	private replace(name: string): string {
		if (_.startsWith(name, '"')) {
			name = name.substr(1, name.length - 2);
		}

		return name.replace(/\\\"/g, '"');
	}

	private getLibSubpathRelativeToProjectPath(
		targetPath: string,
		projectData: IProjectData,
	): string {
		const projectRoot = this.getPlatformData(projectData).projectRoot;
		const frameworkPath = path.relative(projectRoot, targetPath);
		// console.log({
		// 	targetPath,
		// 	projectRoot,
		// 	frameworkPath,
		// 	resolved: path.resolve(projectRoot, frameworkPath),
		// });
		return frameworkPath;
	}

	private getPbxProjPath(projectData: IProjectData): string {
		if (this.$options.hostProjectPath) {
			let xcodeProjectPath = this.$xcprojService.findXcodeProject(
				this.$options.hostProjectPath,
			);
			if (!xcodeProjectPath) {
				this.$errors.fail("Xcode project not found at the specified directory");
			}
			return path.join(xcodeProjectPath, "project.pbxproj");
		}
		return path.join(
			this.$xcprojService.getXcodeprojPath(
				projectData,
				this.getPlatformData(projectData).projectRoot,
			),
			"project.pbxproj",
		);
	}

	private createPbxProj(projectData: IProjectData): any {
		const project = new this.$xcode.project(this.getPbxProjPath(projectData));
		project.parseSync();

		return project;
	}

	private savePbxProj(
		project: any,
		projectData: IProjectData,
		omitEmptyValues?: boolean,
	): void {
		return this.$fs.writeFile(
			this.getPbxProjPath(projectData),
			project.writeSync({ omitEmptyValues }),
		);
	}

	public async preparePluginNativeCode(
		pluginData: IPluginData,
		projectData: IProjectData,
		opts?: any,
	): Promise<void> {
		const pluginPlatformsFolderPath = pluginData.pluginPlatformsFolderPath(
			IOSProjectService.IOS_PLATFORM_NAME,
		);

		const sourcePath = path.join(pluginPlatformsFolderPath, "src");
		await this.prepareNativeSourceCode(
			pluginData.name,
			sourcePath,
			projectData,
		);

		await this.prepareResources(
			pluginPlatformsFolderPath,
			pluginData,
			projectData,
		);
		await this.prepareFrameworks(
			pluginPlatformsFolderPath,
			pluginData,
			projectData,
		);
		await this.prepareStaticLibs(
			pluginPlatformsFolderPath,
			pluginData,
			projectData,
		);
	}

	public shouldRepreparePlugin(
		pluginData: IPluginData,
		projectData: IProjectData,
	): boolean {
		const pluginPlatformsFolderPath = pluginData.pluginPlatformsFolderPath(
			IOSProjectService.IOS_PLATFORM_NAME,
		);

		for (const fileName of this.getAllLibsForPluginWithFileExtension(
			pluginData,
			".a",
		)) {
			const staticLibPath = path.join(pluginPlatformsFolderPath, fileName);
			const libraryName = path.basename(staticLibPath, ".a");
			const headersSubpath = path.join(
				path.dirname(staticLibPath),
				"include",
				libraryName,
			);

			if (!this.$fs.exists(headersSubpath)) {
				continue;
			}

			const headerFiles = this.$fs
				.readDirectory(headersSubpath)
				.filter(
					(f) =>
						path.extname(f) === ".h" &&
						this.$fs.getFsStats(path.join(headersSubpath, f)).isFile(),
				);

			if (
				headerFiles.length > 0 &&
				!this.$fs.exists(path.join(headersSubpath, "module.modulemap"))
			) {
				this.$logger.trace(
					`Plugin ${pluginData.name}: modulemap missing at ${headersSubpath}, will re-prepare`,
				);
				return true;
			}
		}

		return false;
	}

	public async removePluginNativeCode(
		pluginData: IPluginData,
		projectData: IProjectData,
	): Promise<void> {
		const projectRoot = this.getPlatformData(projectData).projectRoot;
		const project = this.createPbxProj(projectData);
		removePluginFromPbxProject(project, {
			pluginName: pluginData.name,
			pluginPlatformsDir: pluginData.pluginPlatformsFolderPath(
				IOSProjectService.IOS_PLATFORM_NAME,
			),
			projectRoot,
			generatedModulemapsDir: path.join(
				projectRoot,
				IOSProjectService.GENERATED_PLUGINS_DIR_NAME,
			),
		});
		this.savePbxProj(project, projectData);

		this.$cocoapodsService.removePodfileFromProject(
			pluginData.name,
			this.$cocoapodsService.getPluginPodfilePath(pluginData),
			projectData,
			projectRoot,
		);
	}

	public async handleNativeDependenciesChange(
		projectData: IProjectData,
		opts: IRelease,
	): Promise<void> {
		// Clear framework tracking for fresh duplicate detection
		this.clearFrameworksCache();

		const platformData = this.getPlatformData(projectData);
		const pluginsData = this.getAllProductionPlugins(projectData);
		this.setProductBundleIdentifier(projectData);

		await this.applyPluginsCocoaPods(pluginsData, projectData, platformData);
		await this.$cocoapodsService.applyPodfileFromAppResources(
			projectData,
			platformData,
		);
		await this.$cocoapodsService.applyPodfileArchExclusions(
			projectData,
			platformData,
		);
		await this.$cocoapodsService.applyPodfileBuildSettings(
			projectData,
			platformData,
			this.getCompilationCacheSettings(projectData),
		);
		await this.$cocoapodsService.applyPodfileFromExtensions(
			projectData,
			platformData,
		);

		const projectPodfilePath = this.$cocoapodsService.getProjectPodfilePath(
			platformData.projectRoot,
		);
		const xcodeProjPath = this.$xcprojService.getXcodeprojPath(
			projectData,
			platformData.projectRoot,
		);
		if (this.$fs.exists(projectPodfilePath)) {
			await this.$cocoapodsService.executePodInstall(
				platformData.projectRoot,
				xcodeProjPath,
			);
			// The `pod install` command adds a new target to the .pbxproject. This target adds additional build phases to Xcode project.
			// Some of these phases relies on env variables (like PODS_PODFILE_DIR_PATH or PODS_ROOT).
			// These variables are produced from merge of pod's xcconfig file and project's xcconfig file.
			// So the correct order is `pod install` to be executed before merging pod's xcconfig file.
			await this.$cocoapodsService.mergePodXcconfigFile(
				projectData,
				platformData,
				opts,
			);
		} else if (!this.$options.hostProjectPath) {
			await this.$cocoapodsService.removeUnusedPods(
				platformData.projectRoot,
				xcodeProjPath,
			);
		}

		const pluginSpmPackages = [];
		for (const plugin of pluginsData) {
			if (plugin.fullPath) {
				const pluginConfigPath = path.join(
					plugin.fullPath,
					constants.CONFIG_FILE_NAME_TS,
				);
				if (this.$fs.exists(pluginConfigPath)) {
					// Plugin packages may ship compiled .js artifacts next to their
					// .ts config; the dual-config warning is guidance for the user's
					// own project and would be misleading here.
					const config = this.$projectConfigService.readConfig(
						plugin.fullPath,
						{ suppressWarnings: true },
					);
					let packages = _.get(
						config,
						`${platformData.platformNameLowerCase}.SPMPackages`,
						[],
					);
					if (
						!packages.length &&
						this.$devicePlatformsConstants.istvOS(
							platformData.platformNameLowerCase,
						)
					) {
						// tvOS shares the iOS native project; plugins that have not added a
						// `tvos` section keep working through their `ios` SPM packages.
						packages = _.get(config, "ios.SPMPackages", []);
					}
					if (packages.length) {
						for (const pkg of packages) {
							// a plugin's local package path is naturally authored relative
							// to the plugin itself, but the SPM service resolves relative
							// paths against the app project dir. When the app-relative
							// path doesn't exist (e.g. non-hoisted node_modules layouts),
							// fall back to resolving against the plugin's own directory.
							if (
								"path" in pkg &&
								pkg.path &&
								!path.isAbsolute(pkg.path) &&
								!this.$fs.exists(path.resolve(projectData.projectDir, pkg.path))
							) {
								const pluginRelativePath = path.resolve(
									plugin.fullPath,
									pkg.path,
								);
								if (this.$fs.exists(pluginRelativePath)) {
									this.$logger.trace(
										`SPM: resolved plugin-relative package path for ${pkg.name}: ${pluginRelativePath}`,
									);
									pkg.path = pluginRelativePath;
								}
							}
						}
						pluginSpmPackages.push(...packages);
					}
				}
			}
		}

		// `pod install` may have just created the .xcworkspace, and Swift
		// packages resolve into the location this sets.
		this.ensureWorkspaceDerivedDataLocation(projectData, platformData);

		await this.$spmService.applySPMPackages(
			platformData,
			projectData,
			pluginSpmPackages,
		);
	}

	/**
	 * Puts DerivedData inside the platforms folder for both xcodebuild and
	 * Xcode, so CLI and Xcode builds share one cache. Xcode ignores this
	 * setting in xcshareddata, so it has to be the per-user file.
	 */
	private ensureWorkspaceDerivedDataLocation(
		projectData: IProjectData,
		platformData: IPlatformData,
	): void {
		if (this.$options.hostProjectPath) {
			return;
		}

		const { projectRoot } = platformData;
		const xcodeprojPath = path.join(
			projectRoot,
			`${projectData.projectName}.xcodeproj`,
		);
		const podsWorkspacePath = path.join(
			projectRoot,
			`${projectData.projectName}.xcworkspace`,
		);
		const workspacePaths = [
			...(this.$fs.exists(xcodeprojPath)
				? [path.join(xcodeprojPath, "project.xcworkspace")]
				: []),
			...(this.$fs.exists(podsWorkspacePath) ? [podsWorkspacePath] : []),
		];
		const settings: Record<string, string> = {
			DerivedDataLocationStyle: "WorkspaceRelativePath",
			DerivedDataCustomLocation: DERIVED_DATA_RELATIVE_PATH,
		};

		for (const workspacePath of workspacePaths) {
			const contentsPath = path.join(workspacePath, "contents.xcworkspacedata");
			if (!this.$fs.exists(contentsPath)) {
				this.$fs.writeFile(
					contentsPath,
					`<?xml version="1.0" encoding="UTF-8"?>${EOL}<Workspace version = "1.0">${EOL}   <FileRef location = "self:">${EOL}   </FileRef>${EOL}</Workspace>${EOL}`,
				);
			}

			const settingsPath = path.join(
				workspacePath,
				"xcuserdata",
				`${userInfo().username}.xcuserdatad`,
				"WorkspaceSettings.xcsettings",
			);
			let existing: Record<string, any> = {};
			if (this.$fs.exists(settingsPath)) {
				try {
					existing = <any>plist.parse(this.$fs.readText(settingsPath));
				} catch (err) {
					this.$logger.trace(`Unable to parse ${settingsPath}: `, err);
				}
			}
			if (_.isMatch(existing, settings)) {
				continue;
			}

			this.$fs.writeFile(
				settingsPath,
				plist.build(<any>{ ...existing, ...settings }),
			);
		}
	}

	public beforePrepareAllPlugins(
		projectData: IProjectData,
		dependencies?: IDependencyData[],
	): Promise<IDependencyData[]> {
		return Promise.resolve(dependencies);
	}

	public async checkForChanges(
		changesInfo: IProjectChangesInfo,
		prepareData: IOSPrepareData,
		projectData: IProjectData,
	): Promise<void> {
		const { provision, teamId } = prepareData;
		const hasProvision = provision !== undefined;
		const hasTeamId = teamId !== undefined;
		if (hasProvision || hasTeamId) {
			// Check if the native project's signing is set to the provided provision...
			const pbxprojPath = this.getPbxProjPath(projectData);

			if (this.$fs.exists(pbxprojPath)) {
				const xcode = this.$pbxprojDomXcode.Xcode.open(pbxprojPath);
				const signing = xcode.getSigning(projectData.projectName);

				if (hasProvision) {
					if (signing && signing.style === "Manual") {
						for (const name in signing.configurations) {
							const config = signing.configurations[name];
							if (config.uuid !== provision && config.name !== provision) {
								changesInfo.signingChanged = true;
								break;
							}
						}
					} else {
						// Specifying provisioning profile requires "Manual" signing style.
						// If the current signing style was not "Manual" it was probably "Automatic" or,
						// it was not uniform for the debug and release build configurations.
						changesInfo.signingChanged = true;
					}
				}
				if (hasTeamId) {
					if (signing && signing.style === "Automatic") {
						if (signing.team !== teamId) {
							const teamIdsForName =
								await this.$iOSProvisionService.getTeamIdsWithName(teamId);
							if (!teamIdsForName.some((id) => id === signing.team)) {
								changesInfo.signingChanged = true;
							}
						}
					} else {
						// Specifying team id or name requires "Automatic" signing style.
						// If the current signing style was not "Automatic" it was probably "Manual".
						changesInfo.signingChanged = true;
					}
				}
			} else {
				changesInfo.signingChanged = true;
			}
		}
	}

	public getDeploymentTarget(projectData: IProjectData): string {
		const target = this.$xcconfigService.readPropertyValue(
			this.getBuildXCConfigFilePath(projectData),
			"IPHONEOS_DEPLOYMENT_TARGET",
		);
		return target;
	}

	private setProductBundleIdentifier(projectData: IProjectData): void {
		const project = this.createPbxProj(projectData);
		this.$iOSNativeTargetService.setXcodeTargetBuildConfigurationProperties(
			[
				{
					name: "PRODUCT_BUNDLE_IDENTIFIER",
					value: `"${projectData.projectIdentifiers.ios}"`,
				},
			],
			projectData.projectName,
			project,
		);
		this.savePbxProj(project, projectData);
	}

	private getAllLibsForPluginWithFileExtension(
		pluginData: IPluginData,
		fileExtension: string | string[],
	): string[] {
		const fileExtensions = _.isArray(fileExtension)
			? fileExtension
			: [fileExtension];
		const filterCallback = (
			fileName: string,
			pluginPlatformsFolderPath: string,
		) => fileExtensions.indexOf(path.extname(fileName)) !== -1;
		return this.getAllNativeLibrariesForPlugin(
			pluginData,
			IOSProjectService.IOS_PLATFORM_NAME,
			filterCallback,
		);
	}

	private validateFramework(libraryPath: string): void {
		const infoPlistPath = path.join(
			libraryPath,
			constants.INFO_PLIST_FILE_NAME,
		);
		if (!this.$fs.exists(infoPlistPath)) {
			this.$errors.fail(
				"The bundle at %s does not contain an Info.plist file.",
				libraryPath,
			);
		}

		const plistJson = this.$plistParser.parseFileSync(infoPlistPath);
		const packageType = plistJson["CFBundlePackageType"];

		if (packageType !== "FMWK" && packageType !== "XFWK") {
			this.$errors.fail(
				"The bundle at %s does not appear to be a dynamic framework.",
				libraryPath,
			);
		}
	}

	private replaceFileContent(file: string, projectData: IProjectData): void {
		const fileContent = this.$fs.readText(file);
		const replacedContent = helpers.stringReplaceAll(
			fileContent,
			IOSProjectService.IOS_PROJECT_NAME_PLACEHOLDER,
			projectData.projectName,
		);
		this.$fs.writeFile(file, replacedContent);
	}

	private replaceFileName(
		fileNamePart: string,
		fileRootLocation: string,
		projectData: IProjectData,
	): void {
		const oldFileName =
			IOSProjectService.IOS_PROJECT_NAME_PLACEHOLDER + fileNamePart;
		const newFileName = projectData.projectName + fileNamePart;

		this.$fs.rename(
			path.join(fileRootLocation, oldFileName),
			path.join(fileRootLocation, newFileName),
		);
	}

	private async prepareAppNativeSources(
		resourcesNativeCodePath: string,
		nativeSource: { name: string; path: string }[],
		projectData: IProjectData,
	): Promise<void> {
		// Before anything is added: it can remove a search path others use too.
		this.removeOldNativeSources(nativeSource, projectData);

		await this.prepareNativeSourceCode(
			constants.TNS_NATIVE_SOURCE_GROUP_NAME,
			resourcesNativeCodePath,
			projectData,
		);
		for (const source of nativeSource) {
			await this.prepareNativeSourceCode(source.name, source.path, projectData);
		}
	}

	/**
	 * Takes out of the Xcode project the `NativeSource` entries that an earlier
	 * prepare added and the config no longer has.
	 */
	private removeOldNativeSources(
		nativeSource: { name: string; path: string }[],
		projectData: IProjectData,
	): void {
		const current = nativeSource.map((source) =>
			_.pick(source, "name", "path"),
		);
		const addedSourcesPath = path.join(
			this.getPlatformData(projectData).projectRoot,
			ADDED_NATIVE_SOURCES_FILE_NAME,
		);
		const added: typeof current = this.$fs.exists(addedSourcesPath)
			? this.$fs.readJson(addedSourcesPath)
			: [];

		const old = _.differenceWith(added, current, _.isEqual);
		if (old.length) {
			const project = this.createPbxProj(projectData);
			old.forEach((source) =>
				removePbxGroupWithFiles(project, source.name, source.path),
			);
			this.savePbxProj(project, projectData);
		}
		if (!_.isEqual(added, current)) {
			this.$fs.writeJson(addedSourcesPath, current);
		}
	}

	private async prepareNativeSourceCode(
		groupName: string,
		sourceFolderPath: string,
		projectData: IProjectData,
	): Promise<void> {
		const project = this.createPbxProj(projectData);
		const group = await this.getRootGroup(
			groupName,
			sourceFolderPath,
			projectData.projectDir,
		);
		// pin the sources to the main app target: without an explicit target the
		// underlying xcode lib picks whichever "Sources" build phase it finds
		// first, which can be an extension target (e.g. a widget) once one
		// exists — compiling plugin native code into extensions breaks their
		// builds (and bloats them) since they lack the app's search paths.
		project.addPbxGroup(group.files, group.name, group.path, null, {
			isMain: true,
			filesRelativeToProject: true,
			target: project.getFirstTarget()?.uuid,
		});
		let headerFiles: string[];
		let headerSearchPaths: string[];
		if (fastGlob.isDynamicPattern(sourceFolderPath)) {
			// A glob is no use as a search path, the folders of its headers and
			// module maps are.
			headerFiles = group.files.filter((file) => path.extname(file) === ".h");
			const moduleMaps = group.files.filter(
				(file) => path.basename(file) === "module.modulemap",
			);
			headerSearchPaths = _.uniq(
				headerFiles.concat(moduleMaps).map((file) => path.dirname(file)),
			);
		} else {
			const sourceFolder = path.resolve(
				projectData.projectDir,
				sourceFolderPath,
			);
			headerFiles = this.$fs.exists(sourceFolder)
				? this.$fs.enumerateFilesInDirectorySync(
						sourceFolder,
						(file, stat) => stat.isDirectory() || path.extname(file) === ".h",
					)
				: [];
			headerSearchPaths = [sourceFolder];
		}
		headerSearchPaths.forEach((searchPath) =>
			project.addToHeaderSearchPaths(searchPath),
		);
		const hasModuleMap = headerSearchPaths.some((searchPath) =>
			this.$fs.exists(path.join(searchPath, "module.modulemap")),
		);
		if (headerFiles.length > 0 && !hasModuleMap) {
			this.$logger.warn(
				`warning: Directory ${sourceFolderPath} with native iOS source code doesn't contain a modulemap file. Metadata for it will not be generated and it will not be accessible from JavaScript. To learn more see https://docs.nativescript.org/guides/ios-source-code`,
			);
		}
		this.savePbxProj(project, projectData);
	}

	private async addExtensions(
		projectData: IProjectData,
		pluginsData: IPluginData[],
	): Promise<void> {
		const resorcesExtensionsPath = path.join(
			projectData.getAppResourcesDirectoryPath(),
			this.getPlatformData(projectData).normalizedPlatformName,
			constants.NATIVE_EXTENSION_FOLDER,
		);
		const platformData = this.getPlatformData(projectData);
		const pbxProjPath = this.getPbxProjPath(projectData);
		await this.$iOSExtensionsService.addExtensionsFromPath({
			extensionsFolderPath: resorcesExtensionsPath,
			projectData,
			platformData,
			pbxProjPath,
		});
		for (const pluginIndex in pluginsData) {
			const pluginData = pluginsData[pluginIndex];
			const pluginPlatformsFolderPath = pluginData.pluginPlatformsFolderPath(
				IOSProjectService.IOS_PLATFORM_NAME,
			);

			const extensionPath = path.join(
				pluginPlatformsFolderPath,
				constants.NATIVE_EXTENSION_FOLDER,
			);
			await this.$iOSExtensionsService.addExtensionsFromPath({
				extensionsFolderPath: extensionPath,
				projectData,
				platformData,
				pbxProjPath,
			});
		}
	}

	private async getRootGroup(
		name: string,
		rootPath: string,
		projectRoot: string,
	) {
		const filePathsArr: string[] = [];
		const rootGroup: INativeSourceCodeGroup = {
			name: name,
			files: filePathsArr,
			// nativescript-dev-xcode looks the group up by this exact string. Keep it
			// as configured: resolving it duplicates the group in prepared projects.
			path: rootPath,
		};

		if (fastGlob.isDynamicPattern(rootPath)) {
			// Relative to the project: --path can run the CLI from anywhere.
			const filePaths = await fastGlob(rootPath, { cwd: projectRoot });
			for (const filePath of filePaths) {
				filePathsArr.push(path.resolve(projectRoot, filePath));
			}
		} else {
			const folderPath = path.resolve(projectRoot, rootPath);
			if (this.$fs.exists(folderPath)) {
				const stats = this.$fs.getFsStats(folderPath);
				if (stats.isDirectory() && !this.$fs.isEmptyDir(folderPath)) {
					this.$fs.readDirectory(folderPath).forEach((fileName) => {
						const filePath = path.join(folderPath, fileName);
						filePathsArr.push(filePath);
					});
				}
			}
		}

		return rootGroup;
	}

	private async prepareResources(
		pluginPlatformsFolderPath: string,
		pluginData: IPluginData,
		projectData: IProjectData,
	): Promise<void> {
		const project = this.createPbxProj(projectData);
		const resourcesPath = path.join(pluginPlatformsFolderPath, "Resources");
		if (this.$fs.exists(resourcesPath) && !this.$fs.isEmptyDir(resourcesPath)) {
			for (const fileName of this.$fs.readDirectory(resourcesPath)) {
				const filePath = path.join(resourcesPath, fileName);

				project.addResourceFile(filePath);
			}
		}
		this.savePbxProj(project, projectData);
	}
	private async prepareFrameworks(
		pluginPlatformsFolderPath: string,
		pluginData: IPluginData,
		projectData: IProjectData,
	): Promise<void> {
		for (const fileName of this.getAllLibsForPluginWithFileExtension(
			pluginData,
			FRAMEWORK_EXTENSIONS,
		)) {
			await this.addFramework(
				path.join(pluginPlatformsFolderPath, fileName),
				projectData,
			);
		}
	}

	private async prepareStaticLibs(
		pluginPlatformsFolderPath: string,
		pluginData: IPluginData,
		projectData: IProjectData,
	): Promise<void> {
		for (const fileName of this.getAllLibsForPluginWithFileExtension(
			pluginData,
			".a",
		)) {
			await this.addStaticLibrary(
				path.join(pluginPlatformsFolderPath, fileName),
				projectData,
			);
		}
	}

	private generateModulemap(
		headersFolderPath: string,
		libraryName: string,
		modulemapDir: string,
	): boolean {
		const modulemapPath = path.join(modulemapDir, "module.modulemap");

		// A plugin may ship a `.a` without an `include/{lib}` headers folder. In
		// that case there's nothing to expose as a module - clean up any stale
		// modulemap and bail out instead of letting readDirectory throw.
		if (!this.$fs.exists(headersFolderPath)) {
			if (this.$fs.exists(modulemapPath)) {
				this.$fs.deleteFile(modulemapPath);
			}
			return false;
		}

		const headersFilter = (fileName: string, containingFolderPath: string) =>
			path.extname(fileName) === ".h" &&
			this.$fs.getFsStats(path.join(containingFolderPath, fileName)).isFile();
		const headersFolderContents = this.$fs.readDirectory(headersFolderPath);
		const headerFiles = headersFolderContents.filter((item) =>
			headersFilter(item, headersFolderPath),
		);

		if (!headerFiles.length) {
			if (this.$fs.exists(modulemapPath)) {
				this.$fs.deleteFile(modulemapPath);
			}
			return false;
		}

		// Reference the plugin's headers (still in node_modules) relative to the
		// generated modulemap's location, so we don't copy headers or write into
		// node_modules.
		const headers = _.map(headerFiles, (value) => {
			const relativeHeaderPath = path.relative(
				modulemapDir,
				path.join(headersFolderPath, value),
			);
			return `header "${relativeHeaderPath}"`;
		});

		const modulemap = `module ${libraryName} { explicit module ${libraryName} { ${headers.join(
			" ",
		)} } }`;
		this.$fs.ensureDirectoryExists(modulemapDir);
		this.$fs.writeFile(modulemapPath, modulemap);
		return true;
	}

	private async mergeProjectXcconfigFiles(
		projectData: IProjectData,
	): Promise<void> {
		const platformData = this.getPlatformData(projectData);
		const pluginsXcconfigFilePaths = _.values(
			this.$xcconfigService.getPluginsXcconfigFilePaths(
				platformData.projectRoot,
			),
		);

		for (const pluginsXcconfigFilePath of pluginsXcconfigFilePaths) {
			this.$fs.deleteFile(pluginsXcconfigFilePath);
		}

		// mergeFiles keeps whichever value is already present, so the app's
		// xcconfig is merged before any plugin's to make it authoritative: a
		// plugin must not be able to dictate a setting the app has chosen.
		const appResourcesXcconfigPath = path.join(
			projectData.appResourcesDirectoryPath,
			this.getPlatformData(projectData).normalizedPlatformName,
			BUILD_XCCONFIG_FILE_NAME,
		);
		if (this.$fs.exists(appResourcesXcconfigPath)) {
			for (const pluginsXcconfigFilePath of pluginsXcconfigFilePaths) {
				await this.$xcconfigService.mergeFiles(
					appResourcesXcconfigPath,
					pluginsXcconfigFilePath,
				);
			}
		}

		const allPlugins: IPluginData[] = this.getAllProductionPlugins(projectData);
		for (const plugin of allPlugins) {
			const pluginPlatformsFolderPath = plugin.pluginPlatformsFolderPath(
				IOSProjectService.IOS_PLATFORM_NAME,
			);
			const pluginXcconfigFilePath = path.join(
				pluginPlatformsFolderPath,
				BUILD_XCCONFIG_FILE_NAME,
			);
			if (this.$fs.exists(pluginXcconfigFilePath)) {
				for (const pluginsXcconfigFilePath of pluginsXcconfigFilePaths) {
					await this.$xcconfigService.mergeFiles(
						pluginXcconfigFilePath,
						pluginsXcconfigFilePath,
					);
				}
			}
		}

		for (const pluginsXcconfigFilePath of pluginsXcconfigFilePaths) {
			if (!this.$fs.exists(pluginsXcconfigFilePath)) {
				// We need the pluginsXcconfig file to exist in platforms dir as it is required in the native template:
				// https://github.com/NativeScript/ios-runtime/blob/9c2b7b5f70b9bee8452b7a24aa6b646214c7d2be/build/project-template/__PROJECT_NAME__/build-debug.xcconfig#L3
				// From Xcode 10 in case the file is missing, this include fails and the build itself fails (was a warning in previous Xcode versions).
				this.$fs.writeFile(pluginsXcconfigFilePath, "");
			}
		}

		const compilationCacheSettings =
			this.getCompilationCacheSettings(projectData);
		if (compilationCacheSettings) {
			const tempDir = await this.$tempService.mkdirSync("compilation-cache");
			const tempXcconfigPath = path.join(tempDir, "compilation-cache.xcconfig");
			this.$fs.writeFile(
				tempXcconfigPath,
				_.map(
					compilationCacheSettings,
					(value, key) => `${key} = ${value}${EOL}`,
				).join(""),
			);
			// Merged last, so the app's or a plugin's xcconfig can turn it off.
			for (const pluginsXcconfigFilePath of pluginsXcconfigFilePaths) {
				await this.$xcconfigService.mergeFiles(
					tempXcconfigPath,
					pluginsXcconfigFilePath,
				);
			}
		}

		for (const pluginsXcconfigFilePath of pluginsXcconfigFilePaths) {
			// Set Entitlements Property to point to default file if not set explicitly by the user.
			const entitlementsPropertyValue = this.$xcconfigService.readPropertyValue(
				pluginsXcconfigFilePath,
				constants.CODE_SIGN_ENTITLEMENTS,
			);
			if (
				entitlementsPropertyValue === null &&
				this.$fs.exists(
					this.$iOSEntitlementsService.getPlatformsEntitlementsPath(
						projectData,
					),
				)
			) {
				const tempEntitlementsDir =
					await this.$tempService.mkdirSync("entitlements");
				const tempEntitlementsFilePath = path.join(
					tempEntitlementsDir,
					"set-entitlements.xcconfig",
				);
				const entitlementsRelativePath =
					this.$iOSEntitlementsService.getPlatformsEntitlementsRelativePath(
						projectData,
					);
				this.$fs.writeFile(
					tempEntitlementsFilePath,
					`CODE_SIGN_ENTITLEMENTS = ${entitlementsRelativePath}${EOL}`,
				);

				await this.$xcconfigService.mergeFiles(
					tempEntitlementsFilePath,
					pluginsXcconfigFilePath,
				);
			}
		}
	}

	/**
	 * Xcode's compilation cache replays compiles whose inputs are unchanged,
	 * even after the project is regenerated and file timestamps change.
	 */
	public getCompilationCacheSettings(
		projectData: IProjectData,
	): Record<string, string> | null {
		if (this.$options.hostProjectPath) {
			return null;
		}

		const platformData = this.getPlatformData(projectData);
		return {
			COMPILATION_CACHE_ENABLE_CACHING:
				this.$xcconfigService.readPropertyValue(
					this.getBuildXCConfigFilePath(projectData),
					"COMPILATION_CACHE_ENABLE_CACHING",
				) || "YES",
			COMPILATION_CACHE_CAS_PATH: getCompilationCachePath(
				projectData.platformsDir,
				platformData.platformNameLowerCase,
			),
		};
	}

	private getBuildXCConfigFilePath(projectData: IProjectData): string {
		const buildXCConfig = path.join(
			projectData.appResourcesDirectoryPath,
			this.getPlatformData(projectData).normalizedPlatformName,
			BUILD_XCCONFIG_FILE_NAME,
		);
		return buildXCConfig;
	}

	private validateApplicationIdentifier(projectData: IProjectData): void {
		const infoPlistPath = path.join(
			projectData.appResourcesDirectoryPath,
			this.getPlatformData(projectData).normalizedPlatformName,
			this.getPlatformData(projectData).configurationFileName,
		);
		const mergedPlistPath =
			this.getPlatformData(projectData).configurationFilePath;

		if (!this.$fs.exists(infoPlistPath) || !this.$fs.exists(mergedPlistPath)) {
			return;
		}

		const infoPlist = plist.parse(
			this.$fs.readText(infoPlistPath),
		) as plist.PlistObject;
		const mergedPlist = plist.parse(
			this.$fs.readText(mergedPlistPath),
		) as plist.PlistObject;

		if (
			infoPlist.CFBundleIdentifier &&
			infoPlist.CFBundleIdentifier !== mergedPlist.CFBundleIdentifier
		) {
			this.$logger.warn(
				`[WARNING]: The CFBundleIdentifier key inside the 'Info.plist' will be overriden by the 'id' set inside the "${CONFIG_FILE_NAME_DISPLAY}".`,
			);
		}
	}

	private async applyPluginsCocoaPods(
		pluginsData: IPluginData[],
		projectData: IProjectData,
		platformData: IPlatformData,
	) {
		for (const pluginIndex in pluginsData) {
			const pluginData = pluginsData[pluginIndex];
			if (
				this.$fs.exists(
					pluginData.pluginPlatformsFolderPath(
						platformData.normalizedPlatformName,
					),
				)
			) {
				await this.$cocoapodsService.applyPodfileToProject(
					pluginData.name,
					this.$cocoapodsService.getPluginPodfilePath(pluginData),
					projectData,
					platformData,
				);
			}
		}
	}
}

injector.register("iOSProjectService", IOSProjectService);
