import { assert } from "chai";
import * as _ from "lodash";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { FileSystem } from "../../lib/common/file-system";
import { PrepareController } from "../../lib/controllers/prepare-controller";
import { MobileHelper } from "../../lib/common/mobile/mobile-helper";
import {
	InjectorStub,
	LoggerStub,
	TempServiceStub,
	writePluginWithHooks,
} from "../stubs";
import { PREPARE_READY_EVENT_NAME } from "../../lib/constants";
import { IInjector } from "../../lib/common/definitions/yok";

const projectDir = "/path/to/my/projectDir";
const prepareData = {
	projectDir,
	release: false,
	hmr: false,
	env: {},
	watch: true,
	watchNative: true,
	uniqueBundle: 0,
};

let isCompileWithWatchCalled = false;
let isCompileWithoutWatchCalled = false;
let isNativePrepareCalled = false;
let isEnsuringAppResourcesExist = false;
let emittedEventNames: string[] = [];
let emittedEventData: any[] = [];

function createTestInjector(data: { hasNativeChanges: boolean }): IInjector {
	const injector = new InjectorStub();

	injector.register("platformController", {
		addPlatformIfNeeded: () => ({}),
	});

	injector.register("prepareNativePlatformService", {
		prepareNativePlatform: async () => {
			isNativePrepareCalled = true;
			return data.hasNativeChanges;
		},
	});

	injector.register("bundlerCompilerService", {
		on: () => ({}),
		emit: () => ({}),
		compileWithWatch: async () => {
			isCompileWithWatchCalled = true;
		},
		compileWithoutWatch: async () => {
			isCompileWithoutWatchCalled = true;
		},
		getViteMinRuntimeVersion: (): IBundlerRuntimeRequirement => null,
	});

	injector.register("mobileHelper", MobileHelper);
	injector.register("prepareController", PrepareController);

	injector.register("nodeModulesDependenciesBuilder", {
		getProductionDependencies: () => <any>[],
	});

	injector.register("watchIgnoreListService", {
		addFileToIgnoreList: () => ({}),
		isFileInIgnoreList: () => false,
	});

	injector.register("analyticsService", {
		trackEventActionInGoogleAnalytics: () => ({}),
	});

	injector.register("tempService", TempServiceStub);
	injector.register("projectService", {
		ensureAppResourcesExist(projectDir: string): Promise<void> {
			isEnsuringAppResourcesExist = true;
			return;
		},
	});

	const prepareController: PrepareController =
		injector.resolve("prepareController");
	prepareController.emit = (eventName: string, eventData: any) => {
		emittedEventNames.push(eventName);
		emittedEventData.push(eventData);
		assert.isTrue(isCompileWithWatchCalled);
		assert.isTrue(isNativePrepareCalled);
		return true;
	};

	return injector;
}

