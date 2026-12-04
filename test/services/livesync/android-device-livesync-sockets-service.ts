import { assert } from "chai";
import { Yok } from "../../../lib/common/yok";
import { IInjector } from "../../../lib/common/definitions/yok";
import { DevServerOriginService } from "../../../lib/contracts/internal/dev-server-origin-service";
import {
	AndroidDeviceSocketsLiveSyncService,
	refreshesInPlaceOnSync,
} from "../../../lib/services/livesync/android-device-livesync-sockets-service";
import { LoggerStub } from "../../stubs";

describe("refreshesInPlaceOnSync", () => {
	it("refreshes an incremental sync", () => {
		assert.isTrue(
			refreshesInPlaceOnSync(
				{ isFullSync: false, useHotModuleReload: true },
				{ bundler: "webpack" },
			),
		);
		assert.isTrue(
			refreshesInPlaceOnSync(
				{ isFullSync: false, useHotModuleReload: false },
				{ bundler: "vite" },
			),
		);
	});

	it("never refreshes a full sync or a Vite HMR session", () => {
		assert.isFalse(
			refreshesInPlaceOnSync(
				{ isFullSync: true, useHotModuleReload: false },
				{ bundler: "webpack" },
			),
		);
		assert.isFalse(
			refreshesInPlaceOnSync(
				{ isFullSync: false, useHotModuleReload: true },
				{ bundler: "vite" },
			),
		);
	});
});

describe("AndroidDeviceSocketsLiveSyncService dev-server.json delivery", () => {
	const appIdentifier = "org.nativescript.devserver";
	const devServerFile = '{"origin":"http://127.0.0.1:5173","token":"t"}';
	let devServerFiles: Record<string, string>;
	let operations: string[];
	let sentBuffers: { relativePath: string; content: string }[];
	let doSyncOptions: IDoSyncOperationOptions[];
	let service: AndroidDeviceSocketsLiveSyncService;

	const device = <any>{
		deviceInfo: { identifier: "emulator-5554", platform: "Android" },
		fileSystem: {
			deleteFile: async (): Promise<void> => undefined,
		},
	};

	beforeEach(() => {
		devServerFiles = {};
		operations = [];
		sentBuffers = [];
		doSyncOptions = [];

		const injector: IInjector = new Yok();
		injector.register("injector", injector);
		injector.register("logger", LoggerStub);
		injector.register("errors", {});
		injector.register("fs", {});
		injector.register("mobileHelper", {});
		injector.register("androidProcessService", {});
		injector.register("platformsDataService", {});
		injector.register("staticConfig", {
			getAdbFilePath: async () => "adb",
		});
		injector.register("options", {});
		injector.register("cleanupService", {
			addCleanupCommand: async (): Promise<void> => undefined,
			removeCleanupCommand: async (): Promise<void> => undefined,
		});
		injector.register("devicePlatformsConstants", {});
		injector.register("tempService", {});
		injector.register("filesHashService", {});
		injector.register({
			provide: DevServerOriginService,
			useValue: {
				getDevServerFile: (id: string) => devServerFiles[id] ?? null,
			},
		});
		service = injector.resolve(AndroidDeviceSocketsLiveSyncService, {
			device,
			data: {},
		});
		(<any>service).livesyncTool = {
			protocolVersion: "0.2.0",
			generateOperationIdentifier: () => "operation",
			isOperationInProgress: () => false,
			sendFileFromBuffer: async (relativePath: string, content: Buffer) => {
				operations.push("file");
				sentBuffers.push({ relativePath, content: content.toString() });
			},
			sendDoSyncOperation: async (options: IDoSyncOperationOptions) => {
				operations.push("doSync");
				doSyncOptions.push(options);
				return { operationId: options.operationId, didRefresh: false };
			},
			end: (): void => undefined,
		};
	});

	const finalize = (isFullSync: boolean, modifiedFilesData: any[] = []) =>
		service.finalizeSync(
			<any>{
				isFullSync,
				modifiedFilesData,
				useHotModuleReload: true,
				deviceAppData: { appIdentifier, device },
			},
			<any>{ bundler: "vite" },
		);

	it("sends the file before DO_SYNC on a full sync, even when no file changed", async () => {
		devServerFiles["emulator-5554"] = devServerFile;

		await finalize(true);

		assert.deepEqual(operations, ["file", "doSync"]);
		assert.deepEqual(sentBuffers, [
			{ relativePath: "dev-server.json", content: devServerFile },
		]);
		assert.isFalse(doSyncOptions[0].doRefresh);
	});

	it("does not send it on an incremental sync", async () => {
		devServerFiles["emulator-5554"] = devServerFile;

		await finalize(false);

		assert.deepEqual(operations, []);
	});

	it("leaves a full sync without an origin as it was", async () => {
		await finalize(true);

		assert.deepEqual(operations, []);
	});
});
