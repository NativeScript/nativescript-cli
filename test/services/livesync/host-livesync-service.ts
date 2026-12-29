import { assert } from "chai";
import * as path from "path";
import * as sinon from "sinon";
import { Yok } from "../../../lib/common/yok";
import { IInjector } from "../../../lib/common/definitions/yok";
import { DevServerOriginService } from "../../../lib/contracts/internal/dev-server-origin-service";
import { WindowsLiveSyncService } from "../../../lib/services/livesync/windows-livesync-service";
import { LinuxLiveSyncService } from "../../../lib/services/livesync/linux-livesync-service";
import { XboxLiveSyncService } from "../../../lib/services/livesync/xbox-livesync-service";
import { HarmonyOSLiveSyncService } from "../../../lib/services/livesync/harmonyos-livesync-service";
import { PlatformLiveSyncServiceBase } from "../../../lib/services/livesync/platform-livesync-service-base";
import { LoggerStub } from "../../stubs";

const appIdentifier = "org.nativescript.devserver";
const appRoot = "C:\\project\\platforms\\windows\\App\\bin\\app";
const preparedApp = "C:\\project\\platforms\\windows\\App";
const devServerFile = '{"origin":"http://127.0.0.1:5173","token":"t"}';

for (const [Service, platform] of [
	[WindowsLiveSyncService, "Windows"],
	[LinuxLiveSyncService, "Linux"],
	[XboxLiveSyncService, "Xbox"],
	[HarmonyOSLiveSyncService, "HarmonyOS"],
] as const) {
	describe(`${Service.name} dev-server.json delivery`, () => {
		let sandbox: sinon.SinonSandbox;
		let service:
			| WindowsLiveSyncService
			| LinuxLiveSyncService
			| XboxLiveSyncService
			| HarmonyOSLiveSyncService;
		let devServerFiles: Record<string, string>;
		let written: Record<string, string>;
		let putFiles: { localPath: string; devicePath: string; appId: string }[];

		const projectData = <any>{
			projectDir: "C:\\project",
			projectIdentifiers: {
				windows: appIdentifier,
				linux: appIdentifier,
				xbox: appIdentifier,
				harmonyos: appIdentifier,
			},
		};

		const device = <Mobile.IDevice>(<any>{
			isEmulator: false,
			deviceInfo: { identifier: "local", platform },
			fileSystem: {
				putFile: async (
					localPath: string,
					devicePath: string,
					appId: string,
				) => {
					putFiles.push({ localPath, devicePath, appId });
				},
			},
		});

		beforeEach(() => {
			sandbox = sinon.createSandbox();
			devServerFiles = {};
			written = {};
			putFiles = [];

			const injector: IInjector = new Yok();
			injector.register("injector", injector);
			injector.register("fs", {
				writeFile: (filePath: string, content: string) => {
					written[filePath] = content;
				},
			});
			injector.register("platformsDataService", {
				getPlatformData: () => ({ appDestinationDirectoryPath: preparedApp }),
			});
			injector.register("projectFilesManager", {});
			injector.register("tempService", {
				path: async (options: { prefix: string; suffix: string }) =>
					`/tmp/${options.prefix}${options.suffix}`,
			});
			injector.register("devicePathProvider", {
				getDeviceProjectRootPath: async () => appRoot,
				getDeviceSyncZipPath: (): string => undefined,
			});
			injector.register("logger", LoggerStub);
			injector.register("options", {});
			injector.register({
				provide: DevServerOriginService,
				useValue: {
					getDevServerFile: (id: string) => devServerFiles[id] ?? null,
				},
			});
			service = injector.resolve(Service);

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

		const expectedDelivery = () => {
			assert.deepEqual(written, { "/tmp/dev-server.json": devServerFile });
			// The runtime loads the prepared app beside bin\ first, and bin\app otherwise.
			// On HarmonyOS only the synced app can be written.
			const appDirs =
				platform === "HarmonyOS"
					? [appRoot]
					: [path.join(preparedApp, "app"), appRoot];
			assert.deepEqual(
				putFiles,
				appDirs.map((dir) => ({
					localPath: "/tmp/dev-server.json",
					devicePath: path.join(dir, "dev-server.json"),
					appId: appIdentifier,
				})),
			);
		};

		it("writes the file into the synced app after a full sync", async () => {
			devServerFiles.local = devServerFile;

			await service.fullSync({
				projectData,
				device,
				watch: true,
				useHotModuleReload: true,
				liveSyncDeviceData: <any>{},
			});

			expectedDelivery();
		});

		it("writes the file after an install", async () => {
			devServerFiles.local = devServerFile;

			await service.syncAfterInstall(device, <any>{
				projectData,
				liveSyncDeviceData: {},
				useHotModuleReload: true,
			});

			expectedDelivery();
		});

		it("rewrites the file when the origin changes", async () => {
			devServerFiles.local = devServerFile;

			await service.syncDevServerFile(device, projectData, <any>{});

			expectedDelivery();
		});

		it("writes nothing when the device has no dev server origin", async () => {
			await service.fullSync({
				projectData,
				device,
				watch: true,
				useHotModuleReload: false,
				liveSyncDeviceData: <any>{},
			});

			assert.deepEqual(written, {});
			assert.deepEqual(putFiles, []);
		});
	});
}
