import { assert } from "chai";
import * as path from "path";
import * as sinon from "sinon";
import { Yok } from "../../../lib/common/yok";
import { IInjector } from "../../../lib/common/definitions/yok";
import { DevServerOriginService } from "../../../lib/contracts/internal/dev-server-origin-service";
import { IOSLiveSyncService } from "../../../lib/services/livesync/ios-livesync-service";
import { PlatformLiveSyncServiceBase } from "../../../lib/services/livesync/platform-livesync-service-base";
import { LoggerStub } from "../../stubs";

const appIdentifier = "org.nativescript.devserver";
const appDestination = "/project/platforms/ios/App/app-dest";
const appFolder = path.join(appDestination, "app");
const bundlePath = path.join(appFolder, "bundle.mjs");
const simulatorAppRoot = "/Simulator/Containers/App.app/app";
const deviceAppRoot = "Library/Application Support/LiveSync/app";
const devServerFile = '{"origin":"http://127.0.0.1:5173","token":"t"}';

describe("IOSLiveSyncService dev-server.json delivery", () => {
	let sandbox: sinon.SinonSandbox;
	let service: IOSLiveSyncService;
	let devServerFiles: Record<string, string>;
	let written: Record<string, string>;
	let zipped: { files: string[]; entries: string[] };
	let transferredAppFiles: string[];
	let putFiles: { localPath: string; devicePath: string; appId: string }[];

	const projectData = <any>{
		projectDir: "/project",
		projectIdentifiers: { ios: appIdentifier },
	};

	const device = (identifier: string, isEmulator: boolean): Mobile.IDevice =>
		<any>{
			isEmulator,
			deviceInfo: { identifier, platform: "iOS" },
			fileSystem: {
				putFile: async (
					localPath: string,
					devicePath: string,
					appId: string,
				) => {
					putFiles.push({ localPath, devicePath, appId });
				},
				transferFiles: async (): Promise<void> => undefined,
			},
			applicationManager: {
				setTransferredAppFiles: async (files: string[]) => {
					transferredAppFiles = files;
				},
			},
		};

	beforeEach(() => {
		sandbox = sinon.createSandbox();
		devServerFiles = {};
		written = {};
		zipped = null;
		transferredAppFiles = null;
		putFiles = [];
		let tempFiles = 0;

		const injector: IInjector = new Yok();
		injector.register("injector", injector);
		injector.register("fs", {
			enumerateFilesInDirectorySync: () => [bundlePath],
			writeFile: (filePath: string, content: string) => {
				written[filePath] = content;
			},
			zipFiles: async (
				_zip: string,
				files: string[],
				mapper: (file: string) => string,
			) => {
				zipped = { files, entries: files.map(mapper) };
			},
		});
		injector.register("platformsDataService", {
			getPlatformData: () => ({
				appDestinationDirectoryPath: appDestination,
				platformProjectService: { getFrameworkVersion: () => "8.9.0" },
			}),
		});
		injector.register("projectFilesManager", {});
		injector.register("tempService", {
			path: async (options: { prefix: string; suffix: string }) =>
				`/tmp/${options.prefix}-${++tempFiles}${options.suffix}`,
		});
		injector.register("devicePathProvider", {
			getDeviceProjectRootPath: async (target: Mobile.IDevice) =>
				target.isEmulator ? simulatorAppRoot : deviceAppRoot,
			getDeviceSyncZipPath: (target: Mobile.IDevice) =>
				target.isEmulator
					? undefined
					: "Library/Application Support/LiveSync/sync.zip",
		});
		injector.register("logger", LoggerStub);
		injector.register("options", { hostProjectModuleName: "app" });
		injector.register({
			provide: DevServerOriginService,
			useValue: {
				getDevServerFile: (id: string) => devServerFiles[id] ?? null,
			},
		});
		service = injector.resolve(IOSLiveSyncService);

		sandbox
			.stub(PlatformLiveSyncServiceBase.prototype, "fullSync")
			.callsFake(async function (
				this: PlatformLiveSyncServiceBase,
				syncInfo: IFullSyncInfo,
			) {
				return <ILiveSyncResultInfo>{
					deviceAppData: await this.getAppData(syncInfo),
					isFullSync: true,
					modifiedFilesData: [],
					useHotModuleReload: true,
				};
			});
	});

	afterEach(() => {
		sandbox.restore();
	});

	const fullSync = (target: Mobile.IDevice) =>
		service.fullSync({
			projectData,
			device: target,
			watch: true,
			useHotModuleReload: true,
			liveSyncDeviceData: <any>{},
		});

	describe("on a simulator", () => {
		it("writes the file next to bundle.mjs in the installed app after the sync", async () => {
			devServerFiles.sim = devServerFile;

			await fullSync(device("sim", true));

			assert.lengthOf(putFiles, 1);
			assert.equal(
				putFiles[0].devicePath,
				path.join(simulatorAppRoot, "dev-server.json"),
			);
			assert.equal(putFiles[0].appId, appIdentifier);
			assert.equal(written[putFiles[0].localPath], devServerFile);
		});

		it("writes nothing for a device without an origin", async () => {
			await fullSync(device("sim", true));

			assert.deepEqual(putFiles, []);
		});

		it("writes the file again into a reinstalled app", async () => {
			devServerFiles.sim = devServerFile;

			await service.syncAfterInstall(device("sim", true), <any>{
				projectData,
				liveSyncDeviceData: {},
				useHotModuleReload: true,
			});

			assert.lengthOf(putFiles, 1);
			assert.equal(
				putFiles[0].devicePath,
				path.join(simulatorAppRoot, "dev-server.json"),
			);
		});
	});

	describe("on a physical device", () => {
		it("adds the file to that device's sync.zip next to bundle.mjs", async () => {
			devServerFiles.phone = devServerFile;

			await fullSync(device("phone", false));

			assert.deepEqual(zipped.entries, [
				"app/bundle.mjs",
				"app/dev-server.json",
			]);
			assert.equal(written[zipped.files[1]], devServerFile);
			assert.deepEqual(transferredAppFiles, [bundlePath]);
			assert.deepEqual(putFiles, []);
		});

		it("zips only the app for a device without an origin", async () => {
			devServerFiles.other = devServerFile;

			await fullSync(device("phone", false));

			assert.deepEqual(zipped.entries, ["app/bundle.mjs"]);
		});
	});
});
