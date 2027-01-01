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
	AnalyticsEventLabelDelimiter,
	BUNDLER_COMPILATION_COMPLETE,
	CONFIG_FILE_NAME_JS,
	APP_FOLDER_NAME,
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
import { hasDebugHostSlot } from "../services/xbox/debug-host";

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

		if (this.$mobileHelper.isAndroidPlatform(prepareData.platform)) {
			await this.$markingModeService.handleMarkingModeFullDeprecation({
				projectDir: projectData.projectDir,
			});
		}

		return this.prepareCore(prepareData, projectData);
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
		await this.$projectService.ensureAppResourcesExist(
			projectData.projectDir,
			this.$mobileHelper.normalizePlatformName(prepareData.platform),
		);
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
			)
			.filter((dep) => dep.nativescript);
		const pluginsNativeDirectories = dependencies.map((dep) =>
			path.join(
				dep.directory,
				PLATFORMS_DIR_NAME,
				platformData.platformNameLowerCase,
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

		// Tolerate a missing/unreadable config — prior to the destructure this
		// was a plain object spread, where `undefined` is a legal no-op.
		const {
			hooks,
			ignoredNativeDependencies,
			webpackPackageName,
			webpackConfigPath,
			appResourcesPath,
			buildPath,
			appPath,
			...nsConfig
		} =
			this.$projectConfigService.readConfig(projectData.projectDir) ??
			({} as INsConfig);

		const platform = platformData.platformNameLowerCase;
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
			...nsConfig,
			main: "bundle",
			...(installedRuntimePackageJSON ? {} : {}),
		};
		if (platform === PlatformTypes.ios) {
			if (installedRuntimePackageJSON) {
				packageData.ios = packageData.ios || {};
				packageData.ios.runtime = {
					version: installedRuntimePackageJSON.version,
				};
			}
			if (packageData.ios && packageData.ios.discardUncaughtJsExceptions) {
				packageData.discardUncaughtJsExceptions =
					packageData.ios.discardUncaughtJsExceptions;
			}
			delete packageData.android;
		}
		if (
			this.$mobileHelper.isApplePlatform(platform) &&
			prepareData &&
			!prepareData.release
		) {
			packageData.logFormat = IOS_LOG_FORMAT;
			packageData.forwardStdio = true;
		}
		// An Xbox host without the debug flag (runtimes up to 0.1.0-alpha.4) can't tell a debug
		// app from a release one and blocks remote modules unless the app opts in. An HMR session
		// loads its code from the dev server, so it opts in; a release prepare never does.
		if (
			platform === PlatformTypes.xbox &&
			prepareData?.hmr &&
			!prepareData.release &&
			packageData.security?.allowRemoteModules === undefined &&
			!hasDebugHostSlot(
				path.join(platformData.projectRoot, "host", "NativeScriptXbox.exe"),
			)
		) {
			packageData.security = {
				...packageData.security,
				allowRemoteModules: true,
			};
		}
		if (platform === PlatformTypes.android) {
			if (installedRuntimePackageJSON) {
				packageData.android = packageData.android || {};
				packageData.android.runtime = {
					version: installedRuntimePackageJSON.version,
					version_info: installedRuntimePackageJSON.version_info,
					gradle: installedRuntimePackageJSON.gradle,
				};
			}
			if (
				packageData.android &&
				packageData.android.discardUncaughtJsExceptions
			) {
				packageData.discardUncaughtJsExceptions =
					packageData.android.discardUncaughtJsExceptions;
			}
			delete packageData.ios;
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
		} else if (
			this.$mobileHelper.isWindowsPlatform(
				platformData.platformNameLowerCase,
			) ||
			this.$mobileHelper.isLinuxPlatform(platformData.platformNameLowerCase) ||
			this.$mobileHelper.isXboxPlatform(platformData.platformNameLowerCase) ||
			this.$mobileHelper.isHarmonyOSPlatform(platformData.platformNameLowerCase) ||
			this.$mobileHelper.isTizenPlatform(platformData.platformNameLowerCase)
		) {
			packagePath = path.join(
				platformData.appDestinationDirectoryPath,
				APP_FOLDER_NAME,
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
