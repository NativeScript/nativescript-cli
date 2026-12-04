import { assert } from "chai";
import { Yok } from "../../../lib/common/yok";
import { IInjector } from "../../../lib/common/definitions/yok";
import { DevServerOriginService } from "../../../lib/contracts/internal/dev-server-origin-service";
import { AndroidLiveSyncService } from "../../../lib/services/livesync/android-livesync-service";
import { LoggerStub } from "../../stubs";

describe("AndroidLiveSyncService", () => {
	describe("syncAfterInstall", () => {
		let devServerFiles: Record<string, string>;
		let fullSyncs: IFullSyncInfo[];
		let service: AndroidLiveSyncService;
		const device = <any>{
			deviceInfo: { identifier: "emulator-5554", platform: "Android" },
		};
		const watchInfo = <any>{
			projectData: { projectDir: "/project" },
			liveSyncDeviceData: { identifier: "emulator-5554" },
			useHotModuleReload: true,
		};

		beforeEach(() => {
			devServerFiles = {};
			fullSyncs = [];
			const injector: IInjector = new Yok();
			injector.register("injector", injector);
			injector.register("platformsDataService", {});
			injector.register("projectFilesManager", {});
			injector.register("devicePathProvider", {});
			injector.register("fs", {});
			injector.register("logger", LoggerStub);
			injector.register("options", {});
			injector.register({
				provide: DevServerOriginService,
				useValue: {
					getDevServerFile: (id: string) => devServerFiles[id] ?? null,
				},
			});
			service = injector.resolve(AndroidLiveSyncService);
			service.fullSync = async (syncInfo: IFullSyncInfo) => {
				fullSyncs.push(syncInfo);
				return <any>{};
			};
		});

		it("syncs fully again so the new APK's first launch gets dev-server.json back", async () => {
			devServerFiles["emulator-5554"] = "{}";

			await service.syncAfterInstall(device, watchInfo);

			assert.lengthOf(fullSyncs, 1);
			assert.strictEqual(fullSyncs[0].device, device);
			assert.isTrue(fullSyncs[0].useHotModuleReload);
		});

		it("does nothing for a device without an origin", async () => {
			await service.syncAfterInstall(device, watchInfo);

			assert.deepEqual(fullSyncs, []);
		});
	});
});
