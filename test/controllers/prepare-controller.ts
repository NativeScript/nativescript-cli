import { assert } from "chai";
import * as _ from "lodash";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { PrepareController } from "../../lib/controllers/prepare-controller";
import { MobileHelper } from "../../lib/common/mobile/mobile-helper";
import { InjectorStub, TempServiceStub } from "../stubs";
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
				hmr?: boolean;
				config?: any;
				projectRoot?: string;
			} = {},
		) => {
			const injector = createTestInjector({ hasNativeChanges: false });
			let written: any;
			const prepareController: PrepareController =
				injector.resolve("prepareController");
			_.assign(prepareController, {
				$projectConfigService: {
					detectProjectConfigs: () => ({ usingNSConfig: false }),
					readConfig: () => overrides.config ?? {},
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
				<any>{
					platformNameLowerCase: platform,
					projectRoot: overrides.projectRoot ?? projectDir,
					appDestinationDirectoryPath: projectDir,
				},
				<any>{
					...prepareData,
					release,
					hmr: overrides.hmr ?? prepareData.hmr,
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

		it("lets an Xbox HMR session load modules from the dev server", async () => {
			assert.deepEqual(
				(await writePackageJson("xbox", false, { hmr: true })).security,
				{ allowRemoteModules: true },
			);
			assert.isUndefined(
				(await writePackageJson("xbox", false, { hmr: false })).security,
			);
			assert.isUndefined(
				(await writePackageJson("xbox", true, { hmr: true })).security,
			);
			assert.isUndefined(
				(await writePackageJson("windows", false, { hmr: true })).security,
			);
		});

		it("leaves remote modules to an Xbox host that marks debug builds itself", async () => {
			const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ns-xbox-"));
			try {
				fs.mkdirSync(path.join(projectRoot, "host"));
				fs.writeFileSync(
					path.join(projectRoot, "host", "NativeScriptXbox.exe"),
					Buffer.concat([Buffer.from("NSXBOX:DEBUGHOST"), Buffer.from([0])]),
				);
				assert.isUndefined(
					(await writePackageJson("xbox", false, { hmr: true, projectRoot }))
						.security,
				);
			} finally {
				fs.rmSync(projectRoot, { recursive: true, force: true });
			}
		});

		it("keeps the app's own remote module setting on Xbox", async () => {
			const security = {
				allowRemoteModules: false,
				remoteModuleAllowlist: ["https://cdn.example.test"],
			};
			assert.deepEqual(
				(
					await writePackageJson("xbox", false, {
						hmr: true,
						config: { security },
					})
				).security,
				security,
			);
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
