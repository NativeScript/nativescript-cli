import * as path from "path";
import * as child_process from "child_process";
import * as net from "net";
import * as semver from "semver";
import * as _ from "lodash";
import { EventEmitter } from "events";
import { performanceLog } from "../../common/decorators";
import {
	WEBPACK_PLUGIN_NAME,
	BUNDLER_COMPILATION_COMPLETE,
	BUNDLER_APP_RESTART_REQUESTED,
	PackageManagers,
	CONFIG_FILE_NAME_DISPLAY,
} from "../../constants";
import {
	IPackageManager,
	IPackageInstallationManager,
	IOptions,
} from "../../declarations";
import { IPlatformData } from "../../definitions/platform";
import {
	BundlerType,
	IProjectConfigService,
	IProjectData,
} from "../../definitions/project";
import {
	IDictionary,
	IErrors,
	IStringDictionary,
	IChildProcess,
	IFileSystem,
	IHooksService,
	IHostInfo,
} from "../../common/declarations";
import { ICleanupService } from "../../definitions/cleanup-service";
import { ViteHmrPortService } from "../../contracts/vite-hmr-port-service";
import { DevServerOriginService } from "../../contracts/internal/dev-server-origin-service";
import {
	getDevServerCertPath,
	isDevServerHttps,
} from "./dev-server-origin-service";
import { getViteDistRelativeDir } from "./vite-dist-dir";
import { injector } from "../../common/yok";
import { inject } from "../../common/di";
import {
	resolvePackagePath,
	resolvePackageJSONPath,
} from "../../helpers/package-path-helper";
import { commandShortcutsOwnTerminal } from "../key-shortcuts";
import { isCIEnvironment } from "../../common/helpers";
import { CONFIG_ENV_VARIABLE } from "../../nativescript-config";

// todo: move out of here
interface IBundlerMessage<T = any> {
	type: "compilation" | "hmr-status";
	version?: number;
	hash?: string;
	data?: T;
}

interface IBundlerCompilation {
	emittedAssets: string[];
	staleAssets: string[];
}

/* for specific bundling debugging separate from logger */
const debugLog = false;

/** Grace period a bundler child gets to honour SIGINT before it is killed. */
const BUNDLER_STOP_TIMEOUT_MS = 5000;

/**
 * IPC message `vite serve` (`@nativescript/vite`) sends when a change can only
 * be applied by restarting the app process.
 */
const VITE_APP_RESTART_MESSAGE_TYPE = "nativescript:restart";

/**
 * Set to "1" on `vite serve` when it runs alone. `@nativescript/vite` releases
 * that list `nativescriptCli.singleProcessDev` may read it to write
 * `bundle.mjs` and the app's static files themselves and send the build
 * messages a `vite build --watch` would.
 */
const VITE_SINGLE_PROCESS_ENV = "NS_VITE_SINGLE_PROCESS";

function isViteBuildMessage(message: unknown): message is IBundlerEmitMessage {
	return (
		!!message &&
		typeof message === "object" &&
		Array.isArray((message as IBundlerEmitMessage).emittedFiles)
	);
}

/**
 * IPC message `vite build --watch` (`@nativescript/vite`) sends when a watch
 * build fails. The watcher stays alive and sends no `emittedFiles` for that
 * build.
 */
const VITE_BUILD_ERROR_MESSAGE_TYPE = "nativescript:build-error";

/**
 * IPC message a bundler sends to copy files from its output directory to the
 * devices without refreshing or restarting the app: for files the running app
 * doesn't load, which it reads on a later launch.
 */
const BUNDLER_SYNC_FILES_MESSAGE_TYPE = "nativescript:sync-files";

interface IBundlerSyncFilesMessage {
	type: typeof BUNDLER_SYNC_FILES_MESSAGE_TYPE;
	/** Output-relative paths. */
	files: string[];
	/** Output-relative paths the bundler deleted, to delete from the devices too. */
	removedFiles?: string[];
}

function isBundlerSyncFilesMessage(
	message: unknown,
): message is IBundlerSyncFilesMessage {
	return (
		!!message &&
		typeof message === "object" &&
		(message as { type?: unknown }).type === BUNDLER_SYNC_FILES_MESSAGE_TYPE &&
		Array.isArray((message as { files?: unknown }).files)
	);
}

/** Whether `file`, relative to `directory`, names something inside it. */
function isInsideDirectory(directory: string, file: string): boolean {
	return path.resolve(directory, file).startsWith(directory + path.sep);
}

/** How long the first `vite build --watch` build runs before the CLI says it is still waiting. */
const VITE_FIRST_BUILD_NOTICE_MS = 60_000;

interface IViteBuildErrorMessage {
	type: typeof VITE_BUILD_ERROR_MESSAGE_TYPE;
	buildType?: "initial" | "incremental";
	message?: string;
}

function isViteBuildErrorMessage(
	message: unknown,
): message is IViteBuildErrorMessage {
	return (
		!!message &&
		typeof message === "object" &&
		(message as { type?: unknown }).type === VITE_BUILD_ERROR_MESSAGE_TYPE
	);
}

interface ViteDevServerHooks {
	singleProcess?: boolean;
	/** Runs right after the spawn, before any event of the child can arrive. */
	onSpawn?: (childProcess: child_process.ChildProcess) => void;
	onMessage?: (message: unknown) => void;
	onExit?: (code: number) => void;
	/** The child could not be spawned or signalled; `exit` may never follow. */
	onError?: (err: Error) => void;
}

