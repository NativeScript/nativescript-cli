import { Yok } from "../../../lib/common/yok";
import { BundlerCompilerService } from "../../../lib/services/bundler/bundler-compiler-service";
import { assert } from "chai";
import * as sinon from "sinon";
import { EventEmitter } from "events";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ErrorsStub } from "../../stubs";
import { IInjector } from "../../../lib/common/definitions/yok";
import { DevServerOriginService } from "../../../lib/contracts/internal/dev-server-origin-service";
import {
	BUNDLER_APP_RESTART_REQUESTED,
	BUNDLER_COMPILATION_COMPLETE,
	CONFIG_FILE_NAME_DISPLAY,
	PackageManagers,
} from "../../../lib/constants";

const iOSPlatformName = "ios";
const androidPlatformName = "android";
const chunkFiles = ["bundle.js", "runtime.js", "vendor.js"];

function getAllEmittedFiles(hash: string) {
	return [
		"bundle.js",
		"runtime.js",
		`bundle.${hash}.hot-update.js`,
		`${hash}.hot-update.json`,
	];
}

type FakeChildProcess = EventEmitter & {
	stdout: EventEmitter;
	stderr: EventEmitter;
	pid: number;
	exitCode: number | null;
	signalCode: string | null;
	killSignals: string[];
	kill(signal?: string): boolean;
};

function fakeChildProcess(pid: number): FakeChildProcess {
	const childProcess = new EventEmitter() as FakeChildProcess;
	childProcess.stdout = new EventEmitter();
	childProcess.stderr = new EventEmitter();
	childProcess.pid = pid;
	childProcess.exitCode = null;
	childProcess.signalCode = null;
	childProcess.killSignals = [];
	childProcess.kill = (signal?: string) => {
		childProcess.killSignals.push(signal);
		return true;
	};

	return childProcess;
}

const flush = async (): Promise<void> => {
	for (let i = 0; i < 5; i++) {
		await new Promise((resolve) => setImmediate(resolve));
	}
};

function createTestInjector(
	packageManager: PackageManagers = PackageManagers.npm,
): IInjector {
	const testInjector = new Yok();
	testInjector.register("packageManager", {
		getPackageManagerName: async () => packageManager,
	});
	testInjector.register("bundlerCompilerService", BundlerCompilerService);
	testInjector.register("childProcess", {});
	testInjector.register("hooksService", {});
	testInjector.register("hostInfo", {});
	testInjector.register("options", {});
	testInjector.register("logger", {
		info: () => ({}),
		trace: () => ({}),
		warn: () => ({}),
	});
	testInjector.register("errors", ErrorsStub);
	testInjector.register("packageInstallationManager", {});
	testInjector.register("mobileHelper", {});
	testInjector.register("cleanupService", {
		addKillProcess: async () => ({}),
		removeKillProcess: async () => ({}),
	});
	testInjector.register("projectConfigService", {
		getValue: (key: string, defaultValue?: string) => defaultValue,
		getConfigEnv: (projectDir: string) => ({
			release: false,
			env: {},
			projectDir,
		}),
	});
	testInjector.register("fs", {
		exists: (filePath: string) => true,
	});
	testInjector.register("viteHmrPortService", {
		getPort: async () => 5173,
	});
	testInjector.register({
		provide: DevServerOriginService,
		useValue: { getToken: (): string => "token" },
	});

	return testInjector;
}

