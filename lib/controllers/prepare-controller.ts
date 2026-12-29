import { watch, WatchOptions, FSWatcher } from "chokidar";
import { EventEmitter } from "events";
import * as _ from "lodash";
import * as path from "path";
import * as semver from "semver";
import {
	IAnalyticsService,
	IDictionary,
	IErrors,
	IFileSystem,
	IHooksService,
} from "../common/declarations";
import { cache, performanceLog } from "../common/decorators";
import { hook } from "../common/helpers";
import { injector } from "../common/yok";
import { IOS_LOG_FORMAT } from "../common/mobile/ios/ios-log-entry";
import {
	getMissingPlugins,
	getMissingPluginsMessage,
	getPluginHookWarnings,
	selectPluginHooks,
} from "../helpers/plugin-hooks";
import { getRuntimePackageJson } from "../helpers/runtime-package-json";
import {
	AnalyticsEventLabelDelimiter,
	BUNDLER_COMPILATION_COMPLETE,
	CONFIG_FILE_NAME_DISPLAY,
	CONFIG_FILE_NAME_JS,
	CONFIG_FILE_NAME_TS,
	PACKAGE_JSON_FILE_NAME,
	PLATFORMS_DIR_NAME,
	PlatformTypes,
	PREPARE_READY_EVENT_NAME,
	SCOPED_ANDROID_RUNTIME_NAME,
	SCOPED_IOS_RUNTIME_NAME,
	SupportedPlatform,
	TrackActionNames,
} from "../constants";
import { IOptions, IWatchIgnoreListService } from "../declarations";
import {
	INodeModulesDependenciesBuilder,
	IPlatformController,
	IPlatformData,
	IPlatformsDataService,
} from "../definitions/platform";
import { IPluginsService } from "../definitions/plugins";
import {
	INsConfig,
	IProjectConfigService,
	IProjectData,
	IProjectDataService,
	IProjectService,
} from "../definitions/project";
import { resolvePackageJSONPath } from "@rigor789/resolve-package-path";

interface IPlatformWatcherData {
	hasWebpackCompilerProcess: boolean;
	/** Kept per platform: one process watches several of them at a time. */
	bundlerCompilerHandler: (data: any) => void;
	nativeFilesWatcher: FSWatcher;
	prepareArguments: {
		prepareData: IPrepareData;
		projectData: IProjectData;
		platformData: IPlatformData;
	};
}