export class BundlerCompilerService
	extends EventEmitter
	implements IBundlerCompilerService
{
	private devServerOriginService = inject(DevServerOriginService);
	private logSourceMapService = inject<Mobile.ILogSourceMapService>(
		"logSourceMapService",
		{ optional: true },
	);
	private bundlerProcesses: IDictionary<child_process.ChildProcess> = {};
	// Vite-only: the long-lived `vite serve` dev server the device fetches
	// modules and HMR updates from. Keyed by platform, managed by this CLI
	// so users no longer need a separate `concurrently`/`wait-on` process.
	private viteServeProcesses: IDictionary<child_process.ChildProcess> = {};
	private pendingAppRestarts: IDictionary<{
		reasons: string[];
		timer: NodeJS.Timeout;
	}> = {};
	/** Restart requests within this window collapse into one restart. */
	private appRestartDebounceMs = 300;
	private expectedHashes: IStringDictionary = {};
	/** By native app directory: files of a sync-files message still to be copied there, with the next one. */
	private uncopiedSyncFiles = new Map<string, string[]>();

	constructor(
		private $options: IOptions,
		private $errors: IErrors,
		private $childProcess: IChildProcess,
		public $fs: IFileSystem,
		public $hooksService: IHooksService,
		public $hostInfo: IHostInfo,
		private $logger: ILogger,
		private $mobileHelper: Mobile.IMobileHelper,
		private $cleanupService: ICleanupService,
		private $packageManager: IPackageManager,
		private $packageInstallationManager: IPackageInstallationManager, // private $sharedEventBus: ISharedEventBus
		private $projectConfigService: IProjectConfigService,
		private $viteHmrPortService: ViteHmrPortService,
	) {
		super();
	}

	private getViteDistRelativeDir(platform: string): string {
		return getViteDistRelativeDir(platform);
	}

	private getViteDistOutputPath(projectDir: string, platform: string): string {
		return path.join(projectDir, this.getViteDistRelativeDir(platform));
	}

	private getViteBuildPaths(
		platformData: IPlatformData,
		projectData: IProjectData,
	) {
		return {
			distOutput: this.getViteDistOutputPath(
				projectData.projectDir,
				platformData.platformNameLowerCase,
			),
			destDir: path.join(
				platformData.appDestinationDirectoryPath,
				this.$options.hostProjectModuleName,
			),
		};
	}

	public async compileWithWatch(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): Promise<any> {
		return new Promise(async (resolve, reject) => {
			if (this.bundlerProcesses[platformData.platformNameLowerCase]) {
				resolve(void 0);
				return;
			}

			let isFirstBundlerWatchCompilation = true;
			prepareData.watch = true;

			if (
				this.isViteSingleProcessSession(platformData, projectData, prepareData)
			) {
				this.watchWithViteDevServer(
					platformData,
					projectData,
					prepareData,
				).then(resolve, reject);
				return;
			}

			// Bring up the Vite HMR dev server the device fetches modules /
			// HMR updates from. No-op unless bundler is vite + hmr + watch.
			// Fired in parallel with the build watcher; both child processes
			// inherit the adb-reverse env the run-controller set before
			// prepare, so neither one spawns adb on its own. Not awaited HERE
			// — but the first-build resolution below gates on it, because the
			// app is (re)started as soon as `compileWithWatch` resolves and its
			// very first HTTP module fetch dies on connection-refused if the
			// server hasn't bound yet (a cold `vite serve` config load + vendor
			// prebuild competes with this build watcher for CPU and can take
			// 10-30s). Running both in parallel keeps the happy-path wall time
			// at max(first build, server bind) instead of their sum.
			const viteDevServerStartup = this.startViteDevServer(
				platformData,
				projectData,
				prepareData,
			);

			try {
				const childProcess = await this.startBundleProcess(
					platformData,
					projectData,
					prepareData,
				);

				// Handle Vite differently from webpack
				const isVite = this.getBundler() === "vite";

				let firstBuildNotice: NodeJS.Timeout;
				if (isVite) {
					firstBuildNotice = setTimeout(
						() =>
							this.$logger.info("Still waiting for the first Vite build..."),
						VITE_FIRST_BUILD_NOTICE_MS,
					);
					firstBuildNotice.unref?.();
				}
				const cancelFirstBuildNotice = () => clearTimeout(firstBuildNotice);

				childProcess.stdout.on("data", function (data) {
					process.stdout.write(data);
				});

				childProcess.stderr.on("data", function (data) {
					process.stderr.write(data);
				});

				// For both Vite and webpack, we wait for the first build to complete
				// Don't resolve immediately for Vite - wait for first IPC message

				childProcess.on("message", (message: string | IBundlerEmitMessage) => {
					this.$logger.trace(`Message from ${projectData.bundler}`, message);

					if (isVite && isViteBuildErrorMessage(message)) {
						cancelFirstBuildNotice();
						this.handleViteBuildError(
							message,
							platformData.platformNameLowerCase,
							isFirstBundlerWatchCompilation,
							reject,
						);
						return;
					}

					if (isVite && isBundlerSyncFilesMessage(message)) {
						// The initial build's copy and install carry what is in the output directory by then.
						if (!isFirstBundlerWatchCompilation) {
							this.applySyncFilesMessage(message, platformData, projectData);
						}
						return;
					}

					// Handle Vite messages
					if (
						isVite &&
						message &&
						(message as IBundlerEmitMessage).emittedFiles
					) {
						message = message as IBundlerEmitMessage;
						cancelFirstBuildNotice();
						if (debugLog) {
							console.log("Received Vite IPC message:", message);
						}

						this.applyViteBuildMessage(
							message,
							platformData,
							projectData,
							isFirstBundlerWatchCompilation,
						);

						// Resolve the promise on first build completion — gated on
						// the HMR dev server being reachable (no-op resolve for
						// non-HMR runs). `startViteDevServer` never rejects and its
						// readiness probe is bounded, so this cannot hang the run;
						// on probe timeout we proceed and the device's own retry
						// handles any residual gap.
						if (isFirstBundlerWatchCompilation) {
							isFirstBundlerWatchCompilation = false;
							if (debugLog) {
								console.log(
									"Vite first build completed, resolving compileWithWatch",
								);
							}
							viteDevServerStartup.then(() => resolve(childProcess));
						}

						return;
					}

					// if we are on webpack5 - we handle HMR in a  slightly different way
					if (
						typeof message === "object" &&
						"version" in message &&
						"type" in message
					) {
						// first compilation can be ignored because it will be synced regardless
						// handling it here would trigger 2 syncs
						if (isFirstBundlerWatchCompilation) {
							isFirstBundlerWatchCompilation = false;
							resolve(childProcess);
							return;
						}

						// if ((message as IWebpackMessage).type === "hmr-status") {
						// 	// we pass message through our event-bus to be handled wherever needed
						// 	// in this case webpack-hmr-status-service listens for this event
						// 	this.$sharedEventBus.emit("webpack:hmr-status", message);
						// 	return;
						// }

						return this.handleHMRMessage(
							message as IBundlerMessage<IBundlerCompilation>,
							platformData,
							projectData,
							prepareData,
						);
					}

					if (
						message ===
						`${capitalizeFirstLetter(projectData.bundler)} compilation complete.`
					) {
						this.$logger.info(
							`${capitalizeFirstLetter(projectData.bundler)} build done!`,
						);
						resolve(childProcess);
					}

					message = message as IBundlerEmitMessage;
					if (message.emittedFiles) {
						if (isFirstBundlerWatchCompilation) {
							isFirstBundlerWatchCompilation = false;
							this.expectedHashes[platformData.platformNameLowerCase] =
								prepareData.hmr ? message.hash : "";
							return;
						}

						// Persist the previousHash value before calling `this.getUpdatedEmittedFiles` as it will modify the expectedHashes object with the current hash
						const previousHash =
							this.expectedHashes[platformData.platformNameLowerCase];
						let result;

						if (prepareData.hmr) {
							result = this.getUpdatedEmittedFiles(
								message.emittedFiles,
								message.chunkFiles,
								message.hash,
								platformData.platformNameLowerCase,
							);
						} else {
							result = {
								emittedFiles: message.emittedFiles,
								fallbackFiles: <string[]>[],
								hash: "",
							};
						}
						const files = result.emittedFiles.map((file: string) =>
							path.join(
								platformData.appDestinationDirectoryPath,
								this.$options.hostProjectModuleName,
								file,
							),
						);
						const fallbackFiles = result.fallbackFiles.map((file: string) =>
							path.join(
								platformData.appDestinationDirectoryPath,
								this.$options.hostProjectModuleName,
								file,
							),
						);

						const data = {
							files,
							hasOnlyHotUpdateFiles: files.every(
								(f) => f.indexOf("hot-update") > -1,
							),
							hmrData: {
								hash: result.hash,
								fallbackFiles,
							},
							platform: platformData.platformNameLowerCase,
						};

						this.$logger.trace(
							`Generated data from ${projectData.bundler} message:`,
							data,
						);

						// the hash of the compilation is the same as the previous one and there are only hot updates produced
						if (data.hasOnlyHotUpdateFiles && previousHash === message.hash) {
							return;
						}

						if (data.files.length) {
							this.emit(BUNDLER_COMPILATION_COMPLETE, data);
						}
					}
				});

				childProcess.on("error", (err) => {
					cancelFirstBuildNotice();
					this.$logger.trace(
						`Unable to start ${projectData.bundler} process in watch mode. Error is: ${err}`,
					);
					this.forgetBundlerProcess(
						platformData.platformNameLowerCase,
						childProcess,
					);
					reject(err);
				});

				childProcess.on("close", async (arg: any) => {
					cancelFirstBuildNotice();
					const exitCode = typeof arg === "number" ? arg : arg && arg.code;
					this.$logger.trace(
						`${capitalizeFirstLetter(projectData.bundler)} process exited with code ${exitCode} when we expected it to be long living with watch.`,
					);

					await this.$cleanupService.removeKillProcess(
						childProcess.pid.toString(),
					);
					const error: any = new Error(
						`Executing ${projectData.bundler} failed with exit code ${exitCode}.`,
					);
					error.code = exitCode;
					this.forgetBundlerProcess(
						platformData.platformNameLowerCase,
						childProcess,
					);
					reject(error);
				});
			} catch (err) {
				reject(err);
			}
		});
	}

	/**
	 * Copies a Vite build message's files into the native app and, for every
	 * message but the initial build's, emits the live sync event for them.
	 */
	private applyViteBuildMessage(
		message: IBundlerEmitMessage,
		platformData: IPlatformData,
		projectData: IProjectData,
		isInitialBuild: boolean,
	): void {
		const { distOutput, destDir } = this.getViteBuildPaths(
			platformData,
			projectData,
		);

		if (debugLog) {
			console.log(`Copying from ${distOutput} to ${destDir}.`);
		}

		const removedFiles = message.removedFiles || [];
		this.removeViteFilesFromNative(destDir, removedFiles);

		if (
			message.buildType === "incremental" &&
			(message.emittedFiles.length > 0 || removedFiles.length > 0)
		) {
			// Incremental builds: only copy files that are likely affected by the changes
			const filesToCopy = this.getIncrementalFilesToCopy(message.emittedFiles);
			if (debugLog) {
				console.log("Incremental build - files to copy:", filesToCopy);
			}

			this.copyViteBundleToNative(distOutput, destDir, filesToCopy);
		} else {
			if (debugLog) {
				console.log("Full build - copying all files.");
			}
			this.copyViteBundleToNative(distOutput, destDir);
		}

		// Live sync only adds and replaces files on the device, so a removal
		// alone has nothing to sync.
		if (
			isInitialBuild ||
			(message.emittedFiles.length === 0 && removedFiles.length > 0)
		) {
			return;
		}

		// Transform Vite message to match webpack format
		const files = message.emittedFiles.map((file) =>
			path.join(
				platformData.appDestinationDirectoryPath,
				this.$options.hostProjectModuleName,
				file,
			),
		);

		const data = {
			files,
			hasOnlyHotUpdateFiles: message.isHMR || false,
			hmrData: {
				hash: message.hash || "",
				fallbackFiles: [] as string[],
			},
			platform: platformData.platformNameLowerCase,
		};

		this.$logger.info(`Vite build completed! Files copied to native platform.`);

		if (debugLog) {
			console.log("Emitting BUNDLER_COMPILATION_COMPLETE for full build.");
		}
		this.emit(BUNDLER_COMPILATION_COMPLETE, data);
	}

	private applySyncFilesMessage(
		message: IBundlerSyncFilesMessage,
		platformData: IPlatformData,
		projectData: IProjectData,
	): void {
		const { distOutput, destDir } = this.getViteBuildPaths(
			platformData,
			projectData,
		);
		const isAppFile = (file: unknown): file is string =>
			typeof file === "string" && isInsideDirectory(destDir, file);
		const removedFiles = (
			Array.isArray(message.removedFiles) ? message.removedFiles : []
		).filter(isAppFile);
		const requestedFiles = message.files.filter(isAppFile);
		if (!requestedFiles.length && !removedFiles.length) {
			return;
		}
		const retriedFiles = (this.uncopiedSyncFiles.get(destDir) ?? []).filter(
			(file) => !removedFiles.includes(file),
		);
		const filesToCopy = [...new Set([...retriedFiles, ...requestedFiles])];
		this.removeViteFilesFromNative(destDir, removedFiles);
		const uncopiedFiles = filesToCopy.length
			? this.copyViteBundleToNative(distOutput, destDir, filesToCopy)
			: [];
		this.uncopiedSyncFiles.set(destDir, uncopiedFiles);
		const files = filesToCopy.filter((file) => !uncopiedFiles.includes(file));
		if (!files.length && !removedFiles.length) {
			return;
		}
		const toAppPath = (file: string) =>
			path.join(
				platformData.appDestinationDirectoryPath,
				this.$options.hostProjectModuleName,
				file,
			);
		const data: IFilesChangeEventData = {
			files: files.map(toAppPath),
			staleFiles: [],
			removedFiles: removedFiles.map(toAppPath),
			hasOnlyHotUpdateFiles: true,
			hasNativeChanges: false,
			syncOnly: true,
			hmrData: { hash: "", fallbackFiles: [] },
			platform: platformData.platformNameLowerCase,
		};
		this.emit(BUNDLER_COMPILATION_COMPLETE, data);
	}

	/**
	 * `beforeFirstBuild` comes from the CLI rather than the message's
	 * `buildType`: until a build has succeeded there is no last good build,
	 * even when the watcher reports a failed rebuild as incremental.
	 *
	 * A failed first build fails the run only on CI; elsewhere the watcher
	 * stays up so the next clean build continues the run.
	 */
	private handleViteBuildError(
		message: IViteBuildErrorMessage,
		platform: string,
		beforeFirstBuild: boolean,
		reject: (error: Error) => void,
	): void {
		if (typeof message.message === "string" && message.message.trim()) {
			this.$logger.error(message.message);
		}

		if (!beforeFirstBuild) {
			this.$logger.warn(
				"The Vite rebuild failed; the app keeps the last good build. Fix the errors and save.",
			);
			return;
		}

		if (isCIEnvironment()) {
			// Rejects before stopping: the watcher's exit would otherwise reject
			// first with a bare exit code.
			reject(
				new Error(
					"The Vite build failed, so the app was not built or launched.",
				),
			);
			this.stopBundlerForPlatform(platform).catch((err) =>
				this.$logger.trace(`Failed to stop the Vite watcher: ${err}`),
			);
			return;
		}

		this.$logger.warn(
			"The Vite build failed, so the app was not built or launched. Fix the errors and save; the run continues on the next clean build. Changes to .d.ts or tsconfig files may need a restart.",
		);
	}

	private removeViteFilesFromNative(destDir: string, files: string[]): void {
		for (const file of files) {
			if (!isInsideDirectory(destDir, file)) {
				continue;
			}
			const target = path.resolve(destDir, file);
			try {
				if (this.$fs.exists(target)) {
					this.$fs.deleteFile(target);
				}
			} catch (error) {
				this.$logger.warn(
					`Failed to remove ${file} from the native app: ${error instanceof Error ? error.message : error}`,
				);
			}
		}
	}

	/**
	 * Runs a Vite HMR session on `vite serve` alone: it writes the app's
	 * bundle and static files itself and sends the messages `vite build
	 * --watch` would. Resolves on the first, which it sends once it listens
	 * with the app's boot modules transformed.
	 */
	private watchWithViteDevServer(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): Promise<child_process.ChildProcess> {
		const platform = platformData.platformNameLowerCase;
		return new Promise((resolve, reject) => {
			let childProcess: child_process.ChildProcess;
			let isInitialBuild = true;
			this.spawnViteDevServer(platformData, projectData, prepareData, {
				singleProcess: true,
				onSpawn: (spawned) => {
					childProcess = spawned;
					this.bundlerProcesses[platform] = spawned;
				},
				onMessage: (message) => {
					if (isBundlerSyncFilesMessage(message)) {
						// The initial build's copy and install carry what is in the output directory by then.
						if (!isInitialBuild) {
							this.applySyncFilesMessage(message, platformData, projectData);
						}
						return;
					}
					if (!isViteBuildMessage(message)) {
						return;
					}
					if (debugLog) {
						console.log("Received Vite IPC message:", message);
					}
					this.applyViteBuildMessage(
						message,
						platformData,
						projectData,
						isInitialBuild,
					);
					if (isInitialBuild) {
						isInitialBuild = false;
						this.$logger.info(`Vite dev server ready (HMR for ${platform}).`);
						resolve(childProcess);
					}
				},
				onExit: (code) => {
					this.forgetBundlerProcess(platform, childProcess);
					if (isInitialBuild) {
						reject(
							new Error(
								`The Vite dev server exited with code ${code} before it wrote the app's bundle.`,
							),
						);
					}
				},
				onError: (err) => {
					if (isInitialBuild) {
						this.forgetBundlerProcess(platform, childProcess);
						reject(err);
					}
				},
			}).catch(reject);
		});
	}

	public async compileWithoutWatch(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): Promise<void> {
		return new Promise(async (resolve, reject) => {
			if (this.bundlerProcesses[platformData.platformNameLowerCase]) {
				resolve();
				return;
			}

			try {
				const childProcess = await this.startBundleProcess(
					platformData,
					projectData,
					prepareData,
				);

				childProcess.on("error", (err) => {
					this.$logger.trace(
						`Unable to start ${projectData.bundler} process in non-watch mode. Error is: ${err}`,
					);
					this.forgetBundlerProcess(
						platformData.platformNameLowerCase,
						childProcess,
					);
					reject(err);
				});

				const isVite = this.getBundler() === "vite";

				childProcess.on("close", async (arg: any) => {
					await this.$cleanupService.removeKillProcess(
						childProcess.pid.toString(),
					);

					this.forgetBundlerProcess(
						platformData.platformNameLowerCase,
						childProcess,
					);
					const exitCode = typeof arg === "number" ? arg : arg && arg.code;
					if (exitCode === 0) {
						// Non-watch Vite builds spawn the child with stdio:"inherit"
						// (no IPC channel), so the emittedFiles message handler in
						// compileWithWatch never fires and the Vite output is never
						// copied to the platforms app folder. Mirror that copy step
						// here so release/CI prepare and build flows actually deploy
						// the freshly built bundle. Without this, the deploy folder
						// is left empty (or worse, runs stale dev/HMR artifacts from
						// a previous `ns debug` run) and the runtime crashes on
						// launch with `Check failed: has_pending_exception()`.
						// The copy must succeed for the build to succeed — a build
						// whose bundle never reached the native app is not a
						// successful build, so copy failures reject here.
						try {
							if (isVite) {
								const { distOutput, destDir } = this.getViteBuildPaths(
									platformData,
									projectData,
								);
								this.copyViteBundleToNative(distOutput, destDir, null, true);
							}
							resolve();
						} catch (error) {
							reject(error);
						}
					} else {
						const error: any = new Error(
							`Executing ${projectData.bundler} failed with exit code ${exitCode}.`,
						);
						error.code = exitCode;
						reject(error);
					}
				});
			} catch (err) {
				reject(err);
			}
		});
	}

	public async stopBundlerCompiler(platform: string): Promise<void> {
		if (platform) {
			await this.stopBundlerForPlatform(platform);
		} else {
			const bundlerPlatforms = Object.keys(this.bundlerProcesses);

			for (let i = 0; i < bundlerPlatforms.length; i++) {
				await this.stopBundlerForPlatform(bundlerPlatforms[i]);
			}
		}
	}

	private async shouldUsePreserveSymlinksOption(): Promise<boolean> {
		// pnpm and Bun's isolated linker do not require symlink (https://github.com/nodejs/node-eps/issues/46#issuecomment-277373566)
		// and it also does not work in some cases.
		// Check https://github.com/NativeScript/nativescript-cli/issues/5259 for more information
		const currentPackageManager =
			await this.$packageManager.getPackageManagerName();
		const res =
			currentPackageManager !== PackageManagers.pnpm &&
			currentPackageManager !== PackageManagers.bun;
		return res;
	}

	@performanceLog()
	private async startBundleProcess(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): Promise<child_process.ChildProcess> {
		if (projectData.bundlerConfigPath) {
			if (!this.$fs.exists(projectData.bundlerConfigPath)) {
				this.$errors.fail(
					`The bundler configuration file ${projectData.bundlerConfigPath} does not exist. Ensure the file exists, or update the path in ${CONFIG_FILE_NAME_DISPLAY}.`,
				);
			}
		} else {
			if (!this.$fs.exists(projectData.bundlerConfigPath)) {
				this.$errors.fail(
					`The ${projectData.bundler} configuration file ${projectData.bundlerConfigPath} does not exist. Ensure the file exists, or update the path in ${CONFIG_FILE_NAME_DISPLAY}.`,
				);
			}
		}

		const envData = this.buildEnvData(
			platformData.platformNameLowerCase,
			projectData,
			prepareData,
		);
		const isVite = this.getBundler() === "vite";
		const cliArgs = await this.buildEnvCommandLineParams(
			envData,
			platformData,
			projectData,
			prepareData,
		);
		// Note: With Vite, we need `--` to prevent vite cli from erroring on unknown options.
		const envParams = isVite
			? [
					`--mode=${prepareData.release ? "production" : "development"}`,
					...(prepareData.watch ? [`--watch`] : []),
					"--",
					...cliArgs,
				]
			: cliArgs;
		const additionalNodeArgs =
			semver.major(process.version) <= 8 ? ["--harmony"] : [];

		if (await this.shouldUsePreserveSymlinksOption()) {
			additionalNodeArgs.push("--preserve-symlinks");
		}

		if (process.arch === "x64") {
			additionalNodeArgs.unshift("--max_old_space_size=4096");
		}

		const args = [
			...additionalNodeArgs,
			this.getBundlerExecutablePath(projectData),
			isVite || this.isModernBundler(projectData) ? "build" : null,
			`--config=${projectData.bundlerConfigPath}`,
			...envParams,
		].filter(Boolean);

		if (!isVite) {
			if (prepareData.watch) {
				args.push("--watch");
			}
		}

		const stdio = prepareData.watch ? ["ipc"] : "inherit";
		const options: { [key: string]: any } = {
			cwd: projectData.projectDir,
			stdio,
		};
		options.env = {
			...process.env,
			NATIVESCRIPT_WEBPACK_ENV: JSON.stringify(envData),
			NATIVESCRIPT_BUNDLER_ENV: JSON.stringify(envData),
			...this.getConfigEnvVariable(
				projectData,
				platformData.platformNameLowerCase,
				prepareData,
			),
			...(isVite
				? await this.getViteChildEnv(
						platformData.platformNameLowerCase,
						prepareData,
						projectData,
					)
				: {}),
		};
		if (this.$hostInfo.isWindows) {
			Object.assign(options.env, { APPDATA: process.env.appData });
		}
		if (this.$options.hostProjectPath) {
			Object.assign(options.env, {
				USER_PROJECT_PLATFORMS_ANDROID: this.$options.hostProjectPath,
				USER_PROJECT_PLATFORMS_ANDROID_MODULE:
					this.$options.hostProjectModuleName,
				USER_PROJECT_PLATFORMS_IOS: this.$options.hostProjectPath,
			});
		}

		if (debugLog) {
			console.log("args:", args);
		}

		const childProcess = this.$childProcess.spawn(
			process.execPath,
			args,
			options,
		);

		this.bundlerProcesses[platformData.platformNameLowerCase] = childProcess;
		await this.$cleanupService.addKillProcess(childProcess.pid.toString());

		return childProcess;
	}

	/**
	 * Whether this prepare runs the long-lived Vite HMR dev server (vite +
	 * HMR + watch, not release).
	 */
	private isViteHmrSession(prepareData: IPrepareData): boolean {
		return (
			this.getBundler() === "vite" &&
			!!prepareData.watch &&
			!!prepareData.hmr &&
			!prepareData.release
		);
	}

	/**
	 * Whether the installed `@nativescript/vite` can run the session on
	 * `vite serve` alone for `platform`: its package.json lists the platform
	 * under `nativescriptCli.singleProcessDev`.
	 */
	private supportsViteSingleProcess(
		platform: string,
		projectData: IProjectData,
	): boolean {
		return this.getViteCliCapabilityPlatforms(
			"singleProcessDev",
			projectData,
		).includes(platform);
	}

	public usesDevServerFile(
		platform: string,
		projectData: IProjectData,
	): boolean {
		return (
			this.getBundler() === "vite" &&
			this.getViteCliCapabilityPlatforms("devServerFile", projectData).includes(
				platform.toLowerCase(),
			)
		);
	}

	public getViteMinRuntimeVersion(
		platform: string,
		projectData: IProjectData,
	): IBundlerRuntimeRequirement | null {
		if (this.getBundler() !== "vite") {
			return null;
		}
		const packageJSON = this.readBundlerPackageJSON(projectData);
		const minVersion =
			packageJSON?.nativescriptCli?.minRuntimeVersion?.[platform.toLowerCase()];
		if (typeof minVersion !== "string") {
			return null;
		}
		return {
			bundlerPackageName: this.getBundlerPackageName(),
			bundlerVersion:
				typeof packageJSON.version === "string" ? packageJSON.version : null,
			minVersion,
		};
	}

	/**
	 * The platforms the installed `@nativescript/vite` lists under
	 * `nativescriptCli.<capability>` in its package.json.
	 */
	private getViteCliCapabilityPlatforms(
		capability: "singleProcessDev" | "devServerFile",
		projectData: IProjectData,
	): string[] {
		const platforms =
			this.readBundlerPackageJSON(projectData)?.nativescriptCli?.[capability];
		return Array.isArray(platforms) ? platforms : [];
	}

	private readBundlerPackageJSON(projectData: IProjectData): any {
		try {
			const packageJSONPath = resolvePackageJSONPath(
				this.getBundlerPackageName(),
				{ paths: [projectData.projectDir] },
			);
			return packageJSONPath ? this.$fs.readJson(packageJSONPath) : null;
		} catch {
			return null;
		}
	}

	private isViteSingleProcessSession(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): boolean {
		return (
			this.isViteHmrSession(prepareData) &&
			this.supportsViteSingleProcess(
				platformData.platformNameLowerCase,
				projectData,
			)
		);
	}

	/**
	 * Hands the bundler the invocation it was started for, so a
	 * `nativescript.config` callback evaluated in it sees the same command.
	 */
	private getConfigEnvVariable(
		projectData: IProjectData,
		platform: string,
		prepareData: IPrepareData,
	): IStringDictionary {
		return {
			[CONFIG_ENV_VARIABLE]: JSON.stringify({
				...this.$projectConfigService.getConfigEnv(projectData.projectDir),
				platform,
				release: !!prepareData.release,
			}),
		};
	}

	/**
	 * Environment both Vite children (the build watcher and the dev server)
	 * must share for a platform: the staging directory, and — for HMR
	 * sessions — the dev-server port. The port is resolved here, once, and
	 * handed to `@nativescript/vite` as `NS_HMR_PORT`, so the server's bind,
	 * the device origins and the `adb reverse` tunnel all match. When the
	 * devices read their origin from `dev-server.json`, the server also gets
	 * the token the CLI writes into that file; otherwise the package bakes
	 * the origin into `bundle.mjs`.
	 */
	private async getViteChildEnv(
		platform: string,
		prepareData: IPrepareData,
		projectData: IProjectData,
	): Promise<IStringDictionary> {
		const env: IStringDictionary = {
			NS_VITE_DIST_DIR: this.getViteDistRelativeDir(platform),
		};
		if (this.isViteHmrSession(prepareData)) {
			env.NS_HMR_PORT = String(
				await this.$viteHmrPortService.getPort(platform),
			);
			if (this.usesDevServerFile(platform, projectData)) {
				env.NS_HMR_TOKEN = this.devServerOriginService.getToken(platform);
			}
		}
		return env;
	}

	/**
	 * Spawn and manage the Vite dev server (`vite serve`) for HMR.
	 *
	 * Why the CLI owns this. With Vite, HMR needs a long-lived dev server
	 * (HTTP + the `/ns-hmr` websocket) that the device fetches
	 * modules and hot updates from — it is SEPARATE from the
	 * `vite build --watch` process that emits the `bundle.mjs` bootstrap
	 * baked into the app. Historically users wired this up themselves with
	 * `concurrently`/`wait-on`, which left two uncoordinated processes both
	 * touching adb during cold start (the source of the Android
	 * "Searching for devices…" freeze). The CLI is the single adb owner. A
	 * `@nativescript/vite` that reads `dev-server.json` knows no device
	 * origin and never runs adb; an older one inherits the
	 * `NS_ADB_REVERSE_READY`/`NS_DEVICE_SERIAL`/`NS_ADB_PATH` the
	 * run-controller sets, so it doesn't spawn adb either.
	 *
	 * No-op unless bundler is vite, HMR is on, watch mode, and not release.
	 * Best-effort: failures are logged, never thrown — a dev-server hiccup
	 * must not fail the run.
	 */
	private async startViteDevServer(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	): Promise<void> {
		try {
			if (!this.isViteHmrSession(prepareData)) {
				return;
			}
			const key = platformData.platformNameLowerCase;
			if (this.viteServeProcesses[key]) {
				return;
			}

			const { port } = await this.spawnViteDevServer(
				platformData,
				projectData,
				prepareData,
			);

			// Bounded readiness probe so we can surface a clear log once the
			// device can actually reach modules.
			const ready = await this.waitForPort(port, 30000);
			if (ready) {
				this.$logger.info(
					`Vite dev server ready on port ${port} (HMR for ${key}).`,
				);
			} else {
				// Warn (not trace): the first-build resolution in
				// `compileWithWatch` gates on this method, so a probe timeout
				// means the app will be deployed against a server that may not
				// be up yet — the user should see why a boot might stall.
				this.$logger.warn(
					`Vite dev server port ${port} not observed open within the readiness probe window; continuing (it may bind shortly).`,
				);
			}
		} catch (err) {
			this.$logger.warn(
				`Failed to start the Vite dev server: ${err}. HMR may be unavailable.`,
			);
		}
	}

	private async spawnViteDevServer(
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
		hooks: ViteDevServerHooks = {},
	): Promise<{ childProcess: child_process.ChildProcess; port: number }> {
		const key = platformData.platformNameLowerCase;
		const viteEnv = await this.getViteChildEnv(key, prepareData, projectData);
		const port = Number(viteEnv.NS_HMR_PORT);

		const envData = this.buildEnvData(
			platformData.platformNameLowerCase,
			projectData,
			prepareData,
		);
		const cliArgs = await this.buildEnvCommandLineParams(
			envData,
			platformData,
			projectData,
			prepareData,
		);

		const additionalNodeArgs =
			semver.major(process.version) <= 8 ? ["--harmony"] : [];
		if (await this.shouldUsePreserveSymlinksOption()) {
			additionalNodeArgs.push("--preserve-symlinks");
		}

		// `vite serve` (not `build`): runs the dev server and watches on
		// its own — no `--watch`. Env flags (`--env.android --env.hmr …`)
		// go after `--` so vite's CLI doesn't choke on unknown options.
		const args = [
			...additionalNodeArgs,
			this.getBundlerExecutablePath(projectData),
			"serve",
			`--config=${projectData.bundlerConfigPath}`,
			`--mode=development`,
			"--",
			...cliArgs,
		].filter(Boolean);

		const options: { [key: string]: any } = {
			cwd: projectData.projectDir,
			// Logs stream straight to the user; the IPC channel carries
			// app-restart requests, and the build messages when the server runs
			// alone. Vite reads a terminal stdin for shortcuts of its own, which
			// would take the keys meant for the CLI's; otherwise its shortcuts are
			// the only ones the terminal has.
			stdio: [
				commandShortcutsOwnTerminal() ? "ignore" : "inherit",
				"inherit",
				"inherit",
				"ipc",
			],
			env: {
				...process.env,
				NATIVESCRIPT_BUNDLER_ENV: JSON.stringify(envData),
				...this.getConfigEnvVariable(projectData, key, prepareData),
				...viteEnv,
				...(hooks.singleProcess ? { [VITE_SINGLE_PROCESS_ENV]: "1" } : {}),
			},
		};
		if (this.$hostInfo.isWindows) {
			Object.assign(options.env, { APPDATA: process.env.appData });
		}

		this.$logger.info(
			`Starting Vite dev server (HMR) for ${key} on port ${port}…`,
		);

		const childProcess = this.$childProcess.spawn(
			process.execPath,
			args,
			options,
		);
		this.viteServeProcesses[key] = childProcess;
		const https = isDevServerHttps(process.env);
		this.logSourceMapService?.setDevServer(port, {
			https,
			root: projectData.projectDir,
			...(https && {
				certPath: getDevServerCertPath(process.env, projectData.projectDir),
			}),
		});
		hooks.onSpawn?.(childProcess);

		childProcess.on("message", (message: unknown) => {
			hooks.onMessage?.(message);
			this.handleViteServeMessage(message, key, projectData.projectDir);
		});

		childProcess.on("error", (err: Error) => {
			this.$logger.trace(`Vite dev server for ${key} failed: ${err}`);
			hooks.onError?.(err);
		});

		childProcess.once("exit", (code: number) => {
			if (this.viteServeProcesses[key] === childProcess) {
				delete this.viteServeProcesses[key];
				this.cancelAppRestart(key);
				this.logSourceMapService?.setDevServer(port, null);
			}
			if (code) {
				this.$logger.warn(
					`Vite dev server for ${key} exited with code ${code}.`,
				);
			}
			hooks.onExit?.(code);
		});

		await this.$cleanupService.addKillProcess(childProcess.pid.toString());

		return { childProcess, port };
	}

	/**
	 * Unknown message shapes are ignored without a log, so a newer
	 * `@nativescript/vite` can add message types without breaking this CLI.
	 */
	private handleViteServeMessage(
		message: unknown,
		platform: string,
		projectDir: string,
	): void {
		if (
			!message ||
			typeof message !== "object" ||
			(message as { type?: unknown }).type !== VITE_APP_RESTART_MESSAGE_TYPE
		) {
			return;
		}

		const { reason } = message as { reason?: unknown };
		this.requestAppRestart(
			platform,
			projectDir,
			typeof reason === "string" && reason
				? reason
				: "the Vite dev server requested it",
		);
	}

	private requestAppRestart(
		platform: string,
		projectDir: string,
		reason: string,
	): void {
		const pending = this.pendingAppRestarts[platform] || {
			reasons: [],
			timer: null,
		};
		if (!pending.reasons.includes(reason)) {
			pending.reasons.push(reason);
		}
		clearTimeout(pending.timer);
		pending.timer = setTimeout(() => {
			delete this.pendingAppRestarts[platform];
			const request: IBundlerAppRestartRequest = {
				projectDir,
				platform,
				reason: pending.reasons.join("; "),
			};
			this.emit(BUNDLER_APP_RESTART_REQUESTED, request);
		}, this.appRestartDebounceMs);
		// A pending timer must not be what keeps the CLI alive.
		pending.timer.unref?.();
		this.pendingAppRestarts[platform] = pending;
	}

	private cancelAppRestart(platform: string): void {
		const pending = this.pendingAppRestarts[platform];
		if (pending) {
			clearTimeout(pending.timer);
			delete this.pendingAppRestarts[platform];
		}
	}

	/**
	 * Resolve true once `127.0.0.1:<port>` accepts a TCP connection, or
	 * false after `timeoutMs`. Used to detect the Vite dev server is up.
	 */
	private waitForPort(port: number, timeoutMs: number): Promise<boolean> {
		const deadline = Date.now() + timeoutMs;
		return new Promise<boolean>((resolve) => {
			const attempt = () => {
				const socket = net.connect({ port, host: "127.0.0.1" });
				let settled = false;
				const done = (ok: boolean) => {
					if (settled) {
						return;
					}
					settled = true;
					socket.destroy();
					if (ok) {
						resolve(true);
					} else if (Date.now() >= deadline) {
						resolve(false);
					} else {
						setTimeout(attempt, 250);
					}
				};
				socket.once("connect", () => done(true));
				socket.once("error", () => done(false));
				socket.setTimeout(1000, () => done(false));
			};
			attempt();
		});
	}

	private buildEnvData(
		platform: string,
		projectData: IProjectData,
		prepareData: IPrepareData,
	) {
		const { env } = prepareData;
		const envData = Object.assign({}, env, { [platform.toLowerCase()]: true });

		const appId = projectData.projectIdentifiers[platform];
		const appPath = projectData.getAppDirectoryRelativePath();
		const appResourcesPath = projectData.getAppResourcesRelativeDirectoryPath();
		const buildPath = projectData.getBuildRelativeDirectoryPath();

		Object.assign(
			envData,
			appId && { appId },
			appPath && { appPath },
			appResourcesPath && { appResourcesPath },
			buildPath && { buildPath },
			{
				nativescriptLibPath: path.resolve(
					__dirname,
					"..",
					"..",
					"nativescript-cli-lib.js",
				),
			},
		);

		envData.verbose = envData.verbose || this.$logger.isVerbose();
		envData.production = envData.production || prepareData.release;

		// add the config file name to the env data so the webpack process can read the
		// correct config file when resolving the CLI lib and the config service
		// we are explicitly setting it to false to force using the defaults
		envData.config =
			process.env.NATIVESCRIPT_CONFIG_NAME ?? this.$options.config ?? "false";

		// explicitly set the env variable
		process.env.NATIVESCRIPT_CONFIG_NAME = envData.config;

		// The snapshot generation is wrongly located in the Webpack plugin.
		// It should be moved in the Native Prepare of the CLI or a Gradle task in the Runtime.
		// As a workaround, we skip the mksnapshot, xxd and android-ndk calls based on skipNativePrepare.
		// In this way the plugin will prepare only the snapshot JS entry without any native prepare and
		// we will able to execute cloud builds with snapshot without having any local snapshot or Docker setup.
		// TODO: Remove this flag when we remove the native part from the plugin.
		envData.skipSnapshotTools =
			prepareData.nativePrepare && prepareData.nativePrepare.skipNativePrepare;

		// only set sourceMap if not explicitly set through a flag
		if (typeof prepareData?.env?.sourceMap === "undefined") {
			if (!prepareData.release) {
				envData.sourceMap = true;
			}
		}

		// convert string to boolean
		if (envData.sourceMap === "true" || envData.sourceMap === "false") {
			envData.sourceMap = envData.sourceMap === "true";
		}

		if (prepareData.uniqueBundle > 0) {
			envData.uniqueBundle = prepareData.uniqueBundle;
		}

		return envData;
	}

	private async buildEnvCommandLineParams(
		envData: any,
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	) {
		const envFlagNames = Object.keys(envData);
		const canSnapshot =
			prepareData.release &&
			this.$mobileHelper.isAndroidPlatform(platformData.normalizedPlatformName);
		if (envData && envData.snapshot) {
			if (!canSnapshot) {
				this.$logger.warn(
					"Stripping the snapshot flag. " +
						"Bear in mind that snapshot is only available in Android release builds.",
				);
				envFlagNames.splice(envFlagNames.indexOf("snapshot"), 1);
			} else if (this.$hostInfo.isWindows) {
				if (projectData.bundler === "webpack") {
					//TODO: check this use case for webpack5 WEBPACK_PLUGIN_NAME
					const minWebpackPluginWithWinSnapshotsVersion = "1.3.0";
					const installedWebpackPluginVersion =
						await this.$packageInstallationManager.getInstalledDependencyVersion(
							WEBPACK_PLUGIN_NAME,
							projectData.projectDir,
						);
					const hasWebpackPluginWithWinSnapshotsSupport =
						!!installedWebpackPluginVersion
							? semver.gte(
									semver.coerce(installedWebpackPluginVersion),
									minWebpackPluginWithWinSnapshotsVersion,
								)
							: true;
					if (!hasWebpackPluginWithWinSnapshotsSupport) {
						this.$errors.fail(
							`In order to generate Snapshots on Windows, please upgrade your Webpack plugin version (npm i ${WEBPACK_PLUGIN_NAME}@latest).`,
						);
					}
				}
			}
		}

		const args: any[] = [];
		envFlagNames.map((item) => {
			let envValue = envData[item];
			if (typeof envValue === "undefined") {
				return;
			}
			if (typeof envValue === "boolean") {
				if (envValue) {
					args.push(`--env.${item}`);
				}
			} else {
				if (!Array.isArray(envValue)) {
					envValue = [envValue];
				}

				envValue.map((value: any) => args.push(`--env.${item}=${value}`));
			}
		});

		return args;
	}

	public getUpdatedEmittedFiles(
		allEmittedFiles: string[],
		chunkFiles: string[],
		nextHash: string,
		platform: string,
	) {
		const currentHash = this.getCurrentHotUpdateHash(allEmittedFiles);

		// This logic is needed as there are already cases when webpack doesn't emit any files physically.
		// We've set noEmitOnErrors in webpack.config.js based on noEmitOnError from tsconfig.json,
		// so webpack doesn't emit any files when noEmitOnErrors: true is set in webpack.config.js and
		// there is a compilation error in the source code. On the other side, hmr generates new hot-update files
		// on every change and the hash of the next hmr update is written inside hot-update.json file.
		// Although webpack doesn't emit any files, hmr hash is still generated. The hash is generated per compilation no matter
		// if files will be emitted or not. This way, the first successful compilation after fixing the compilation error generates
		// a hash that is not the same as the one expected in the latest emitted hot-update.json file.
		// As a result, the hmr chain is broken and the changes are not applied.
		const isHashValid = nextHash
			? this.expectedHashes[platform] === currentHash
			: true;
		this.expectedHashes[platform] = nextHash;

		const emittedHotUpdatesAndAssets = isHashValid
			? _.difference(allEmittedFiles, chunkFiles)
			: allEmittedFiles;
		const fallbackFiles = chunkFiles.concat(
			emittedHotUpdatesAndAssets.filter((f) => f.indexOf("hot-update") === -1),
		);

		return {
			emittedFiles: emittedHotUpdatesAndAssets,
			fallbackFiles,
			hash: currentHash,
		};
	}

	private getCurrentHotUpdateHash(emittedFiles: string[]) {
		let hotHash;
		const hotUpdateScripts = emittedFiles.filter((x) =>
			x.endsWith(".hot-update.js"),
		);
		if (hotUpdateScripts && hotUpdateScripts.length) {
			// the hash is the same for each hot update in the current compilation
			const hotUpdateName = hotUpdateScripts[0];
			const matcher = /^(.+)\.(.+)\.hot-update/gm;
			const matches = matcher.exec(hotUpdateName);
			hotHash = matches[2];
		}

		return hotHash || "";
	}

	private async stopBundlerForPlatform(platform: string) {
		this.$logger.trace(
			`Stopping ${this.getBundler()} watch for platform ${platform}.`,
		);

		const bundlerProcess = this.bundlerProcesses[platform];
		if (bundlerProcess) {
			// A compilation already in flight can still reach us between the
			// kill and the exit; nothing downstream may act on output from a
			// watcher the caller has torn down.
			bundlerProcess.removeAllListeners("message");
			bundlerProcess.stdout?.removeAllListeners("data");
			bundlerProcess.stderr?.removeAllListeners("data");

			await this.terminate(bundlerProcess);
			this.forgetBundlerProcess(platform, bundlerProcess);
		}

		// Tear down the Vite dev server we manage alongside the build watcher.
		const viteServeProcess = this.viteServeProcesses[platform];
		if (viteServeProcess) {
			viteServeProcess.removeAllListeners("message");
			this.cancelAppRestart(platform);
			// Already stopped above when it is the session's only process.
			if (viteServeProcess !== bundlerProcess) {
				await this.terminate(viteServeProcess);
			}
			if (this.viteServeProcesses[platform] === viteServeProcess) {
				delete this.viteServeProcesses[platform];
			}
		}
	}

	/**
	 * Drops a platform's entry only while it still points at `childProcess`, so
	 * an exit arriving after a restart cannot evict the replacement watcher.
	 */
	private forgetBundlerProcess(
		platform: string,
		childProcess: child_process.ChildProcess,
	): void {
		if (this.bundlerProcesses[platform] === childProcess) {
			delete this.bundlerProcesses[platform];
		}
	}

	/**
	 * Resolves once the child is gone, so a caller that restarts the bundler
	 * cannot spawn a replacement while the old one still holds the watch.
	 */
	private async terminate(
		childProcess: child_process.ChildProcess,
		timeoutMs: number = BUNDLER_STOP_TIMEOUT_MS,
	): Promise<void> {
		await this.$cleanupService.removeKillProcess(childProcess.pid.toString());

		childProcess.kill("SIGINT");
		if (await this.waitForExit(childProcess, timeoutMs)) {
			return;
		}

		this.$logger.trace(
			`Process ${childProcess.pid} did not exit on SIGINT within ${timeoutMs}ms; sending SIGKILL.`,
		);
		childProcess.kill("SIGKILL");
		await this.waitForExit(childProcess, timeoutMs);
	}

	private waitForExit(
		childProcess: child_process.ChildProcess,
		timeoutMs: number,
	): Promise<boolean> {
		if (childProcess.exitCode !== null || childProcess.signalCode !== null) {
			return Promise.resolve(true);
		}

		return new Promise<boolean>((resolve) => {
			const settle = (exited: boolean) => {
				clearTimeout(timer);
				childProcess.removeListener("exit", onExit);
				childProcess.removeListener("close", onExit);
				resolve(exited);
			};
			const onExit = () => settle(true);
			const timer = setTimeout(() => settle(false), timeoutMs);
			// A pending timer must not be what keeps the CLI alive.
			timer.unref?.();

			childProcess.once("exit", onExit);
			childProcess.once("close", onExit);
		});
	}

	private handleHMRMessage(
		message: IBundlerMessage,
		platformData: IPlatformData,
		projectData: IProjectData,
		prepareData: IPrepareData,
	) {
		// handle new bundler hmr packets
		this.$logger.trace(
			`Received message from ${projectData.bundler} process:`,
			message,
		);

		if (message.type !== "compilation") {
			return;
		}

		this.$logger.trace(
			`${capitalizeFirstLetter(projectData.bundler)} build done!`,
		);

		const files = message.data.emittedAssets.map((asset: string) =>
			path.join(
				platformData.appDestinationDirectoryPath,
				this.$options.hostProjectModuleName,
				asset,
			),
		);
		const staleFiles = message.data.staleAssets.map((asset: string) =>
			path.join(
				platformData.appDestinationDirectoryPath,
				this.$options.hostProjectModuleName,
				asset,
			),
		);

		// extract last hash from emitted filenames
		const lastHash = (() => {
			const absoluteFileNameWithLastHash = files.find((fileName: string) =>
				fileName.endsWith("hot-update.js"),
			);

			if (!absoluteFileNameWithLastHash) {
				return null;
			}
			const fileNameWithLastHash = path.basename(absoluteFileNameWithLastHash);
			const matches = fileNameWithLastHash.match(/\.(.+).hot-update\.js/);

			if (matches) {
				return matches[1];
			}
		})();

		if (!files.length) {
			// ignore compilations if no new files are emitted
			return;
		}

		this.emit(BUNDLER_COMPILATION_COMPLETE, {
			files,
			staleFiles,
			hasOnlyHotUpdateFiles: prepareData.hmr,
			hmrData: {
				hash: lastHash || message.hash,
				fallbackFiles: [],
			},
			platform: platformData.platformNameLowerCase,
		});
	}

	private getBundlerExecutablePath(projectData: IProjectData): string {
		const bundler = this.getBundler();

		if (bundler === "vite") {
			const packagePath = resolvePackagePath(`vite`, {
				paths: [projectData.projectDir],
			});

			if (packagePath) {
				return path.resolve(packagePath, "bin", "vite.js");
			}
		} else if (this.isModernBundler(projectData)) {
			const packagePath = resolvePackagePath(this.getBundlerPackageName(), {
				paths: [projectData.projectDir],
			});

			if (packagePath) {
				return path.resolve(packagePath, "dist", "bin", "index.js");
			}
		}

		// Reaching here means the configured package could not be resolved.
		// Falling through to plain webpack would run a bundler that does not
		// understand the arguments the CLI passes, so the failure is reported
		// against the package the project actually asked for.
		const bundlerPackageName = this.getBundlerPackageName();
		if (bundlerPackageName !== WEBPACK_PLUGIN_NAME) {
			this.$errors.fail(
				`Unable to resolve '${bundlerPackageName}'. Install it in the ` +
					`project, or remove the bundler configuration to use ` +
					`${WEBPACK_PLUGIN_NAME}.`,
			);
		}

		const packagePath = resolvePackagePath("webpack", {
			paths: [projectData.projectDir],
		});

		if (!packagePath) {
			return "";
		}

		return path.resolve(packagePath, "bin", "webpack.js");
	}

	// Forks such as @akylas/nativescript-webpack replace the default package.
	private getBundlerPackageName(): string {
		const bundler = this.getBundler();
		if (bundler !== "webpack") {
			return `@nativescript/${bundler}`;
		}

		return this.$projectConfigService.getValue(
			"webpackPackageName",
			WEBPACK_PLUGIN_NAME,
		);
	}

	private isModernBundler(projectData: IProjectData): boolean {
		const bundler = this.getBundler();
		switch (bundler) {
			case "rspack":
				return true;
			default:
				const packageJSONPath = resolvePackageJSONPath(
					this.getBundlerPackageName(),
					{
						paths: [projectData.projectDir],
					},
				);

				if (packageJSONPath) {
					const packageData = this.$fs.readJson(packageJSONPath);
					const ver = semver.coerce(packageData.version);

					if (semver.satisfies(ver, ">= 5.0.0")) {
						return true;
					}
				}
				break;
		}

		return false;
	}

	public getBundler(): BundlerType {
		return this.$projectConfigService.getValue(`bundler`, "webpack");
	}

	/** Returns the `specificFiles` that could not be copied. */
	private copyViteBundleToNative(
		distOutput: string,
		destDir: string,
		specificFiles: string[] = null,
		failOnError = false,
	): string[] {
		const uncopiedFiles: string[] = [];
		// Clean and copy Vite output to native platform folder
		if (debugLog) {
			console.log(`Copying Vite bundle from "${distOutput}" to "${destDir}".`);
		}

		try {
			if (specificFiles) {
				// Selective mode: only copy specific files (incremental)
				if (debugLog) {
					console.log(
						"Selective copy - copying specific files:",
						specificFiles,
					);
				}

				// Ensure destination directory exists
				this.$fs.createDirectory(destDir);

				// Copy only the specified files
				for (const file of specificFiles) {
					const srcPath = path.join(distOutput, file);
					const destPath = path.join(destDir, file);

					if (!this.$fs.exists(srcPath)) continue;

					try {
						// create parent dirs
						this.$fs.createDirectory(path.dirname(destPath));

						this.$fs.copyFile(srcPath, destPath);
					} catch (error) {
						if (failOnError) {
							throw error;
						}
						uncopiedFiles.push(file);
						this.$logger.warn(
							`Failed to copy ${file} to the native app: ${error instanceof Error ? error.message : error}`,
						);
						continue;
					}

					if (debugLog) {
						console.log(`Copied ${file}`);
					}
				}
			} else {
				// Full build mode: clean and copy everything
				if (debugLog) {
					console.log("Full build: Copying all files.");
				}

				// Validate the source before touching the destination — cleaning
				// destDir first would wipe a previously good bundle and leave an
				// empty app folder behind a missing Vite output.
				if (!this.$fs.exists(distOutput)) {
					throw new Error(
						`Vite output directory does not exist: ${distOutput}`,
					);
				}

				// Clean destination directory
				if (this.$fs.exists(destDir)) {
					this.$fs.deleteDirectory(destDir);
				}
				this.$fs.createDirectory(destDir);

				// Copy all files from dist to platform destination
				this.copyRecursiveSync(distOutput, destDir);
			}
		} catch (error) {
			const copyError =
				error instanceof Error ? error : new Error(String(error));
			if (failOnError) {
				throw copyError;
			}
			this.$logger.warn(`Failed to copy Vite bundle: ${copyError.message}`);
			return specificFiles ?? [];
		}
		return uncopiedFiles;
	}

	private getIncrementalFilesToCopy(emittedFiles: string[]): string[] {
		// For incremental builds, we need to determine which emitted files are likely affected
		// by the source file changes

		const filesToCopy: string[] = [];

		const bundleFiles = emittedFiles.filter(
			(file) =>
				file.endsWith(".mjs") || file.endsWith(".js") || file.endsWith(".map"),
		);
		filesToCopy.push(...bundleFiles);

		// Only copy assets if there are explicit asset-related changes
		const assetFiles = emittedFiles.filter(
			(file) =>
				file.includes("assets/") ||
				file.includes("static/") ||
				file.includes("fonts/") ||
				file.includes("images/"),
		);
		if (assetFiles.length > 0) {
			filesToCopy.push(...assetFiles);
		}

		// Remove duplicates and return
		return [...new Set(filesToCopy)];
	}

	private copyRecursiveSync(src: string, dest: string) {
		// Ensure destination exists
		this.$fs.createDirectory(dest);

		const entries = this.$fs.readDirectory(src);
		for (const name of entries) {
			const srcPath = path.join(src, name);
			const destPath = path.join(dest, name);
			const lstats = this.$fs.getLsStats(srcPath);

			if (lstats.isDirectory()) {
				this.copyRecursiveSync(srcPath, destPath);
			} else if (lstats.isFile() || lstats.isSymbolicLink()) {
				// create parent directory (copyFile will also ensure it, but keep explicit)
				this.$fs.createDirectory(path.dirname(destPath));
				this.$fs.copyFile(srcPath, destPath);
			}
		}
	}
}

function capitalizeFirstLetter(val: string) {
	return String(val).charAt(0).toUpperCase() + String(val).slice(1);
}

injector.register("bundlerCompilerService", BundlerCompilerService);