describe("BundlerCompilerService", () => {
	let testInjector: IInjector = null;
	let bundlerCompilerService: BundlerCompilerService = null;

	beforeEach(() => {
		testInjector = createTestInjector();
		bundlerCompilerService = testInjector.resolve(BundlerCompilerService);
	});

	describe("shouldUsePreserveSymlinksOption", () => {
		it("should preserve symlinks for npm", async () => {
			const result = await (<any>(
				bundlerCompilerService
			)).shouldUsePreserveSymlinksOption();

			assert.isTrue(result);
		});

		for (const packageManager of [PackageManagers.pnpm, PackageManagers.bun]) {
			it(`should not preserve symlinks for ${packageManager}`, async () => {
				testInjector = createTestInjector(packageManager);
				bundlerCompilerService = testInjector.resolve(BundlerCompilerService);

				const result = await (<any>(
					bundlerCompilerService
				)).shouldUsePreserveSymlinksOption();

				assert.isFalse(result);
			});
		}
	});

	describe("getUpdatedEmittedFiles", () => {
		// backwards compatibility with old versions of nativescript-dev-webpack
		it("should return only hot updates when nextHash is not provided", async () => {
			const result = bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash1"),
				chunkFiles,
				null,
				iOSPlatformName,
			);
			const expectedEmittedFiles = [
				"bundle.hash1.hot-update.js",
				"hash1.hot-update.json",
			];

			assert.deepStrictEqual(result.emittedFiles, expectedEmittedFiles);
		});
		// 2 successful bundler compilations
		it("should return only hot updates when nextHash is provided", async () => {
			bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash1"),
				chunkFiles,
				"hash2",
				iOSPlatformName,
			);
			const result = bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash2"),
				chunkFiles,
				"hash3",
				iOSPlatformName,
			);

			assert.deepStrictEqual(result.emittedFiles, [
				"bundle.hash2.hot-update.js",
				"hash2.hot-update.json",
			]);
		});
		// 1 successful bundler compilation, n compilations with no emitted files
		it("should return all files when there is a bundler compilation with no emitted files", () => {
			bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash1"),
				chunkFiles,
				"hash2",
				iOSPlatformName,
			);
			const result = bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash4"),
				chunkFiles,
				"hash5",
				iOSPlatformName,
			);

			assert.deepStrictEqual(result.emittedFiles, [
				"bundle.js",
				"runtime.js",
				"bundle.hash4.hot-update.js",
				"hash4.hot-update.json",
			]);
		});
		// 1 successful bundler compilation, n compilations with no emitted files, 1 successful bundler compilation
		it("should return only hot updates after fixing the compilation error", () => {
			bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash1"),
				chunkFiles,
				"hash2",
				iOSPlatformName,
			);
			bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash5"),
				chunkFiles,
				"hash6",
				iOSPlatformName,
			);
			const result = bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash6"),
				chunkFiles,
				"hash7",
				iOSPlatformName,
			);

			assert.deepStrictEqual(result.emittedFiles, [
				"bundle.hash6.hot-update.js",
				"hash6.hot-update.json",
			]);
		});
		// 1 bundler compilation with no emitted files
		it("should return all files when first compilation on livesync change is not successful", () => {
			(<any>bundlerCompilerService).expectedHashes = {
				ios: "hash1",
			};
			const result = bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash1"),
				chunkFiles,
				"hash2",
				iOSPlatformName,
			);

			assert.deepStrictEqual(result.emittedFiles, [
				"bundle.hash1.hot-update.js",
				"hash1.hot-update.json",
			]);
		});
		it("should return correct hashes when there are more than one platform", () => {
			bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash1"),
				chunkFiles,
				"hash2",
				iOSPlatformName,
			);
			bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash3"),
				chunkFiles,
				"hash4",
				androidPlatformName,
			);

			bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash2"),
				chunkFiles,
				"hash5",
				iOSPlatformName,
			);
			bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash4"),
				chunkFiles,
				"hash6",
				androidPlatformName,
			);

			const iOSResult = bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash5"),
				chunkFiles,
				"hash7",
				iOSPlatformName,
			);
			assert.deepStrictEqual(iOSResult.emittedFiles, [
				"bundle.hash5.hot-update.js",
				"hash5.hot-update.json",
			]);

			const androidResult = bundlerCompilerService.getUpdatedEmittedFiles(
				getAllEmittedFiles("hash6"),
				chunkFiles,
				"hash8",
				androidPlatformName,
			);
			assert.deepStrictEqual(androidResult.emittedFiles, [
				"bundle.hash6.hot-update.js",
				"hash6.hot-update.json",
			]);
		});
	});

	describe("getViteDistOutputPath", () => {
		it("stages each platform in its own directory when NS_VITE_DIST_DIR is unset", () => {
			const previous = process.env.NS_VITE_DIST_DIR;
			try {
				delete process.env.NS_VITE_DIST_DIR;
				assert.strictEqual(
					(<any>bundlerCompilerService).getViteDistOutputPath(
						"/project",
						"ios",
					),
					path.join("/project", ".ns-vite-build", "ios"),
				);
				assert.strictEqual(
					(<any>bundlerCompilerService).getViteDistOutputPath(
						"/project",
						"android",
					),
					path.join("/project", ".ns-vite-build", "android"),
				);
			} finally {
				if (previous === undefined) {
					delete process.env.NS_VITE_DIST_DIR;
				} else {
					process.env.NS_VITE_DIST_DIR = previous;
				}
			}
		});

		it("uses NS_VITE_DIST_DIR verbatim when set", () => {
			const previous = process.env.NS_VITE_DIST_DIR;
			try {
				process.env.NS_VITE_DIST_DIR = "custom-dist";
				assert.strictEqual(
					(<any>bundlerCompilerService).getViteDistOutputPath(
						"/project",
						"ios",
					),
					path.join("/project", "custom-dist"),
				);
			} finally {
				if (previous === undefined) {
					delete process.env.NS_VITE_DIST_DIR;
				} else {
					process.env.NS_VITE_DIST_DIR = previous;
				}
			}
		});
	});

	describe("getViteChildEnv", () => {
		let previous: string;
		beforeEach(() => {
			previous = process.env.NS_VITE_DIST_DIR;
			delete process.env.NS_VITE_DIST_DIR;
			(<any>bundlerCompilerService).getBundler = () => "vite";
			testInjector.resolve("viteHmrPortService").getPort = async (
				platform: string,
			) => (platform === "ios" ? 5173 : 5174);
		});
		afterEach(() => {
			if (previous === undefined) {
				delete process.env.NS_VITE_DIST_DIR;
			} else {
				process.env.NS_VITE_DIST_DIR = previous;
			}
		});

		it("hands HMR sessions the platform's staging dir and resolved port", async () => {
			assert.deepEqual(
				await (<any>bundlerCompilerService).getViteChildEnv("android", {
					watch: true,
					hmr: true,
				}),
				{ NS_VITE_DIST_DIR: ".ns-vite-build/android", NS_HMR_PORT: "5174" },
			);
		});

		it("does not resolve a port for builds that run no dev server", async () => {
			assert.deepEqual(
				await (<any>bundlerCompilerService).getViteChildEnv("ios", {
					watch: true,
					hmr: false,
				}),
				{ NS_VITE_DIST_DIR: ".ns-vite-build/ios" },
			);
			assert.deepEqual(
				await (<any>bundlerCompilerService).getViteChildEnv("ios", {
					watch: true,
					hmr: true,
					release: true,
				}),
				{ NS_VITE_DIST_DIR: ".ns-vite-build/ios" },
			);
		});

		describe("when the devices read dev-server.json", () => {
			let projectDir: string;
			beforeEach(() => {
				projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-vite-dsf-"));
				const dir = path.join(
					projectDir,
					"node_modules",
					"@nativescript",
					"vite",
				);
				fs.mkdirSync(dir, { recursive: true });
				fs.writeFileSync(
					path.join(dir, "package.json"),
					JSON.stringify({
						name: "@nativescript/vite",
						nativescriptCli: { devServerFile: ["ios"] },
					}),
				);
				testInjector.resolve("fs").readJson = (file: string) =>
					JSON.parse(fs.readFileSync(file, "utf8"));
				testInjector.get(DevServerOriginService).getToken = (
					platform: string,
				) => `token-${platform}`;
			});
			afterEach(() => {
				fs.rmSync(projectDir, { recursive: true, force: true });
			});

			it("hands the dev server the platform's token", async () => {
				assert.deepEqual(
					await (<any>bundlerCompilerService).getViteChildEnv(
						"ios",
						{ watch: true, hmr: true },
						{ projectDir },
					),
					{
						NS_VITE_DIST_DIR: ".ns-vite-build/ios",
						NS_HMR_PORT: "5173",
						NS_HMR_TOKEN: "token-ios",
					},
				);
			});

			it("hands over the token in single-process mode too", async () => {
				fs.writeFileSync(
					path.join(
						projectDir,
						"node_modules",
						"@nativescript",
						"vite",
						"package.json",
					),
					JSON.stringify({
						name: "@nativescript/vite",
						nativescriptCli: {
							singleProcessDev: ["ios"],
							devServerFile: ["ios"],
						},
					}),
				);
				assert.equal(
					(
						await (<any>bundlerCompilerService).getViteChildEnv(
							"ios",
							{ watch: true, hmr: true },
							{ projectDir },
						)
					).NS_HMR_TOKEN,
					"token-ios",
				);
			});

			it("passes no token for a platform the package does not list", async () => {
				assert.notProperty(
					await (<any>bundlerCompilerService).getViteChildEnv(
						"android",
						{ watch: true, hmr: true },
						{ projectDir },
					),
					"NS_HMR_TOKEN",
				);
			});

			it("passes no token to a build that runs no dev server", async () => {
				assert.notProperty(
					await (<any>bundlerCompilerService).getViteChildEnv(
						"ios",
						{ watch: true, hmr: true, release: true },
						{ projectDir },
					),
					"NS_HMR_TOKEN",
				);
			});
		});
	});

	describe("startViteDevServer", () => {
		const env = [
			"NS_COMMAND_SHORTCUTS",
			"NS_KEY_SHORTCUTS",
			"NS_HTTPS",
			"NS_HTTPS_CERT",
		];
		let savedEnv: { [key: string]: string };
		let originalStdin: PropertyDescriptor;
		let spawned: { [key: string]: any }[];

		const useStdin = (isTTY: boolean): void => {
			Object.defineProperty(process, "stdin", {
				value: { isTTY, setRawMode: (): void => undefined },
				configurable: true,
			});
		};

		const devServerStdin = async (): Promise<string> => {
			await (<any>bundlerCompilerService).startViteDevServer(
				{ platformNameLowerCase: "ios" },
				{
					projectDir: "/project",
					bundlerConfigPath: "/project/vite.config.ts",
				},
				{ watch: true, hmr: true },
			);
			assert.lengthOf(spawned, 1);

			return spawned[0].stdio[0];
		};

		beforeEach(() => {
			savedEnv = {};
			for (const name of env) {
				savedEnv[name] = process.env[name];
				delete process.env[name];
			}
			originalStdin = Object.getOwnPropertyDescriptor(process, "stdin");

			spawned = [];
			testInjector.resolve("childProcess").spawn = (
				_command: string,
				_args: string[],
				options: { [key: string]: any },
			) => {
				spawned.push(options);
				return fakeChildProcess(321);
			};
			const service = <any>bundlerCompilerService;
			service.getBundler = () => "vite";
			service.buildEnvData = () => ({});
			service.buildEnvCommandLineParams = async (): Promise<string[]> => [];
			service.getBundlerExecutablePath = () => "/project/vite.js";
			service.waitForPort = async () => true;
		});

		afterEach(() => {
			Object.defineProperty(process, "stdin", originalStdin);
			for (const name of env) {
				if (savedEnv[name] === undefined) {
					delete process.env[name];
				} else {
					process.env[name] = savedEnv[name];
				}
			}
		});

		it("keeps the dev server off the terminal the CLI's shortcuts read", async () => {
			process.env.NS_COMMAND_SHORTCUTS = "1";
			process.env.NS_KEY_SHORTCUTS = "true";
			useStdin(true);

			assert.equal(await devServerStdin(), "ignore");
		});

		it("hands the dev server the terminal while the CLI's shortcuts are off", async () => {
			useStdin(true);

			assert.equal(await devServerStdin(), "inherit");
		});

		it("hands the dev server its stdin when the CLI has no terminal to read", async () => {
			process.env.NS_COMMAND_SHORTCUTS = "1";
			process.env.NS_KEY_SHORTCUTS = "true";
			useStdin(false);

			assert.equal(await devServerStdin(), "inherit");
		});

		it("registers the dev server for log source maps while it runs", async () => {
			testInjector = createTestInjector();
			const devServers: [number, unknown][] = [];
			testInjector.register("logSourceMapService", {
				setDevServer: (port: number, server: unknown) =>
					devServers.push([port, server]),
			});
			const child = fakeChildProcess(321);
			testInjector.resolve("childProcess").spawn = () => child;
			const service = <any>testInjector.resolve(BundlerCompilerService);
			service.getBundler = () => "vite";
			service.buildEnvData = () => ({});
			service.buildEnvCommandLineParams = async (): Promise<string[]> => [];
			service.getBundlerExecutablePath = () => "/project/vite.js";
			service.waitForPort = async () => true;
			useStdin(false);

			await service.startViteDevServer(
				{ platformNameLowerCase: "ios" },
				{
					projectDir: "/project",
					bundlerConfigPath: "/project/vite.config.ts",
				},
				{ watch: true, hmr: true },
			);
			assert.deepEqual(devServers, [
				[5173, { https: false, root: "/project" }],
			]);

			child.emit("exit", 0);
			assert.deepEqual(devServers[1], [5173, null]);
		});

		it("registers an https dev server with the certificate it serves", async () => {
			process.env.NS_HTTPS = "1";
			process.env.NS_HTTPS_CERT = "certs/dev.pem";
			testInjector = createTestInjector();
			const devServers: unknown[] = [];
			testInjector.register("logSourceMapService", {
				setDevServer: (_port: number, server: unknown) =>
					devServers.push(server),
			});
			testInjector.resolve("childProcess").spawn = () => fakeChildProcess(321);
			const service = <any>testInjector.resolve(BundlerCompilerService);
			service.getBundler = () => "vite";
			service.buildEnvData = () => ({});
			service.buildEnvCommandLineParams = async (): Promise<string[]> => [];
			service.getBundlerExecutablePath = () => "/project/vite.js";
			service.waitForPort = async () => true;
			useStdin(false);

			await service.startViteDevServer(
				{ platformNameLowerCase: "ios" },
				{
					projectDir: "/project",
					bundlerConfigPath: "/project/vite.config.ts",
				},
				{ watch: true, hmr: true },
			);
			assert.deepEqual(devServers, [
				{
					https: true,
					root: "/project",
					certPath: path.resolve("/project", "certs/dev.pem"),
				},
			]);
		});

		it("evaluates the dev server's config for the platform it serves", async () => {
			useStdin(false);
			await devServerStdin();

			const configEnv = JSON.parse(spawned[0].env.NATIVESCRIPT_CONFIG_ENV);
			assert.equal(configEnv.platform, "ios");
			assert.isFalse(configEnv.release);
		});
	});

	describe("compileWithWatch", () => {
		it("fails when the value set for bundlerConfigPath is not existant file", async () => {
			const bundlerConfigPath = "some path.js";
			testInjector.resolve("fs").exists = (filePath: string) =>
				filePath !== bundlerConfigPath;
			await assert.isRejected(
				bundlerCompilerService.compileWithWatch(
					<any>{ platformNameLowerCase: "android" },
					<any>{ bundlerConfigPath: bundlerConfigPath },
					<any>{},
				),
				`The bundler configuration file ${bundlerConfigPath} does not exist. Ensure the file exists, or update the path in ${CONFIG_FILE_NAME_DISPLAY}`,
			);
		});

		it("does not emit a live sync event for the initial Vite watch build", async () => {
			const platformData = <any>{
				platformNameLowerCase: "ios",
				appDestinationDirectoryPath: "/platform/app",
			};
			const projectData = <any>{
				projectDir: "/project",
				bundler: "vite",
				bundlerConfigPath: "/project/vite.config.ts",
			};
			const prepareData = <any>{ hmr: false };
			const childProcess = new EventEmitter() as EventEmitter & {
				stdout: EventEmitter;
				stderr: EventEmitter;
				pid: number;
			};

			childProcess.stdout = new EventEmitter();
			childProcess.stderr = new EventEmitter();
			childProcess.pid = 123;

			testInjector.resolve("options").hostProjectModuleName = "app";
			(<any>bundlerCompilerService).getBundler = () => "vite";
			(<any>bundlerCompilerService).startBundleProcess = async () =>
				childProcess;
			(<any>bundlerCompilerService).copyViteBundleToNative = () => ({});

			const emittedEvents: any[] = [];
			bundlerCompilerService.on(BUNDLER_COMPILATION_COMPLETE, (data) => {
				emittedEvents.push(data);
			});

			const compilePromise = bundlerCompilerService.compileWithWatch(
				platformData,
				projectData,
				prepareData,
			);
			await new Promise((resolve) => setImmediate(resolve));

			childProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				buildType: "initial",
				hash: "hash-1",
				isHMR: false,
			});

			await compilePromise;
			assert.lengthOf(emittedEvents, 0);

			childProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				buildType: "incremental",
				hash: "hash-2",
				isHMR: false,
			});

			assert.lengthOf(emittedEvents, 1);
			assert.deepStrictEqual(emittedEvents[0], {
				files: ["/platform/app/app/bundle.mjs"],
				hasOnlyHotUpdateFiles: false,
				hmrData: {
					hash: "hash-2",
					fallbackFiles: [],
				},
				platform: "ios",
			});
		});

		it("deletes the files of a vite build watcher's sync-files message without a restart, and only after the initial build", async () => {
			const childProcess = fakeChildProcess(78);
			const removals: any[][] = [];
			const syncEvents: any[] = [];
			testInjector.resolve("options").hostProjectModuleName = "app";
			const service = <any>bundlerCompilerService;
			service.getBundler = () => "vite";
			service.startBundleProcess = async () => childProcess;
			service.copyViteBundleToNative = (): string[] => [];
			service.removeViteFilesFromNative = (...args: any[]) =>
				removals.push(args);
			bundlerCompilerService.on(BUNDLER_COMPILATION_COMPLETE, (data) =>
				syncEvents.push(data),
			);
			const syncFiles = {
				type: "nativescript:sync-files",
				files: <string[]>[],
				removedFiles: ["lazy-1.mjs"],
			};

			const compilation = bundlerCompilerService.compileWithWatch(
				<any>{
					platformNameLowerCase: "ios",
					appDestinationDirectoryPath: "/platform/app",
				},
				<any>{ projectDir: "/project", bundler: "vite" },
				<any>{ hmr: false },
			);
			await flush();
			childProcess.emit("message", syncFiles);
			assert.deepStrictEqual(removals, []);

			childProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				buildType: "initial",
			});
			await compilation;
			removals.length = 0;

			childProcess.emit("message", syncFiles);

			assert.deepStrictEqual(removals, [["/platform/app/app", ["lazy-1.mjs"]]]);
			assert.lengthOf(syncEvents, 1);
			assert.isTrue(syncEvents[0].syncOnly);
			assert.deepStrictEqual(syncEvents[0].files, []);
			assert.deepStrictEqual(syncEvents[0].removedFiles, [
				"/platform/app/app/lazy-1.mjs",
			]);
		});

		describe("Vite watch build status", () => {
			const initialStatus =
				"The Vite build failed, so the app was not built or launched. Fix the errors and save; the run continues on the next clean build. Changes to .d.ts or tsconfig files may need a restart.";
			const incrementalStatus =
				"The Vite rebuild failed; the app keeps the last good build. Fix the errors and save.";
			const platformData = <any>{
				platformNameLowerCase: "ios",
				appDestinationDirectoryPath: "/platform/app",
			};
			const projectData = <any>{
				projectDir: "/project",
				bundler: "vite",
				bundlerConfigPath: "/project/vite.config.ts",
			};
			const ciEnvKeys = ["CI", "JENKINS_HOME"];
			let savedCiEnv: Record<string, string | undefined>;
			let childProcess: FakeChildProcess;
			let logs: { level: string; message: string }[];
			let settled: string;

			const buildError = (
				buildType: "initial" | "incremental",
				message = "src/app.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
			) => ({ type: "nativescript:build-error", buildType, message });

			const compile = (bundler = "vite") => {
				(<any>bundlerCompilerService).getBundler = () => bundler;
				const compilation = bundlerCompilerService.compileWithWatch(
					platformData,
					{ ...projectData, bundler },
					<any>{ hmr: false },
				);
				compilation.then(
					() => (settled = "resolved"),
					() => (settled = "rejected"),
				);
				return compilation;
			};

			const logsAt = (level: string) =>
				logs.filter((l) => l.level === level).map((l) => l.message);

			beforeEach(() => {
				savedCiEnv = {};
				for (const key of ciEnvKeys) {
					savedCiEnv[key] = process.env[key];
					delete process.env[key];
				}

				logs = [];
				settled = null;
				const logger = testInjector.resolve("logger");
				for (const level of ["info", "warn", "error"]) {
					logger[level] = (message: string) => logs.push({ level, message });
				}

				childProcess = fakeChildProcess(77);
				testInjector.resolve("options").hostProjectModuleName = "app";
				(<any>bundlerCompilerService).copyViteBundleToNative = () => ({});
				(<any>bundlerCompilerService).startBundleProcess = async () => {
					(<any>bundlerCompilerService).bundlerProcesses.ios = childProcess;
					return childProcess;
				};
			});

			afterEach(() => {
				for (const key of ciEnvKeys) {
					if (savedCiEnv[key] === undefined) {
						delete process.env[key];
					} else {
						process.env[key] = savedCiEnv[key];
					}
				}
			});

			it("logs the error and says the app was not launched", async () => {
				compile();
				await flush();

				childProcess.emit("message", buildError("initial"));
				await flush();

				assert.deepStrictEqual(logsAt("error"), [
					"src/app.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
				]);
				assert.deepStrictEqual(logsAt("warn"), [initialStatus]);
				assert.isNull(settled);
				assert.deepStrictEqual(childProcess.killSignals, []);
			});

			it("continues the run on the next clean build", async () => {
				const compilation = compile();
				await flush();

				childProcess.emit("message", buildError("initial"));
				childProcess.emit("message", buildError("incremental"));
				childProcess.emit("message", {
					emittedFiles: ["bundle.mjs"],
					buildType: "incremental",
					hash: "hash-1",
				});

				assert.strictEqual(await compilation, <any>childProcess);
				assert.deepStrictEqual(logsAt("warn"), [initialStatus, initialStatus]);
			});

			it("says the app keeps the last good build when a rebuild fails", async () => {
				const compilation = compile();
				await flush();
				childProcess.emit("message", {
					emittedFiles: ["bundle.mjs"],
					buildType: "initial",
					hash: "hash-1",
				});
				await compilation;

				childProcess.emit("message", buildError("incremental"));

				assert.lengthOf(logsAt("error"), 1);
				assert.deepStrictEqual(logsAt("warn"), [incrementalStatus]);
			});

			it("logs only the status when the message carries no text", async () => {
				compile();
				await flush();

				childProcess.emit("message", buildError("initial", ""));
				await flush();

				assert.deepStrictEqual(logsAt("error"), []);
				assert.deepStrictEqual(logsAt("warn"), [initialStatus]);
			});

			it("fails the run and stops the watcher on CI", async () => {
				process.env.CI = "true";
				const compilation = compile();
				await flush();

				childProcess.emit("message", buildError("initial"));
				await flush();
				assert.deepStrictEqual(childProcess.killSignals, ["SIGINT"]);
				childProcess.emit("close", 0);
				await flush();

				await assert.isRejected(
					compilation,
					"The Vite build failed, so the app was not built or launched.",
				);
				assert.lengthOf(logsAt("error"), 1);
				assert.deepStrictEqual(logsAt("warn"), []);
				assert.isUndefined((<any>bundlerCompilerService).bundlerProcesses.ios);
			});

			it("is ignored for webpack", async () => {
				compile("webpack");
				await flush();

				childProcess.emit("message", buildError("initial"));
				await flush();

				assert.deepStrictEqual(logs, []);
				assert.isNull(settled);
			});

			describe("first build notice", () => {
				const notice = "Still waiting for the first Vite build...";
				let clock: sinon.SinonFakeTimers;

				// setImmediate stays real so flush() can drain the compile's setup.
				beforeEach(() => {
					clock = sinon.useFakeTimers({
						toFake: ["setTimeout", "clearTimeout"],
					});
				});

				afterEach(() => {
					clock.restore();
				});

				it("says once that the first build is still running", async () => {
					compile();
					await flush();

					clock.tick(59_999);
					assert.deepStrictEqual(logsAt("info"), []);
					clock.tick(1);
					assert.deepStrictEqual(logsAt("info"), [notice]);
					clock.tick(60_000);
					assert.deepStrictEqual(logsAt("info"), [notice]);
				});

				it("does not say the first build is still running after it failed", async () => {
					compile();
					await flush();

					childProcess.emit("message", buildError("initial"));
					await flush();
					clock.tick(60_000);

					assert.deepStrictEqual(logsAt("info"), []);
				});
			});
		});
	});

	describe("copyViteBundleToNative", () => {
		it("copies the other files when one fails, and returns the failed one", () => {
			const copied: string[] = [];
			const fs = testInjector.resolve("fs");
			fs.exists = () => true;
			fs.createDirectory = () => {};
			fs.copyFile = (source: string) => {
				if (source.endsWith("a.mjs")) {
					throw new Error("EBUSY");
				}
				copied.push(source);
			};

			const uncopied = (<any>bundlerCompilerService).copyViteBundleToNative(
				"/output",
				"/native",
				["a.mjs", "b.mjs"],
			);

			assert.deepStrictEqual(uncopied, ["a.mjs"]);
			assert.deepStrictEqual(copied, [path.join("/output", "b.mjs")]);
		});
	});

	describe("compileWithoutWatch", () => {
		it("copies a successful Vite build to the native app", async () => {
			const previous = process.env.NS_VITE_DIST_DIR;
			delete process.env.NS_VITE_DIST_DIR;
			try {
				const childProcess = Object.assign(new EventEmitter(), { pid: 1234 });
				const copies: Array<{
					distOutput: string;
					destDir: string;
					failOnError: boolean;
				}> = [];
				testInjector.resolve("options").hostProjectModuleName = "app";
				(<any>bundlerCompilerService).getBundler = () => "vite";
				(<any>bundlerCompilerService).startBundleProcess = async () =>
					childProcess;
				(<any>bundlerCompilerService).copyViteBundleToNative = (
					distOutput: string,
					destDir: string,
					_specificFiles: string[],
					failOnError: boolean,
				) => {
					copies.push({ distOutput, destDir, failOnError });
				};

				const compilation = bundlerCompilerService.compileWithoutWatch(
					<any>{
						platformNameLowerCase: "android",
						appDestinationDirectoryPath: "/project/platforms/android",
					},
					<any>{ projectDir: "/project" },
					<any>{},
				);
				setImmediate(() => childProcess.emit("close", 0));
				await compilation;

				assert.deepEqual(copies, [
					{
						distOutput: path.join("/project", ".ns-vite-build", "android"),
						destDir: path.join("/project/platforms/android", "app"),
						failOnError: true,
					},
				]);
			} finally {
				if (previous === undefined) {
					delete process.env.NS_VITE_DIST_DIR;
				} else {
					process.env.NS_VITE_DIST_DIR = previous;
				}
			}
		});

		it("fails when a successful Vite build cannot be copied", async () => {
			const childProcess = Object.assign(new EventEmitter(), { pid: 1234 });
			testInjector.resolve("options").hostProjectModuleName = "app";
			(<any>bundlerCompilerService).getBundler = () => "vite";
			(<any>bundlerCompilerService).startBundleProcess = async () =>
				childProcess;
			(<any>bundlerCompilerService).copyViteBundleToNative = () => {
				throw new Error("copy failed");
			};

			const compilation = bundlerCompilerService.compileWithoutWatch(
				<any>{
					platformNameLowerCase: "ios",
					appDestinationDirectoryPath: "/project/platforms/ios",
				},
				<any>{ projectDir: "/project" },
				<any>{},
			);
			setImmediate(() => childProcess.emit("close", 0));

			await assert.isRejected(compilation, "copy failed");
		});

		it("fails when the value set for bundlerConfigPath is not existant file", async () => {
			const bundlerConfigPath = "some path.js";
			testInjector.resolve("fs").exists = (filePath: string) =>
				filePath !== bundlerConfigPath;
			await assert.isRejected(
				bundlerCompilerService.compileWithoutWatch(
					<any>{ platformNameLowerCase: "android" },
					<any>{ bundlerConfigPath: bundlerConfigPath },
					<any>{},
				),
				`The bundler configuration file ${bundlerConfigPath} does not exist. Ensure the file exists, or update the path in ${CONFIG_FILE_NAME_DISPLAY}`,
			);
		});
	});

	describe("vite dev server", () => {
		const platformData = <any>{
			platformNameLowerCase: "ios",
			appDestinationDirectoryPath: "/platform/app",
		};
		const projectData = <any>{
			projectDir: "/project",
			bundler: "vite",
			bundlerConfigPath: "/project/vite.config.ts",
		};
		const prepareData = <any>{ watch: true, hmr: true };

		let serveProcess: FakeChildProcess = null;
		let spawnOptions: any = null;
		let restartRequests: IBundlerAppRestartRequest[] = null;

		const waitForDebounce = () =>
			new Promise((resolve) => setTimeout(resolve, 20));

		beforeEach(async () => {
			serveProcess = fakeChildProcess(456);
			spawnOptions = null;
			restartRequests = [];

			const service = <any>bundlerCompilerService;
			service.getBundler = () => "vite";
			service.getBundlerExecutablePath = () => "/project/vite.js";
			service.buildEnvData = () => ({});
			service.buildEnvCommandLineParams = async (): Promise<string[]> => [];
			service.waitForPort = async () => true;
			service.appRestartDebounceMs = 5;
			testInjector.resolve("childProcess").spawn = (
				_command: string,
				_args: string[],
				options: any,
			) => {
				spawnOptions = options;
				return serveProcess;
			};
			bundlerCompilerService.on(BUNDLER_APP_RESTART_REQUESTED, (request) =>
				restartRequests.push(request),
			);

			await service.startViteDevServer(platformData, projectData, prepareData);
		});

		it("opens an IPC channel and keeps the output inherited", () => {
			assert.deepStrictEqual(spawnOptions.stdio.slice(1), [
				"inherit",
				"inherit",
				"ipc",
			]);
		});

		it("asks for an app restart when the dev server requests one", async () => {
			serveProcess.emit("message", {
				type: "nativescript:restart",
				reason: "vite.config.ts changed",
			});
			await waitForDebounce();

			assert.deepStrictEqual(restartRequests, [
				{
					projectDir: "/project",
					platform: "ios",
					reason: "vite.config.ts changed",
				},
			]);
		});

		it("collapses requests that arrive close together into one", async () => {
			serveProcess.emit("message", {
				type: "nativescript:restart",
				reason: "a.ts changed",
			});
			serveProcess.emit("message", {
				type: "nativescript:restart",
				reason: "b.ts changed",
			});
			serveProcess.emit("message", {
				type: "nativescript:restart",
				reason: "a.ts changed",
			});
			await waitForDebounce();

			assert.deepStrictEqual(restartRequests, [
				{
					projectDir: "/project",
					platform: "ios",
					reason: "a.ts changed; b.ts changed",
				},
			]);
		});

		it("ignores messages it does not know", async () => {
			serveProcess.emit("message", "nativescript:restart");
			serveProcess.emit("message", null);
			serveProcess.emit("message", { type: "nativescript:something-else" });
			serveProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				hash: "hash-1",
				isHMR: false,
				buildType: "incremental",
			});
			await waitForDebounce();

			assert.lengthOf(restartRequests, 0);
		});

		it("drops a pending request when the dev server is stopped", async () => {
			serveProcess.emit("message", {
				type: "nativescript:restart",
				reason: "a.ts changed",
			});
			serveProcess.exitCode = 0;
			await bundlerCompilerService.stopBundlerCompiler("ios");
			await waitForDebounce();

			assert.lengthOf(restartRequests, 0);
		});
	});

	describe("vite single-process dev server", () => {
		const platformData = <any>{
			platformNameLowerCase: "ios",
			appDestinationDirectoryPath: "/platform/app",
		};
		const projectData = <any>{
			projectDir: "/project",
			bundler: "vite",
			bundlerConfigPath: "/project/vite.config.ts",
		};

		let serveProcess: FakeChildProcess = null;
		let spawnOptions: any = null;
		let copies: any[][] = null;
		let removals: any[][] = null;
		let uncopied: string[] = null;
		let syncEvents: any[] = null;
		let buildProcessStarted = false;

		beforeEach(() => {
			serveProcess = fakeChildProcess(789);
			spawnOptions = null;
			copies = [];
			removals = [];
			syncEvents = [];
			buildProcessStarted = false;

			testInjector.resolve("options").hostProjectModuleName = "app";
			const service = <any>bundlerCompilerService;
			service.getBundler = () => "vite";
			service.getBundlerExecutablePath = () => "/project/vite.js";
			service.buildEnvData = () => ({});
			service.buildEnvCommandLineParams = async (): Promise<string[]> => [];
			service.supportsViteSingleProcess = () => true;
			service.startBundleProcess = async () => {
				buildProcessStarted = true;
				return fakeChildProcess(1);
			};
			uncopied = [];
			service.copyViteBundleToNative = (...args: any[]) => {
				copies.push(args);
				return uncopied;
			};
			service.removeViteFilesFromNative = (...args: any[]) =>
				removals.push(args);
			testInjector.resolve("childProcess").spawn = (
				_command: string,
				_args: string[],
				options: any,
			) => {
				spawnOptions = options;
				return serveProcess;
			};
			bundlerCompilerService.on(BUNDLER_COMPILATION_COMPLETE, (data) =>
				syncEvents.push(data),
			);
		});

		const compile = (prepareData: any = { hmr: true }) =>
			bundlerCompilerService.compileWithWatch(
				platformData,
				projectData,
				prepareData,
			);

		it("runs vite serve alone and starts the app on its first build message", async () => {
			const compiling = compile();
			await flush();

			assert.isFalse(buildProcessStarted);
			assert.strictEqual(spawnOptions.env.NS_VITE_SINGLE_PROCESS, "1");
			assert.strictEqual(
				(<any>bundlerCompilerService).bundlerProcesses.ios,
				serveProcess,
			);

			serveProcess.emit("message", {
				emittedFiles: ["bundle.mjs", "package.json", "assets/logo.png"],
				chunkFiles: [],
				hash: "1",
				isHMR: false,
				buildType: "initial",
			});

			assert.strictEqual(await compiling, serveProcess);
			assert.deepStrictEqual(copies, [
				["/project/.ns-vite-build/ios", "/platform/app/app"],
			]);
			assert.lengthOf(syncEvents, 0);
		});

		it("syncs the files of later messages and only removes a removed file", async () => {
			const compiling = compile();
			await flush();
			serveProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				buildType: "initial",
			});
			await compiling;
			copies = [];
			removals = [];

			serveProcess.emit("message", {
				emittedFiles: ["assets/logo.png"],
				hash: "2",
				isHMR: false,
				buildType: "incremental",
			});
			serveProcess.emit("message", {
				emittedFiles: [],
				removedFiles: ["assets/old.png"],
				hash: "3",
				isHMR: false,
				buildType: "incremental",
			});

			assert.deepStrictEqual(copies, [
				[
					"/project/.ns-vite-build/ios",
					"/platform/app/app",
					["assets/logo.png"],
				],
				["/project/.ns-vite-build/ios", "/platform/app/app", []],
			]);
			assert.deepStrictEqual(removals, [
				["/platform/app/app", []],
				["/platform/app/app", ["assets/old.png"]],
			]);
			assert.deepStrictEqual(syncEvents, [
				{
					files: ["/platform/app/app/assets/logo.png"],
					hasOnlyHotUpdateFiles: false,
					hmrData: { hash: "2", fallbackFiles: [] },
					platform: "ios",
				},
			]);
		});

		it("copies the files of a sync-files message without a restart, and only after the initial build", async () => {
			const syncFiles = {
				type: "nativescript:sync-files",
				files: ["ns-vite-dev-snapshot/main.mjs"],
				removedFiles: ["ns-vite-dev-snapshot/old.mjs"],
			};
			const compiling = compile();
			await flush();
			serveProcess.emit("message", syncFiles);
			assert.deepStrictEqual(copies, []);

			serveProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				buildType: "initial",
			});
			await compiling;
			copies = [];
			removals = [];

			serveProcess.emit("message", syncFiles);

			assert.deepStrictEqual(removals, [
				["/platform/app/app", ["ns-vite-dev-snapshot/old.mjs"]],
			]);
			assert.deepStrictEqual(copies, [
				[
					"/project/.ns-vite-build/ios",
					"/platform/app/app",
					["ns-vite-dev-snapshot/main.mjs"],
				],
			]);
			assert.deepStrictEqual(syncEvents, [
				{
					files: ["/platform/app/app/ns-vite-dev-snapshot/main.mjs"],
					staleFiles: [],
					removedFiles: ["/platform/app/app/ns-vite-dev-snapshot/old.mjs"],
					hasOnlyHotUpdateFiles: true,
					hasNativeChanges: false,
					syncOnly: true,
					hmrData: { hash: "", fallbackFiles: [] },
					platform: "ios",
				},
			]);
		});

		it("removes without copying for a sync-files message that only removes, and ignores one with no paths", async () => {
			const compiling = compile();
			await flush();
			serveProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				buildType: "initial",
			});
			await compiling;
			copies = [];
			removals = [];

			serveProcess.emit("message", {
				type: "nativescript:sync-files",
				files: [42, ""],
				removedFiles: "old.mjs",
			});
			serveProcess.emit("message", {
				type: "nativescript:sync-files",
				files: [],
				removedFiles: ["ns-vite-dev-snapshot/old.mjs"],
			});

			assert.deepStrictEqual(copies, []);
			assert.deepStrictEqual(removals, [
				["/platform/app/app", ["ns-vite-dev-snapshot/old.mjs"]],
			]);
			assert.lengthOf(syncEvents, 1);
			assert.deepStrictEqual(syncEvents[0].files, []);
		});

		it("ignores the paths of a sync-files message outside the app directory", async () => {
			const compiling = compile();
			await flush();
			serveProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				buildType: "initial",
			});
			await compiling;
			copies = [];
			removals = [];

			serveProcess.emit("message", {
				type: "nativescript:sync-files",
				files: ["../outside.mjs", "/etc/hosts", "fonts/../../x", "fonts/a.ttf"],
				removedFiles: ["../outside.mjs", ".", "fonts/old.ttf"],
			});

			assert.deepStrictEqual(copies[0][2], ["fonts/a.ttf"]);
			assert.deepStrictEqual(removals[0][1], ["fonts/old.ttf"]);
			assert.deepStrictEqual(syncEvents[0].files, [
				"/platform/app/app/fonts/a.ttf",
			]);
			assert.deepStrictEqual(syncEvents[0].removedFiles, [
				"/platform/app/app/fonts/old.ttf",
			]);
		});

		it("syncs only the files it copied, and copies the others with the next sync-files message", async () => {
			const compiling = compile();
			await flush();
			serveProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				buildType: "initial",
			});
			await compiling;
			copies = [];
			const sync = (files: string[], removedFiles: string[] = []) =>
				serveProcess.emit("message", {
					type: "nativescript:sync-files",
					files,
					removedFiles,
				});

			uncopied = ["a.mjs", "b.mjs"];
			sync(["a.mjs", "b.mjs", "c.mjs"]);
			assert.deepStrictEqual(syncEvents[0].files, ["/platform/app/app/c.mjs"]);

			uncopied = [];
			sync(["d.mjs"], ["b.mjs"]);
			assert.deepStrictEqual(copies[1][2], ["a.mjs", "d.mjs"]);
			assert.deepStrictEqual(syncEvents[1].files, [
				"/platform/app/app/a.mjs",
				"/platform/app/app/d.mjs",
			]);

			sync(["e.mjs"]);
			assert.deepStrictEqual(copies[2][2], ["e.mjs"]);
		});

		it("fails the run when the dev server exits before its first build message", async () => {
			const compiling = compile();
			await flush();
			serveProcess.emit("exit", 1);

			await assert.isRejected(compiling, "exited with code 1");
			assert.isUndefined((<any>bundlerCompilerService).bundlerProcesses.ios);
		});

		it("stops the dev server once", async () => {
			const compiling = compile();
			await flush();
			serveProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				buildType: "initial",
			});
			await compiling;

			const stopping = bundlerCompilerService.stopBundlerCompiler("ios");
			await flush();
			serveProcess.emit("exit", 0);
			serveProcess.emit("close", 0);
			await stopping;

			assert.deepStrictEqual(serveProcess.killSignals, ["SIGINT"]);
			assert.isUndefined((<any>bundlerCompilerService).bundlerProcesses.ios);
			assert.isUndefined((<any>bundlerCompilerService).viteServeProcesses.ios);
		});

		it("keeps the build process when the package does not support it", async () => {
			(<any>bundlerCompilerService).supportsViteSingleProcess = () => false;
			(<any>bundlerCompilerService).waitForPort = async () => true;
			void compile();
			await flush();

			assert.isTrue(buildProcessStarted);
			assert.isUndefined(spawnOptions.env.NS_VITE_SINGLE_PROCESS);
		});
	});

	describe("supportsViteSingleProcess", () => {
		let projectDir: string;

		const writeVitePackage = (pkg: object) => {
			const dir = path.join(
				projectDir,
				"node_modules",
				"@nativescript",
				"vite",
			);
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
		};
		const supports = (platform: string) =>
			(<any>bundlerCompilerService).supportsViteSingleProcess(platform, {
				projectDir,
			});

		beforeEach(() => {
			projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-vite-sp-"));
			(<any>bundlerCompilerService).getBundler = () => "vite";
			testInjector.resolve("fs").readJson = (file: string) =>
				JSON.parse(fs.readFileSync(file, "utf8"));
		});

		afterEach(() => {
			fs.rmSync(projectDir, { recursive: true, force: true });
		});

		it("reads the platforms the installed @nativescript/vite declares", () => {
			writeVitePackage({
				name: "@nativescript/vite",
				nativescriptCli: { singleProcessDev: ["ios", "visionos"] },
			});

			assert.isTrue(supports("ios"));
			assert.isTrue(supports("visionos"));
			assert.isFalse(supports("android"));
		});

		it("is off for a package that declares nothing", () => {
			writeVitePackage({ name: "@nativescript/vite" });
			assert.isFalse(supports("ios"));
		});

		it("reads the platforms whose devices use dev-server.json, apart from singleProcessDev", () => {
			const uses = (platform: string) =>
				bundlerCompilerService.usesDevServerFile(platform, <any>{
					projectDir,
				});
			writeVitePackage({
				name: "@nativescript/vite",
				nativescriptCli: { singleProcessDev: ["ios"] },
			});
			assert.isFalse(uses("iOS"));

			writeVitePackage({
				name: "@nativescript/vite",
				nativescriptCli: {
					singleProcessDev: ["ios"],
					devServerFile: ["ios", "android"],
				},
			});
			assert.isTrue(uses("iOS"));
			assert.isTrue(uses("android"));
			assert.isFalse(uses("visionOS"));
		});

		it("never applies to webpack", () => {
			writeVitePackage({
				name: "@nativescript/vite",
				nativescriptCli: { devServerFile: ["ios"] },
			});
			(<any>bundlerCompilerService).getBundler = () => "webpack";

			assert.isFalse(
				bundlerCompilerService.usesDevServerFile("ios", <any>{ projectDir }),
			);
		});
	});

	describe("getViteMinRuntimeVersion", () => {
		let projectDir: string;

		const writeVitePackage = (pkg: object) => {
			const dir = path.join(
				projectDir,
				"node_modules",
				"@nativescript",
				"vite",
			);
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
		};
		const minRuntime = (platform: string) =>
			bundlerCompilerService.getViteMinRuntimeVersion(platform, <any>{
				projectDir,
			});

		beforeEach(() => {
			projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-vite-mrv-"));
			(<any>bundlerCompilerService).getBundler = () => "vite";
			testInjector.resolve("fs").readJson = (file: string) =>
				JSON.parse(fs.readFileSync(file, "utf8"));
		});

		afterEach(() => {
			fs.rmSync(projectDir, { recursive: true, force: true });
		});

		it("is null for a package without minRuntimeVersion", () => {
			writeVitePackage({
				name: "@nativescript/vite",
				version: "2.0.0",
				nativescriptCli: { singleProcessDev: ["ios"] },
			});

			assert.isNull(minRuntime("ios"));
		});

		it("is null for a platform minRuntimeVersion does not list", () => {
			writeVitePackage({
				name: "@nativescript/vite",
				version: "2.0.0",
				nativescriptCli: { minRuntimeVersion: { ios: "9.2.0" } },
			});

			assert.isNull(minRuntime("android"));
		});

		it("reads the platform's minimum with the package's version", () => {
			writeVitePackage({
				name: "@nativescript/vite",
				version: "2.0.0",
				nativescriptCli: {
					minRuntimeVersion: { ios: "9.2.0", visionos: "9.3.0" },
				},
			});

			assert.deepEqual(minRuntime("iOS"), {
				bundlerPackageName: "@nativescript/vite",
				bundlerVersion: "2.0.0",
				minVersion: "9.2.0",
			});
			assert.equal(minRuntime("visionos").minVersion, "9.3.0");
		});

		it("is null when no @nativescript/vite is installed", () => {
			assert.isNull(minRuntime("ios"));
		});

		it("never applies to webpack", () => {
			writeVitePackage({
				name: "@nativescript/vite",
				nativescriptCli: { minRuntimeVersion: { ios: "9.2.0" } },
			});
			(<any>bundlerCompilerService).getBundler = () => "webpack";

			assert.isNull(minRuntime("ios"));
		});
	});

	describe("stopBundlerCompiler", () => {
		const platformData = <any>{
			platformNameLowerCase: "ios",
			appDestinationDirectoryPath: "/platform/app",
		};
		const projectData = <any>{
			projectDir: "/project",
			bundler: "vite",
			bundlerConfigPath: "/project/vite.config.ts",
		};

		function registerOnStart(childProcess: FakeChildProcess): void {
			(<any>bundlerCompilerService).startBundleProcess = async () => {
				(<any>bundlerCompilerService).bundlerProcesses[
					platformData.platformNameLowerCase
				] = childProcess;
				return childProcess;
			};
		}

		it("does not resolve until the bundler child has exited", async () => {
			const childProcess = fakeChildProcess(111);
			(<any>bundlerCompilerService).bundlerProcesses.ios = childProcess;

			let stopped = false;
			const stopping = bundlerCompilerService
				.stopBundlerCompiler("ios")
				.then(() => (stopped = true));

			await flush();
			assert.deepStrictEqual(childProcess.killSignals, ["SIGINT"]);
			assert.isFalse(stopped);

			childProcess.emit("close", 0);
			await stopping;

			assert.isTrue(stopped);
			assert.isUndefined((<any>bundlerCompilerService).bundlerProcesses.ios);
		});

		it("kills a child that ignores SIGINT", async () => {
			const childProcess = fakeChildProcess(222);

			await (<any>bundlerCompilerService).terminate(childProcess, 1);

			assert.deepStrictEqual(childProcess.killSignals, ["SIGINT", "SIGKILL"]);
		});

		it("does not wait for an exit that already happened", async () => {
			const childProcess = fakeChildProcess(223);
			childProcess.exitCode = 1;

			await (<any>bundlerCompilerService).terminate(childProcess, 60_000);

			assert.deepStrictEqual(childProcess.killSignals, ["SIGINT"]);
		});

		it("does nothing when no bundler is running for the platform", async () => {
			await bundlerCompilerService.stopBundlerCompiler("ios");

			assert.isUndefined((<any>bundlerCompilerService).bundlerProcesses.ios);
		});

		it("keeps a replacement watcher when the stopped child exits late", async () => {
			const first = fakeChildProcess(11);
			const replacement = fakeChildProcess(12);
			(<any>bundlerCompilerService).bundlerProcesses.ios = first;

			const stopping = bundlerCompilerService.stopBundlerCompiler("ios");
			await flush();
			(<any>bundlerCompilerService).bundlerProcesses.ios = replacement;

			first.emit("close", 0);
			await stopping;

			assert.strictEqual(
				(<any>bundlerCompilerService).bundlerProcesses.ios,
				replacement,
			);
		});

		it("keeps a replacement watcher when a closing child runs its own handler", async () => {
			const first = fakeChildProcess(21);
			const replacement = fakeChildProcess(22);

			testInjector.resolve("options").hostProjectModuleName = "app";
			(<any>bundlerCompilerService).getBundler = () => "vite";
			(<any>bundlerCompilerService).copyViteBundleToNative = () => ({});
			registerOnStart(first);

			const compilation = bundlerCompilerService.compileWithWatch(
				platformData,
				projectData,
				<any>{ hmr: false },
			);
			await flush();
			first.emit("message", { emittedFiles: ["bundle.mjs"], hash: "hash-1" });
			await compilation;

			(<any>bundlerCompilerService).bundlerProcesses.ios = replacement;
			first.emit("close", 1);
			await flush();

			assert.strictEqual(
				(<any>bundlerCompilerService).bundlerProcesses.ios,
				replacement,
			);
		});

		it("drops compilations produced by a child it has stopped", async () => {
			const childProcess = fakeChildProcess(33);

			testInjector.resolve("options").hostProjectModuleName = "app";
			(<any>bundlerCompilerService).getBundler = () => "vite";
			(<any>bundlerCompilerService).copyViteBundleToNative = () => ({});
			registerOnStart(childProcess);

			const emittedEvents: any[] = [];
			bundlerCompilerService.on(BUNDLER_COMPILATION_COMPLETE, (data) =>
				emittedEvents.push(data),
			);

			const compilation = bundlerCompilerService.compileWithWatch(
				platformData,
				projectData,
				<any>{ hmr: false },
			);
			await flush();
			childProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				hash: "hash-1",
			});
			await compilation;

			const stopping = bundlerCompilerService.stopBundlerCompiler("ios");
			await flush();
			childProcess.emit("close", 0);
			await stopping;

			childProcess.emit("message", {
				emittedFiles: ["bundle.mjs"],
				hash: "hash-2",
			});

			assert.lengthOf(emittedEvents, 0);
		});
	});
});