export class PrepareController
	extends EventEmitter
	implements IPrepareController
{
	private watchersData: IDictionary<IDictionary<IPlatformWatcherData>> = {};
	private isInitialPrepareReady = false;
	private persistedData: IFilesChangeEventData[] = [];
	private pausedFileWatch: boolean = false;
	private shownPluginHookWarnings = new Set<string>();

	constructor(
		private $platformController: IPlatformController,
		public $hooksService: IHooksService,
		private $fs: IFileSystem,
		private $errors: IErrors,
		private $logger: ILogger,
		private $options: IOptions,
		private $mobileHelper: Mobile.IMobileHelper,
		private $nodeModulesDependenciesBuilder: INodeModulesDependenciesBuilder,
		private $platformsDataService: IPlatformsDataService,
		private $pluginsService: IPluginsService,
		private $prepareNativePlatformService: IPrepareNativePlatformService,
		private $projectChangesService: IProjectChangesService,
		private $projectDataService: IProjectDataService,
		private $bundlerCompilerService: IBundlerCompilerService,
		private $watchIgnoreListService: IWatchIgnoreListService,
		private $analyticsService: IAnalyticsService,
		private $markingModeService: IMarkingModeService,
		private $projectConfigService: IProjectConfigService,
		private $projectService: IProjectService,
	) {
		super();
	}

	public async prepare(prepareData: IPrepareData): Promise<IPrepareResultData> {
		const projectData = this.$projectDataService.getProjectData(
			prepareData.projectDir,
		);
		await this.$pluginsService.ensureAllDependenciesAreInstalled(projectData);
		this.checkPluginHooks(projectData);

		if (this.$mobileHelper.isAndroidPlatform(prepareData.platform)) {
			await this.$markingModeService.handleMarkingModeFullDeprecation({
				projectDir: projectData.projectDir,
			});
		}

		return this.prepareCore(prepareData, projectData);
	}

	private checkPluginHooks(projectData: IProjectData): void {
		if (!this.$options.hooks) {
			return;
		}

		const { projectDir, nsConfig } = projectData;
		const missing = getMissingPlugins(
			selectPluginHooks(this.$fs, projectDir, nsConfig?.hooks),
		);
		if (missing.length) {
			this.$errors.fail(getMissingPluginsMessage(missing));
		}

		const warnings = getPluginHookWarnings(
			this.$fs,
			projectDir,
			this.$nodeModulesDependenciesBuilder.getProductionDependencies(
				projectDir,
				projectData.ignoredDependencies,
				nsConfig?.nativeDependencies,
			),
			nsConfig,
		);
		for (const warning of warnings) {
			if (!this.shownPluginHookWarnings.has(warning)) {
				this.shownPluginHookWarnings.add(warning);
				this.$logger.warn(warning);
			}
		}
	}

	public async stopWatchers(
		projectDir: string,
		platform: string,
	): Promise<void> {
		const platformLowerCase = platform.toLowerCase();

		if (
			this.watchersData &&
			this.watchersData[projectDir] &&
			this.watchersData[projectDir][platformLowerCase] &&
			this.watchersData[projectDir][platformLowerCase].nativeFilesWatcher
		) {
			await this.watchersData[projectDir][
				platformLowerCase
			].nativeFilesWatcher.close();
			this.watchersData[projectDir][platformLowerCase].nativeFilesWatcher =
				null;
		}

		if (
			this.watchersData &&
			this.watchersData[projectDir] &&
			this.watchersData[projectDir][platformLowerCase] &&
			this.watchersData[projectDir][platformLowerCase].hasWebpackCompilerProcess
		) {
			await this.$bundlerCompilerService.stopBundlerCompiler(platformLowerCase);
			this.watchersData[projectDir][
				platformLowerCase
			].hasWebpackCompilerProcess = false;
		}

		const watcherData = this.watchersData?.[projectDir]?.[platformLowerCase];
		if (watcherData?.bundlerCompilerHandler) {
			this.$bundlerCompilerService.removeListener(
				BUNDLER_COMPILATION_COMPLETE,
				watcherData.bundlerCompilerHandler,
			);
			watcherData.bundlerCompilerHandler = null;
		}
	}

	@performanceLog()
	@hook("prepare")
	private async prepareCore(
		prepareData: IPrepareData,
		projectData: IProjectData,
	): Promise<IPrepareResultData> {
		await this.$projectService.ensureAppResourcesExist(projectData.projectDir);
		await this.$platformController.addPlatformIfNeeded(
			prepareData,
			projectData,
		);

		this.ensureRuntimeMeetsBundlerMinimum(prepareData.platform, projectData);
		await this.trackRuntimeVersion(prepareData.platform, projectData);

		this.$logger.info("Preparing project...");

		// we need to mark the ~/package.json (used by core modules)
		// as external for us to be able to write the config to it
		// in writeRuntimePackageJson() below, because otherwise
		// webpack will inline it into the bundle/vendor chunks
		prepareData.env = prepareData.env || {};
		prepareData.env.externals = prepareData.env.externals || [];
		prepareData.env.externals.push("~/package.json");
		prepareData.env.externals.push("package.json");

		if (this.$mobileHelper.isAndroidPlatform(prepareData.platform)) {
			await this.$projectConfigService.writeLegacyNSConfigIfNeeded(
				projectData.projectDir,
				this.$projectDataService.getRuntimePackage(
					projectData.projectDir,
					prepareData.platform as SupportedPlatform,
				),
			);
		}

		let result = null;

		const platformData = this.$platformsDataService.getPlatformData(
			prepareData.platform,
			projectData,
		);

		if (prepareData.watch) {
			result = await this.startWatchersWithPrepare(
				platformData,
				projectData,
				prepareData,
			);
		} else {
			await this.$bundlerCompilerService.compileWithoutWatch(
				platformData,
				projectData,
				prepareData,
			);
			const hasNativeChanges =
				await this.$prepareNativePlatformService.prepareNativePlatform(
					platformData,
					projectData,
					prepareData,
				);
			result = {
				hasNativeChanges,
				platform: prepareData.platform.toLowerCase(),
			};
		}

		await this.writeRuntimePackageJson(projectData, platformData, prepareData);

		await this.$projectChangesService.savePrepareInfo(
			platformData,
			projectData,
			prepareData,
		);

		this.$logger.info(
			`Project successfully prepared (${prepareData.platform.toLowerCase()})`,
		);

		return result;
	}

	@hook("watch")
	private async startWatchersWithPrepare(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): Promise<IPrepareResultData> {
		if (!this.watchersData[projectData.projectDir]) {
			this.watchersData[projectData.projectDir] = {};
		}

		if (
			!this.watchersData[projectData.projectDir][
				platformData.platformNameLowerCase
			]
		) {
			this.watchersData[projectData.projectDir][
				platformData.platformNameLowerCase
			] = {
				nativeFilesWatcher: null,
				hasWebpackCompilerProcess: false,
				bundlerCompilerHandler: null,
				prepareArguments: {
					platformData,
					projectData,
					prepareData,
				},
			};
		}

		await this.startJSWatcherWithPrepare(
			platformData,
			projectData,
			prepareData,
		); // -> start watcher + initial compilation
		const hasNativeChanges = await this.startNativeWatcherWithPrepare(
			platformData,
			projectData,
			prepareData,
		); // -> start watcher + initial prepare
		const result = {
			platform: platformData.platformNameLowerCase,
			hasNativeChanges,
		};

		const hasPersistedDataWithNativeChanges = this.persistedData.find(
			(data) => data.platform === result.platform && data.hasNativeChanges,
		);
		if (hasPersistedDataWithNativeChanges) {
			result.hasNativeChanges = true;
		}

		// TODO: Do not persist this in `this` context. Also it should be per platform.
		this.isInitialPrepareReady = true;

		if (this.persistedData && this.persistedData.length) {
			this.emitPrepareEvent({
				files: [],
				staleFiles: [],
				hasOnlyHotUpdateFiles: false,
				hasNativeChanges: result.hasNativeChanges,
				hmrData: null,
				platform: platformData.platformNameLowerCase,
			});
		}

		return result;
	}

	private async startJSWatcherWithPrepare(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): Promise<void> {
		if (
			!this.watchersData[projectData.projectDir][
				platformData.platformNameLowerCase
			].hasWebpackCompilerProcess
		) {
			const handler = (data: any) => {
				if (
					data.platform.toLowerCase() === platformData.platformNameLowerCase
				) {
					if (this.isFileWatcherPaused()) return;
					this.emitPrepareEvent({ ...data, hasNativeChanges: false });
				}
			};

			const watcherData =
				this.watchersData[projectData.projectDir][
					platformData.platformNameLowerCase
				];
			watcherData.bundlerCompilerHandler = handler.bind(this);
			this.$bundlerCompilerService.on(
				BUNDLER_COMPILATION_COMPLETE,
				watcherData.bundlerCompilerHandler,
			);

			watcherData.hasWebpackCompilerProcess = true;
			await this.$bundlerCompilerService.compileWithWatch(
				platformData,
				projectData,
				prepareData,
			);
		}
	}

	private async startNativeWatcherWithPrepare(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): Promise<boolean> {
		let newNativeWatchStarted = false;
		let hasNativeChanges = false;

		if (prepareData.watchNative) {
			newNativeWatchStarted = await this.startNativeWatcher(
				platformData,
				projectData,
				prepareData,
			);
		}

		if (newNativeWatchStarted) {
			hasNativeChanges =
				await this.$prepareNativePlatformService.prepareNativePlatform(
					platformData,
					projectData,
					prepareData,
				);
		}

		return hasNativeChanges;
	}

	private async startNativeWatcher(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): Promise<boolean> {
		if (
			this.watchersData[projectData.projectDir][
				platformData.platformNameLowerCase
			].nativeFilesWatcher
		) {
			return false;
		}

		const patterns = await this.getWatcherPatterns(platformData, projectData);

		const watcherOptions: WatchOptions = {
			ignoreInitial: true,
			cwd: projectData.projectDir,
			awaitWriteFinish: {
				pollInterval: 100,
				stabilityThreshold: 500,
			},
			ignored: ["**/.*", ".*"], // hidden files
		};
		const watcher = watch(patterns, watcherOptions).on(
			"all",
			async (event: string, filePath: string) => {
				if (this.isFileWatcherPaused()) return;
				filePath = path.join(projectData.projectDir, filePath);
				if (this.$watchIgnoreListService.isFileInIgnoreList(filePath)) {
					this.$watchIgnoreListService.removeFileFromIgnoreList(filePath);
				} else {
					this.$logger.info(`Chokidar raised event ${event} for ${filePath}.`);
					await this.writeRuntimePackageJson(
						projectData,
						platformData,
						prepareData,
					);
					this.emitPrepareEvent({
						files: [],
						staleFiles: [],
						hasOnlyHotUpdateFiles: false,
						hmrData: null,
						hasNativeChanges: true,
						platform: platformData.platformNameLowerCase,
					});
				}
			},
		);

		this.watchersData[projectData.projectDir][
			platformData.platformNameLowerCase
		].nativeFilesWatcher = watcher;

		return true;
	}

	@hook("watchPatterns")
	public async getWatcherPatterns(
		platformData: IPlatformData,
		projectData: IProjectData,
	): Promise<string[]> {
		const dependencies = this.$nodeModulesDependenciesBuilder
			.getProductionDependencies(
				projectData.projectDir,
				projectData.ignoredDependencies,
				projectData.nsConfig?.nativeDependencies,
			)
			.filter((dep) => dep.nativescript);
		const pluginsNativeDirectories = dependencies.map((dep) =>
			path.join(
				dep.directory,
				PLATFORMS_DIR_NAME,
				this.$mobileHelper.getPluginPlatformsFolderName(
					platformData.platformNameLowerCase,
				),
			),
		);
		const pluginsPackageJsonFiles = dependencies.map((dep) =>
			path.join(dep.directory, PACKAGE_JSON_FILE_NAME),
		);

		const patterns = [
			path.join(projectData.projectDir, PACKAGE_JSON_FILE_NAME),
			path.join(projectData.projectDir, CONFIG_FILE_NAME_JS),
			path.join(projectData.projectDir, CONFIG_FILE_NAME_TS),
			path.join(projectData.getAppDirectoryPath(), PACKAGE_JSON_FILE_NAME),
			path.join(
				projectData.getAppResourcesRelativeDirectoryPath(),
				platformData.normalizedPlatformName,
			),
		]
			.concat(pluginsNativeDirectories)
			.concat(pluginsPackageJsonFiles);

		return patterns;
	}

	/**
	 * TODO: move this logic to the webpack side of things - WIP and deprecate here with a webpack version check...
	 */
	public async writeRuntimePackageJson(
		projectData: IProjectData,
		platformData: IPlatformData,
		prepareData: IPrepareData = null,
	) {
		const configInfo = this.$projectConfigService.detectProjectConfigs(
			projectData.projectDir,
		);
		if (configInfo.usingNSConfig) {
			return;
		}

		this.$logger.info(
			"Updating runtime package.json with configuration values...",
		);

		const platform = platformData.platformNameLowerCase;
		const config =
			this.$projectConfigService.readConfig(projectData.projectDir, {
				env: { platform, release: !!prepareData?.release },
			}) ?? ({} as INsConfig);
		const runtimeConfig = getRuntimePackageJson(config, platform);
		this.warnLegacyRuntimeOptions(runtimeConfig.legacyOptions);
		let installedRuntimePackageJSON;
		let runtimePackageName: string;
		if (platform === PlatformTypes.ios) {
			runtimePackageName =
				projectData.nsConfig?.ios?.runtimePackageName ||
				SCOPED_IOS_RUNTIME_NAME;
		} else if (platform === PlatformTypes.android) {
			runtimePackageName =
				projectData.nsConfig?.android?.runtimePackageName ||
				SCOPED_ANDROID_RUNTIME_NAME;
		}
		// try reading from installed runtime first before reading from the npm registry...
		const installedRuntimePackageJSONPath = resolvePackageJSONPath(
			runtimePackageName,
			{
				paths: [projectData.projectDir],
			},
		);

		if (installedRuntimePackageJSONPath) {
			installedRuntimePackageJSON = this.$fs.readJson(
				installedRuntimePackageJSONPath,
			);
		}
		const packageData: any = {
			..._.pick(projectData.packageJsonData, ["name"]),
			...runtimeConfig.data,
			main: "bundle",
		};
		if (platform === PlatformTypes.ios && installedRuntimePackageJSON) {
			packageData.ios = packageData.ios || {};
			packageData.ios.runtime = {
				version: installedRuntimePackageJSON.version,
			};
		}
		if (
			this.$mobileHelper.isApplePlatform(platform) &&
			prepareData &&
			!prepareData.release
		) {
			packageData.logFormat = IOS_LOG_FORMAT;
			packageData.forwardStdio = true;
		}
		if (platform === PlatformTypes.android && installedRuntimePackageJSON) {
			packageData.android = packageData.android || {};
			packageData.android.runtime = {
				version: installedRuntimePackageJSON.version,
				version_info: installedRuntimePackageJSON.version_info,
				gradle: installedRuntimePackageJSON.gradle,
			};
		}
		let packagePath: string;
		if (
			this.$mobileHelper.isApplePlatform(platformData.platformNameLowerCase)
		) {
			packagePath = path.join(
				platformData.projectRoot,
				projectData.projectName,
				"app",
				"package.json",
			);
		} else {
			packagePath = path.join(
				platformData.projectRoot,
				this.$options.hostProjectModuleName,
				"src",
				this.$options.hostProjectPath ? "nativescript" : "main",
				"assets",
				"app",
				"package.json",
			);
		}

		try {
			// this will read the package.json that is already emitted by
			// the GenerateNativeScriptEntryPointsPlugin webpack plugin
			const emittedPackageData = this.$fs.readJson(packagePath);

			// since ns7 we only care about the main key from the emitted
			// package.json, the rest is coming from the new config.
			if (emittedPackageData?.main) {
				packageData.main = emittedPackageData.main;
			}
		} catch (error) {
			this.$logger.trace(
				"Failed to read emitted package.json. Error is: ",
				error,
			);
		}

		// The native watcher rewrites this file without a new bundler emit, so
		// main can already carry the suffix.
		const bundleSuffix = `.${prepareData?.uniqueBundle}`;
		if (
			prepareData?.uniqueBundle &&
			!packageData.main?.endsWith(bundleSuffix)
		) {
			packageData.main = `${packageData.main}${bundleSuffix}`;
		}

		this.$fs.writeJson(packagePath, packageData);
	}

	private warnedLegacyRuntimeOptions = new Set<string>();

	/** Once per option and process: the native watcher rewrites the file. */
	private warnLegacyRuntimeOptions(options: string[]) {
		const unwarned = options.filter(
			(option) => !this.warnedLegacyRuntimeOptions.has(option),
		);
		if (!unwarned.length) {
			return;
		}
		unwarned.forEach((option) => this.warnedLegacyRuntimeOptions.add(option));
		const moves = unwarned
			.map((option) => {
				const key = option.replace(/^(ios|android)\./, "");
				return `  ${option} -> runtimeOptions.${key}`;
			})
			.join("\n");
		this.$logger.warn(
			`Runtime options belong under runtimeOptions in ${CONFIG_FILE_NAME_DISPLAY}. Move:\n${moves}`,
		);
	}

	private emitPrepareEvent(filesChangeEventData: IFilesChangeEventData) {
		if (this.isInitialPrepareReady) {
			this.emit(PREPARE_READY_EVENT_NAME, filesChangeEventData);
		} else {
			this.persistedData.push(filesChangeEventData);
		}
	}

	@cache()
	private async trackRuntimeVersion(
		platform: string,
		projectData: IProjectData,
	): Promise<void> {
		const { version } = this.$projectDataService.getRuntimePackage(
			projectData.projectDir,
			platform as SupportedPlatform,
		);

		if (!version) {
			this.$logger.trace(
				`Unable to get runtime version for project directory: ${projectData.projectDir} and platform ${platform}.`,
			);
			return;
		}

		await this.$analyticsService.trackEventActionInGoogleAnalytics({
			action: TrackActionNames.UsingRuntimeVersion,
			additionalData: `${platform.toLowerCase()}${AnalyticsEventLabelDelimiter}${version}`,
		});
	}

	/**
	 * Fails when the installed runtime is older than the minimum the installed
	 * bundler declares for `platform`. Versions compare on major.minor.patch
	 * only, so prerelease and local builds of the minimum's release satisfy it.
	 */
	private ensureRuntimeMeetsBundlerMinimum(
		platform: string,
		projectData: IProjectData,
	): void {
		const requirement = this.$bundlerCompilerService.getViteMinRuntimeVersion(
			platform,
			projectData,
		);
		if (!requirement) {
			return;
		}

		const runtime = this.$projectDataService.getRuntimePackage(
			projectData.projectDir,
			platform as SupportedPlatform,
		);
		const installed = semver.coerce(runtime?.version);
		const minimum = semver.coerce(requirement.minVersion);
		if (!installed || !minimum) {
			this.$logger.trace(
				`Skipping the ${requirement.bundlerPackageName} runtime check for ${platform}: cannot compare runtime version "${runtime?.version}" with minimum "${requirement.minVersion}".`,
			);
			return;
		}
		if (semver.gte(installed, minimum)) {
			return;
		}

		const bundler = requirement.bundlerVersion
			? `${requirement.bundlerPackageName} ${requirement.bundlerVersion}`
			: requirement.bundlerPackageName;
		this.$errors.fail(
			`${bundler} requires ${runtime.name} ${minimum.version} or newer for ${platform.toLowerCase()}, ` +
				`but the project has ${runtime.name} ${runtime.version} installed. ` +
				`Update the runtime with "npm install --save-dev ${runtime.name}@^${minimum.version}" and run the command again.`,
		);
	}

	private isFileWatcherPaused() {
		return this.pausedFileWatch;
	}

	public async toggleFileWatcher() {
		this.pausedFileWatch = !this.pausedFileWatch;

		const watchers = Object.values(this.watchersData);
		if (this.pausedFileWatch) {
			for (const watcher of watchers) {
				for (const platform in watcher) {
					await this.$bundlerCompilerService.stopBundlerCompiler(platform);
					watcher[platform].hasWebpackCompilerProcess = false;
				}
			}
		} else {
			for (const watcher of watchers) {
				for (const platform in watcher) {
					const args = watcher[platform].prepareArguments;
					watcher[platform].hasWebpackCompilerProcess = true;
					await this.$bundlerCompilerService.compileWithWatch(
						args.platformData,
						args.projectData,
						args.prepareData,
					);
				}
			}
		}
		return this.pausedFileWatch;
	}

	// public async toggleWatchNodeModules() {
	// 	const watchers = Object.values(this.watchersData);
	// 	let state = false;
	// 	for (const watcher of watchers) {
	// 		for (const platform in watcher) {
	// 			const args = watcher[platform].prepareArguments;
	// 			state = !args.prepareData.watchNodeModules;
	// 			args.prepareData.watchNodeModules = state;
	// 			await this.$webpackCompilerService.stopWebpackCompiler(platform);
	// 			await sleep(1000);
	// 			await this.$webpackCompilerService.compileWithWatch(
	// 				args.platformData,
	// 				args.projectData,
	// 				args.prepareData
	// 			);
	// 		}
	// 	}

	// 	return state;
	// }
}

injector.register("prepareController", PrepareController);