describe("prepareController", () => {
	describe("getWatcherPatterns", () => {
		const pluginDir = "/path/to/my/plugin";
		const projectData = <any>{
			projectDir,
			ignoredDependencies: <string[]>[],
			getAppDirectoryPath: () => path.join(projectDir, "app"),
			getAppResourcesRelativeDirectoryPath: () => "App_Resources",
		};

		_.each(
			[
				{ platform: "ios", pluginPlatform: "ios" },
				{ platform: "android", pluginPlatform: "android" },
				{ platform: "visionos", pluginPlatform: "ios" },
				{ platform: "tvos", pluginPlatform: "ios" },
			],
			({ platform, pluginPlatform }) => {
				it(`watches a plugin's platforms/${pluginPlatform} folder for ${platform}`, async () => {
					const injector = createTestInjector({ hasNativeChanges: false });
					injector.resolve(
						"nodeModulesDependenciesBuilder",
					).getProductionDependencies = () => [
						{ directory: pluginDir, nativescript: {} },
					];
					const prepareController: PrepareController =
						injector.resolve("prepareController");

					const patterns = await prepareController.getWatcherPatterns(
						<any>{
							platformNameLowerCase: platform,
							normalizedPlatformName: platform,
						},
						projectData,
					);

					assert.include(
						patterns,
						path.join(pluginDir, "platforms", pluginPlatform),
					);
				});
			},
		);
	});

	afterEach(() => {
		isNativePrepareCalled = false;
		isCompileWithWatchCalled = false;
		isCompileWithoutWatchCalled = false;
		isEnsuringAppResourcesExist = false;

		emittedEventNames = [];
		emittedEventData = [];
	});

	describe("preparePlatform with watch", () => {
		_.each(["iOS", "Android"], (platform) => {
			_.each([true, false], (hasNativeChanges) => {
				it(`should execute native prepare and webpack's compilation for ${platform} platform when hasNativeChanges is ${hasNativeChanges}`, async () => {
					const injector = createTestInjector({ hasNativeChanges });

					const prepareController: PrepareController =
						injector.resolve("prepareController");
					await prepareController.prepare({ ...prepareData, platform });

					assert.isTrue(isCompileWithWatchCalled);
					assert.isTrue(isNativePrepareCalled);
					assert.isTrue(isEnsuringAppResourcesExist);
				});
			});
			it(`should respect native changes that are made before the initial preparation of the project had been done for ${platform}`, async () => {
				const injector = createTestInjector({ hasNativeChanges: false });

				const prepareController: PrepareController =
					injector.resolve("prepareController");

				const prepareNativePlatformService = injector.resolve(
					"prepareNativePlatformService",
				);
				prepareNativePlatformService.prepareNativePlatform = async () => {
					const nativeFilesWatcher = (<any>prepareController).watchersData[
						projectDir
					][platform.toLowerCase()].nativeFilesWatcher;
					nativeFilesWatcher.emit(
						"all",
						"change",
						"my/project/App_Resources/some/file",
					);
					isNativePrepareCalled = true;
					return false;
				};

				await prepareController.prepare({ ...prepareData, platform });

				assert.lengthOf(emittedEventNames, 1);
				assert.lengthOf(emittedEventData, 1);
				assert.deepStrictEqual(emittedEventNames[0], PREPARE_READY_EVENT_NAME);
				assert.deepStrictEqual(emittedEventData[0], {
					files: [],
					staleFiles: [],
					hasNativeChanges: true,
					hasOnlyHotUpdateFiles: false,
					hmrData: null,
					platform: platform.toLowerCase(),
				});
			});
		});
	});

	describe("writeRuntimePackageJson", () => {
		const writePackageJson = async (
			platform: string,
			release: boolean,
			overrides: {
				emitted?: any;
				uniqueBundle?: number;
				readConfig?: (projectDir: string, options: any) => any;
				warnings?: string[];
				prepareController?: PrepareController;
			} = {},
		) => {
			const injector = createTestInjector({ hasNativeChanges: false });
			let written: any;
			const prepareController: PrepareController =
				overrides.prepareController ?? injector.resolve("prepareController");
			_.assign(prepareController, {
				$projectConfigService: {
					detectProjectConfigs: () => ({ usingNSConfig: false }),
					readConfig: overrides.readConfig ?? (() => ({})),
				},
				$logger: {
					info: (): void => undefined,
					trace: (): void => undefined,
					warn: (message: string) => overrides.warnings?.push(message),
				},
				$fs: {
					readJson: () => overrides.emitted ?? {},
					writeJson: (filePath: string, data: any) => {
						written = data;
					},
				},
			});
			await prepareController.writeRuntimePackageJson(
				<any>{ projectDir, projectName: "app", packageJsonData: {} },
				<any>{ platformNameLowerCase: platform, projectRoot: projectDir },
				<any>{
					...prepareData,
					release,
					uniqueBundle: overrides.uniqueBundle ?? prepareData.uniqueBundle,
				},
			);

			return written;
		};

		it("adds the unique bundle suffix to the emitted main once", async () => {
			const fresh = await writePackageJson("ios", false, {
				emitted: { main: "bundle" },
				uniqueBundle: 123,
			});
			assert.equal(fresh.main, "bundle.123");

			const rewritten = await writePackageJson("ios", false, {
				emitted: { main: "bundle.123" },
				uniqueBundle: 123,
			});
			assert.equal(rewritten.main, "bundle.123");
		});

		it("asks for the structured log format and stdio in iOS and visionOS debug builds only", async () => {
			assert.equal((await writePackageJson("ios", false)).logFormat, 1);
			assert.equal((await writePackageJson("visionos", false)).logFormat, 1);
			assert.isUndefined((await writePackageJson("ios", true)).logFormat);
			assert.isUndefined((await writePackageJson("visionos", true)).logFormat);
			assert.isTrue((await writePackageJson("ios", false)).forwardStdio);
			assert.isTrue((await writePackageJson("visionos", false)).forwardStdio);
			assert.isUndefined((await writePackageJson("ios", true)).forwardStdio);
			assert.isUndefined((await writePackageJson("android", false)).logFormat);
		});

		it("evaluates the config for the platform and build being prepared", async () => {
			const written = await writePackageJson("android", true, {
				readConfig: (_projectDir: string, options: any) => ({
					id: "org.example",
					runtimeOptions: {
						v8Flags: `--${options.env.platform}-${options.env.release}`,
					},
				}),
			});

			assert.equal(written.id, "org.example");
			assert.deepStrictEqual(written.android, {
				v8Flags: "--android-true",
			});
		});

		it("warns once about each runtime option set outside runtimeOptions", async () => {
			const injector = createTestInjector({ hasNativeChanges: false });
			const prepareController: PrepareController =
				injector.resolve("prepareController");
			const warnings: string[] = [];
			const readConfig = () => ({ android: { v8Flags: "--expose_gc" } });

			await writePackageJson("android", false, {
				prepareController,
				readConfig,
				warnings,
			});
			await writePackageJson("android", false, {
				prepareController,
				readConfig,
				warnings,
			});

			assert.lengthOf(warnings, 1);
			assert.include(warnings[0], "android.v8Flags -> runtimeOptions.v8Flags");
		});
	});

	describe("stopWatchers", () => {
		it("detaches the bundler handler of a paused watcher", async () => {
			const injector = createTestInjector({ hasNativeChanges: false });
			const bundlerCompilerService = injector.resolve("bundlerCompilerService");
			const attached: any[] = [];
			bundlerCompilerService.on = (_event: string, handler: any) =>
				attached.push(handler);
			bundlerCompilerService.removeListener = (_event: string, handler: any) =>
				_.pull(attached, handler);
			bundlerCompilerService.stopBundlerCompiler =
				async (): Promise<void> => {};

			const prepareController: PrepareController =
				injector.resolve("prepareController");
			await prepareController.prepare({ ...prepareData, platform: "ios" });
			assert.lengthOf(attached, 1);

			await prepareController.toggleFileWatcher();
			await prepareController.stopWatchers(projectDir, "ios");

			assert.lengthOf(attached, 0);
		});
	});

	describe("plugin hooks", () => {
		let hooksProjectDir: string;

		beforeEach(() => {
			hooksProjectDir = fs.realpathSync(
				fs.mkdtempSync(path.join(os.tmpdir(), "ns-prepare-hooks-")),
			);
		});

		afterEach(() =>
			fs.rmSync(hooksProjectDir, { recursive: true, force: true }),
		);

		const setup = (nsConfig: any, hooks = true) => {
			const injector = createTestInjector({ hasNativeChanges: false });
			const plugin = writePluginWithHooks(hooksProjectDir, "plugin", [
				{ type: "before-prepare", script: "before.js" },
			]);
			injector.resolve("options").hooks = hooks;
			injector.register("fs", new FileSystem(injector));
			injector.resolve(
				"nodeModulesDependenciesBuilder",
			).getProductionDependencies = () => [{ directory: plugin }];
			const controller: any = injector.resolve(PrepareController);
			return {
				logger: injector.resolve<LoggerStub>("logger"),
				check: () =>
					controller.checkPluginHooks({
						projectDir: hooksProjectDir,
						nsConfig,
					}),
			};
		};

		it("names the ones that don't run once", () => {
			const { check, logger } = setup({});

			check();
			check();

			assert.lengthOf(logger.warnOutput.match(/plugin: before-prepare/g), 1);
		});

		it("fails when a listed plugin isn't installed", () => {
			const config = { hooks: [{ from: "gone" }] };

			assert.throws(() => setup(config).check(), /Could not find gone/);
			assert.doesNotThrow(() => setup(config, false).check());
		});
	});

	describe("preparePlatform without watch", () => {
		_.each(["ios", "android"], (platform) => {
			it("shouldn't start the watcher when watch is false", async () => {
				const injector = createTestInjector({ hasNativeChanges: false });

				const prepareController: PrepareController =
					injector.resolve("prepareController");
				await prepareController.prepare({
					...prepareData,
					watch: false,
					platform,
				});

				assert.isTrue(isNativePrepareCalled);
				assert.isTrue(isCompileWithoutWatchCalled);
				assert.isFalse(isCompileWithWatchCalled);
				assert.isTrue(isEnsuringAppResourcesExist);
			});
		});
	});

	describe("bundler runtime minimum", () => {
		const prepareWith = async (
			requirement: IBundlerRuntimeRequirement,
			runtimeVersion: string,
		) => {
			const injector = createTestInjector({ hasNativeChanges: false });
			injector.resolve("bundlerCompilerService").getViteMinRuntimeVersion =
				() => requirement;
			injector.resolve("projectDataService").getRuntimePackage = () => ({
				name: "@nativescript/ios",
				version: runtimeVersion,
			});
			const prepareController: PrepareController =
				injector.resolve("prepareController");
			await prepareController.prepare({
				...prepareData,
				watch: false,
				platform: "ios",
			});
		};
		const vite = (minVersion: string): IBundlerRuntimeRequirement => ({
			bundlerPackageName: "@nativescript/vite",
			bundlerVersion: "2.0.0",
			minVersion,
		});

		it("prepares when the bundler declares no minimum for the platform", async () => {
			await prepareWith(null, "8.0.0");

			assert.isTrue(isCompileWithoutWatchCalled);
		});

		it("stops before bundling when the runtime is older", async () => {
			await assert.isRejected(
				prepareWith(vite("9.2.0"), "9.1.3"),
				'@nativescript/vite 2.0.0 requires @nativescript/ios 9.2.0 or newer for ios, but the project has @nativescript/ios 9.1.3 installed. Update the runtime with "npm install --save-dev @nativescript/ios@^9.2.0" and run the command again.',
			);

			assert.isFalse(isCompileWithoutWatchCalled);
			assert.isFalse(isNativePrepareCalled);
		});

		it("rejects a prerelease of an older version", async () => {
			await assert.isRejected(
				prepareWith(vite("9.2.0"), "9.1.3-next.2026-12-01-100"),
				"requires @nativescript/ios 9.2.0 or newer",
			);
		});

		it("accepts prerelease and PR builds of the minimum's version", async () => {
			await prepareWith(vite("9.2.0"), "9.2.0-next.2026-12-10-123");
			assert.isTrue(isCompileWithoutWatchCalled);

			isCompileWithoutWatchCalled = false;
			await prepareWith(vite("9.2.0"), "9.2.0-pr.625-1a2b3c4");
			assert.isTrue(isCompileWithoutWatchCalled);
		});

		it("accepts a newer runtime", async () => {
			await prepareWith(vite("9.2.0"), "9.3.1");

			assert.isTrue(isCompileWithoutWatchCalled);
		});

		it("skips the check when a version cannot be compared", async () => {
			await prepareWith(vite("9.2.0"), null);
			assert.isTrue(isCompileWithoutWatchCalled);

			isCompileWithoutWatchCalled = false;
			await prepareWith(vite("9.2.0"), "next");
			assert.isTrue(isCompileWithoutWatchCalled);

			isCompileWithoutWatchCalled = false;
			await prepareWith(vite("latest"), "9.1.0");
			assert.isTrue(isCompileWithoutWatchCalled);
		});
	});
});
