import { RunController } from "../../lib/controllers/run-controller";
import { InjectorStub, TempServiceStub } from "../stubs";
import { LiveSyncServiceResolver } from "../../lib/resolvers/livesync-service-resolver";
import { MobileHelper } from "../../lib/common/mobile/mobile-helper";
import { assert } from "chai";
import * as _ from "lodash";
import { EventEmitter } from "events";
import {
	BUNDLER_APP_RESTART_REQUESTED,
	RunOnDeviceEvents,
} from "../../lib/constants";
import { PrepareData } from "../../lib/data/prepare-data";
import { PrepareDataService } from "../../lib/services/prepare-data-service";
import { BuildDataService } from "../../lib/services/build-data-service";
import { PrepareController } from "../../lib/controllers/prepare-controller";
import { LiveSyncProcessDataService } from "../../lib/services/livesync-process-data-service";
import { IDictionary } from "../../lib/common/declarations";
import { IInjector } from "../../lib/common/definitions/yok";
import { IOSDeviceTunnelService } from "../../lib/contracts/internal/ios-device-tunnel-service";
import { DevServerOriginService } from "../../lib/contracts/internal/dev-server-origin-service";
import { DevServerOriginServiceImpl } from "../../lib/services/bundler/dev-server-origin-service";

let isAttachToHmrStatusCalled = false;
let prepareData: IPrepareData = null;

const appIdentifier = "org.nativescript.myCoolApp";
const projectDir = "/path/to/my/projecDir";
const buildOutputPath = `${projectDir}/platform/ios/build/myproject.app`;

const iOSDevice = <any>{
	deviceInfo: { identifier: "myiOSDevice", platform: "ios" },
};
const iOSDeviceDescriptor = {
	identifier: "myiOSDevice",
	buildAction: async () => buildOutputPath,
	buildData: <any>{},
};
const androidDevice = <any>{
	deviceInfo: { identifier: "myAndroidDevice", platform: "android" },
};
const androidDeviceDescriptor = {
	identifier: "myAndroidDevice",
	buildAction: async () => buildOutputPath,
	buildData: <any>{},
};

const map: IDictionary<{
	device: Mobile.IDevice;
	descriptor: ILiveSyncDeviceDescriptor;
}> = {
	myiOSDevice: {
		device: iOSDevice,
		descriptor: iOSDeviceDescriptor,
	},
	myAndroidDevice: {
		device: androidDevice,
		descriptor: androidDeviceDescriptor,
	},
};

const liveSyncInfo = {
	projectDir,
	release: false,
	useHotModuleReload: false,
	env: {},
};

function getFullSyncResult(): ILiveSyncResultInfo {
	return <any>{
		modifiedFilesData: [],
		isFullSync: true,
		deviceAppData: {
			appIdentifier,
		},
	};
}

function mockDevicesService(injector: IInjector, devices: Mobile.IDevice[]) {
	const devicesService: Mobile.IDevicesService =
		injector.resolve("devicesService");
	devicesService.execute = async (
		action: (device: Mobile.IDevice) => Promise<any>,
		canExecute?: (dev: Mobile.IDevice) => boolean,
		options?: { allowNoDevices?: boolean },
	) => {
		for (const d of devices) {
			if (canExecute(<any>d)) {
				await action(<any>d);
			}
		}

		return null;
	};
}

function createTestInjector() {
	const injector = new InjectorStub();

	injector.register("addPlatformService", {});
	injector.register("buildArtifactsService", {});
	injector.register("buildController", {
		buildPlatform: async () => {
			return buildOutputPath;
		},
		buildPlatformIfNeeded: async () => ({}),
	});
	injector.register("deviceInstallAppService", {
		installOnDeviceIfNeeded: () => ({}),
	});
	injector.register("iOSLiveSyncService", {
		fullSync: async () => getFullSyncResult(),
		liveSyncWatchAction: () => ({}),
	});
	injector.register("androidLiveSyncService", {
		fullSync: async () => getFullSyncResult(),
		liveSyncWatchAction: () => ({}),
	});
	injector.register("hmrStatusService", {
		attachToHmrStatusEvent: () => (isAttachToHmrStatusCalled = true),
	});
	injector.register("liveSyncServiceResolver", LiveSyncServiceResolver);
	injector.register("mobileHelper", MobileHelper);
	injector.register("prepareController", {
		stopWatchers: () => ({}),
		prepare: async (currentPrepareData: PrepareData) => {
			prepareData = currentPrepareData;
			return { platform: prepareData.platform, hasNativeChanges: false };
		},
		on: () => ({}),
		removeListener: (): void => undefined,
	});
	injector.register("prepareNativePlatformService", {});
	injector.register("projectChangesService", {});
	injector.register("bundlerCompilerService", new EventEmitter());
	injector.register("runController", RunController);
	injector.register("prepareDataService", PrepareDataService);
	injector.register("buildDataService", BuildDataService);
	injector.register("analyticsService", {});
	injector.register("debugController", {});
	injector.register("liveSyncProcessDataService", LiveSyncProcessDataService);
	injector.register("tempService", TempServiceStub);
	injector.register("staticConfig", {
		getAdbFilePath: async () => "adb",
	});
	injector.register("viteHmrPortService", {
		getPort: async () => 5173,
	});
	injector.register({
		provide: IOSDeviceTunnelService,
		useValue: {
			open: async (): Promise<string> => null,
			getHostAddress: (): string => undefined,
			close: async () => ({}),
			onTunnelLost: (): void => undefined,
		},
	});
	injector.register({
		provide: DevServerOriginService,
		useClass: DevServerOriginServiceImpl,
	});

	const devicesService = injector.resolve("devicesService");
	devicesService.getDevicesForPlatform = () =>
		<any>[{ identifier: "myTestDeviceId1" }];
	devicesService.getPlatformsFromDeviceDescriptors = (
		devices: ILiveSyncDeviceDescriptor[],
	) => devices.map((d) => map[d.identifier].device.deviceInfo.platform);
	devicesService.on = () => ({});

	return injector;
}

describe("RunController", () => {
	let injector: IInjector = null;
	let runController: RunController = null;

	beforeEach(() => {
		isAttachToHmrStatusCalled = false;
		prepareData = null;

		injector = createTestInjector();
		runController = injector.resolve("runController");
	});

	describe("runOnDevices", () => {
		describe("no watch", () => {
			it("shouldn't start the watcher when skipWatcher flag is provided", async () => {
				mockDevicesService(injector, [iOSDevice]);

				await runController.run({
					liveSyncInfo: { ...liveSyncInfo, skipWatcher: true },
					deviceDescriptors: [iOSDeviceDescriptor],
				});

				assert.isFalse(prepareData.watch);
			});
			it("shouldn't attach to hmr status when skipWatcher flag is provided", async () => {
				mockDevicesService(injector, [iOSDevice]);

				await runController.run({
					liveSyncInfo: {
						...liveSyncInfo,
						skipWatcher: true,
						useHotModuleReload: true,
					},
					deviceDescriptors: [iOSDeviceDescriptor],
				});

				assert.isFalse(isAttachToHmrStatusCalled);
			});
			it("shouldn't attach to hmr status when useHotModuleReload is false", async () => {
				mockDevicesService(injector, [iOSDevice]);

				await runController.run({
					liveSyncInfo,
					deviceDescriptors: [iOSDeviceDescriptor],
				});

				assert.isFalse(isAttachToHmrStatusCalled);
			});
			it("shouldn't attach to hmr status when no deviceDescriptors are provided", async () => {
				mockDevicesService(injector, [iOSDevice]);

				await runController.run({
					liveSyncInfo,
					deviceDescriptors: [],
				});

				assert.isFalse(isAttachToHmrStatusCalled);
			});
		});
		describe("initial sync failures", () => {
			it("stops the device and emits runOnDeviceStopped when initial build fails", async () => {
				mockDevicesService(injector, [iOSDevice]);
				const prepareController: PrepareController =
					injector.resolve("prepareController");
				prepareController.prepare = async (currentPrepareData: PrepareData) => {
					prepareData = currentPrepareData;
					return { platform: prepareData.platform, hasNativeChanges: true };
				};
				const stoppedEvents: any[] = [];
				runController.on(RunOnDeviceEvents.runOnDeviceStopped, (data) =>
					stoppedEvents.push(data),
				);

				await runController.run({
					liveSyncInfo,
					deviceDescriptors: [
						{
							...iOSDeviceDescriptor,
							buildAction: async () => {
								throw new Error("build failed");
							},
						},
					],
				});

				assert.lengthOf(stoppedEvents, 1);
				assert.equal(stoppedEvents[0].deviceIdentifier, "myiOSDevice");
				assert.isNotOk(stoppedEvents[0].keepProcessAlive);
				assert.deepEqual(
					runController.getDeviceDescriptors({ projectDir }),
					[],
				);
			});

			it("rejects run() when initial prepare fails", async () => {
				mockDevicesService(injector, [iOSDevice]);
				const expectedError = new Error("prepare failed");
				const prepareController: PrepareController =
					injector.resolve("prepareController");
				prepareController.prepare = async () => {
					throw expectedError;
				};

				let actualError: Error;
				try {
					await runController.run({
						liveSyncInfo,
						deviceDescriptors: [iOSDeviceDescriptor],
					});
				} catch (err) {
					actualError = err;
				}

				assert.strictEqual(actualError, expectedError);
			});
		});
		describe("watch", () => {
			const testCases = [
				{
					name: "should prepare only ios platform when only ios devices are connected",
					connectedDevices: [iOSDeviceDescriptor],
					expectedPreparedPlatforms: ["ios"],
				},
				{
					name: "should prepare only android platform when only android devices are connected",
					connectedDevices: [androidDeviceDescriptor],
					expectedPreparedPlatforms: ["android"],
				},
				{
					name: "should prepare both platforms when ios and android devices are connected",
					connectedDevices: [iOSDeviceDescriptor, androidDeviceDescriptor],
					expectedPreparedPlatforms: ["ios", "android"],
				},
			];

			_.each(testCases, (testCase) => {
				it(testCase.name, async () => {
					mockDevicesService(
						injector,
						testCase.connectedDevices.map((d) => map[d.identifier].device),
					);

					const preparedPlatforms: string[] = [];
					const prepareController: PrepareController =
						injector.resolve("prepareController");
					prepareController.prepare = async (
						currentPrepareData: PrepareData,
					) => {
						preparedPlatforms.push(currentPrepareData.platform);
						return {
							platform: currentPrepareData.platform,
							hasNativeChanges: false,
						};
					};

					await runController.run({
						liveSyncInfo,
						deviceDescriptors: testCase.connectedDevices,
					});

					assert.deepStrictEqual(
						preparedPlatforms,
						testCase.expectedPreparedPlatforms,
					);
				});
			});
		});
	});

	describe("Vite dev server origin", () => {
		const secondIOSDevice = <any>{
			deviceInfo: { identifier: "mySecondiOSDevice", platform: "ios" },
		};
		const secondIOSDeviceDescriptor = {
			identifier: "mySecondiOSDevice",
			buildAction: async () => buildOutputPath,
			buildData: <any>{},
		};
		const iOSSimulator = <any>{
			deviceInfo: { identifier: "myiOSSimulator", platform: "ios" },
			isEmulator: true,
		};
		const iOSSimulatorDescriptor = {
			identifier: "myiOSSimulator",
			buildAction: async () => buildOutputPath,
			buildData: <any>{},
		};
		const adbCalls: string[][] = [];
		const androidEmulator = <any>{
			deviceInfo: { identifier: "emulator-5554", platform: "android" },
			isEmulator: true,
			adb: {
				executeCommand: async (args: string[]) => {
					adbCalls.push(args);
					events.push(`adb ${args.join(" ")}`);
					return args.join(" ") === "reverse --list" && reverseWorks
						? "emulator-5554 tcp:5173 tcp:5173"
						: "";
				},
			},
		};
		const androidEmulatorDescriptor = {
			identifier: "emulator-5554",
			buildAction: async () => buildOutputPath,
			buildData: <any>{},
		};
		const androidPhone = <any>{
			deviceInfo: { identifier: "R5CT21", platform: "android" },
			isEmulator: false,
			adb: androidEmulator.adb,
		};
		const lanAddress = "192.168.1.20";
		const hmrLiveSyncInfo = { ...liveSyncInfo, useHotModuleReload: true };
		const envNames = [
			"NS_HMR_HOST",
			"NS_HMR_NO_ADB_REVERSE",
			"NS_HMR_PREFER_LAN_HOST",
			"NS_HTTPS",
			"NS_ADB_REVERSE_READY",
			"NS_DEVICE_SERIAL",
			"NS_ADB_PATH",
		];
		let previousEnv: IDictionary<string> = null;
		let tunnelAddresses: IDictionary<string> = null;
		let openedFor: string[] = null;
		let closed: string[] = null;
		let events: string[] = null;
		let filesAtFullSync: IDictionary<string> = null;
		let devServerFilePlatforms: string[];
		let reverseWorks: boolean;
		let tunnelLost: (deviceIdentifier: string) => Promise<void>;
		let rewritten: { device: string; file: string }[];
		let restarted: string[];

		let syncFailures: string[];

		const run = async (devices: any[], info: any = hmrLiveSyncInfo) => {
			mockDevicesService(injector, devices);
			await runController.run({
				liveSyncInfo: info,
				deviceDescriptors: devices.map((device) => ({
					...map[device.deviceInfo.identifier].descriptor,
					buildData: <any>{ nativePrepare: {} },
				})),
			});
			assert.deepStrictEqual(syncFailures, []);
		};

		beforeEach(() => {
			devServerFilePlatforms = ["ios", "android"];
			reverseWorks = true;
			injector.resolve("bundlerCompilerService").usesDevServerFile = (
				platform: string,
			) => devServerFilePlatforms.includes(platform.toLowerCase());
			tunnelAddresses = {};
			openedFor = [];
			closed = [];
			events = [];
			adbCalls.length = 0;
			filesAtFullSync = {};
			previousEnv = {};
			for (const name of envNames) {
				previousEnv[name] = process.env[name];
				delete process.env[name];
			}
			map.mySecondiOSDevice = {
				device: secondIOSDevice,
				descriptor: secondIOSDeviceDescriptor,
			};
			map.myiOSSimulator = {
				device: iOSSimulator,
				descriptor: iOSSimulatorDescriptor,
			};
			map["emulator-5554"] = {
				device: androidEmulator,
				descriptor: androidEmulatorDescriptor,
			};
			map.R5CT21 = {
				device: androidPhone,
				descriptor: { ...androidEmulatorDescriptor, identifier: "R5CT21" },
			};

			const projectDataService = injector.resolve("projectDataService");
			const getProjectData =
				projectDataService.getProjectData.bind(projectDataService);
			projectDataService.getProjectData = (dir: string) => {
				const projectData = getProjectData(dir);
				projectData.bundler = "vite";
				return projectData;
			};
			const tunnelService = injector.get(IOSDeviceTunnelService);
			tunnelService.open = async (device: Mobile.IDevice) => {
				const id = device.deviceInfo.identifier;
				openedFor.push(id);
				events.push(`tunnel ${id}`);
				tunnelAddresses[id] = `fd00::${openedFor.length}`;
				return tunnelAddresses[id];
			};
			tunnelService.getHostAddress = (id: string) => tunnelAddresses[id];
			tunnelLost = null;
			tunnelService.onTunnelLost = (listener: any) => {
				tunnelLost = listener;
			};
			rewritten = [];
			restarted = [];
			injector.resolve("devicesService").getDeviceByIdentifier = (
				identifier: string,
			) => map[identifier]?.device;
			tunnelService.close = async (identifier: string) => {
				closed.push(identifier);
			};
			const prepareController = injector.resolve("prepareController");
			prepareController.prepare = async (currentPrepareData: PrepareData) => {
				events.push(`prepare ${currentPrepareData.platform}`);
				return {
					platform: currentPrepareData.platform,
					hasNativeChanges: false,
				};
			};
			syncFailures = [];
			injector.resolve("logger").warn = (message: string) => {
				if (/^Unable to /.test(message)) {
					syncFailures.push(message);
				}
			};
			injector.resolve("buildController").shouldBuild = async () => false;
			injector.resolve("platformsDataService").getPlatformData = (
				platform: string,
			) => ({ platformNameLowerCase: platform.toLowerCase() });
			injector.resolve("analyticsService").trackEventActionInGoogleAnalytics =
				async (): Promise<void> => undefined;
			const devServerOriginService = injector.get(DevServerOriginService);
			(<any>devServerOriginService).getNetworkInterfaces = () => ({
				en0: [{ address: lanAddress, family: "IPv4", internal: false }],
			});
			for (const name of ["iOSLiveSyncService", "androidLiveSyncService"]) {
				const liveSyncService = injector.resolve(name);
				liveSyncService.fullSync = async (syncInfo: IFullSyncInfo) => {
					const id = syncInfo.device.deviceInfo.identifier;
					events.push(`fullSync ${id}`);
					filesAtFullSync[id] = devServerOriginService.getDevServerFile(id);
					return {
						...getFullSyncResult(),
						deviceAppData: {
							appIdentifier,
							device: syncInfo.device,
							platform: syncInfo.device.deviceInfo.platform,
						},
					};
				};
				liveSyncService.shouldRestart = async () => true;
				liveSyncService.restartApplication = async (
					_projectData: any,
					result: ILiveSyncResultInfo,
				) => {
					restarted.push(result.deviceAppData.device.deviceInfo.identifier);
				};
				liveSyncService.getAppData = async (syncInfo: IFullSyncInfo) => ({
					appIdentifier,
					device: syncInfo.device,
					platform: syncInfo.device.deviceInfo.platform,
				});
			}
			injector.resolve("iOSLiveSyncService").syncDevServerFile = async (
				device: Mobile.IDevice,
			) => {
				rewritten.push({
					device: device.deviceInfo.identifier,
					file: devServerOriginService.getDevServerFile(
						device.deviceInfo.identifier,
					),
				});
			};
		});

		afterEach(() => {
			delete map.mySecondiOSDevice;
			delete map.myiOSSimulator;
			delete map["emulator-5554"];
			delete map.R5CT21;
			for (const name of envNames) {
				if (previousEnv[name] === undefined) {
					delete process.env[name];
				} else {
					process.env[name] = previousEnv[name];
				}
			}
		});

		it("gives each physical iOS device its own tunnel origin", async () => {
			await run([iOSDevice, secondIOSDevice]);

			assert.deepStrictEqual(openedFor, ["myiOSDevice", "mySecondiOSDevice"]);
			const token = injector.get(DevServerOriginService).getToken("ios");
			assert.deepStrictEqual(
				_.mapValues(filesAtFullSync, (file) => JSON.parse(file)),
				{
					myiOSDevice: { origin: "http://[fd00::1]:5173", token },
					mySecondiOSDevice: { origin: "http://[fd00::2]:5173", token },
				},
			);
		});

		it("opens a device's tunnel before its full sync, after preparing", async () => {
			await run([iOSDevice]);

			assert.deepStrictEqual(events, [
				"prepare ios",
				"tunnel myiOSDevice",
				"fullSync myiOSDevice",
			]);
		});

		it("points a simulator at the loopback without a tunnel", async () => {
			await run([iOSSimulator]);

			assert.deepStrictEqual(openedFor, []);
			assert.equal(
				JSON.parse(filesAtFullSync.myiOSSimulator).origin,
				"http://127.0.0.1:5173",
			);
		});

		it("uses a user-set NS_HMR_HOST for every device and opens no tunnel", async () => {
			process.env.NS_HMR_HOST = "dev.example.test:8443";

			await run([iOSDevice, iOSSimulator]);

			assert.deepStrictEqual(openedFor, []);
			assert.deepStrictEqual(
				_.mapValues(filesAtFullSync, (file) => JSON.parse(file).origin),
				{
					myiOSDevice: "http://dev.example.test:8443",
					myiOSSimulator: "http://dev.example.test:8443",
				},
			);
		});

		it("sets up adb reverse before the Android full sync and uses the loopback", async () => {
			await run([androidEmulator]);

			assert.equal(
				JSON.parse(filesAtFullSync["emulator-5554"]).origin,
				"http://127.0.0.1:5173",
			);
			assert.include(events, "adb reverse tcp:5173 tcp:5173");
			assert.isBelow(
				events.indexOf("adb reverse tcp:5173 tcp:5173"),
				events.indexOf("fullSync emulator-5554"),
			);
			assert.isBelow(
				events.indexOf("prepare android"),
				events.indexOf("adb reverse tcp:5173 tcp:5173"),
			);
			assert.isUndefined(process.env.NS_ADB_REVERSE_READY);
			assert.isUndefined(process.env.NS_DEVICE_SERIAL);
			assert.isUndefined(process.env.NS_ADB_PATH);
		});

		it("falls back to 10.0.2.2 on an emulator whose reverse fails", async () => {
			reverseWorks = false;

			await run([androidEmulator]);

			assert.equal(
				JSON.parse(filesAtFullSync["emulator-5554"]).origin,
				"http://10.0.2.2:5173",
			);
		});

		it("gives a physical Android device without adb reverse the LAN origin", async () => {
			process.env.NS_HMR_NO_ADB_REVERSE = "1";

			await run([androidPhone]);

			assert.deepStrictEqual(adbCalls, []);
			assert.equal(
				JSON.parse(filesAtFullSync.R5CT21).origin,
				`http://${lanAddress}:5173`,
			);
		});

		it("gives every device the LAN origin when the user prefers it", async () => {
			process.env.NS_HMR_PREFER_LAN_HOST = "1";

			await run([androidEmulator, iOSDevice, iOSSimulator]);

			assert.deepStrictEqual(adbCalls, []);
			assert.deepStrictEqual(openedFor, []);
			assert.deepStrictEqual(
				_.mapValues(filesAtFullSync, (file) => JSON.parse(file).origin),
				{
					"emulator-5554": `http://${lanAddress}:5173`,
					myiOSDevice: `http://${lanAddress}:5173`,
					myiOSSimulator: `http://${lanAddress}:5173`,
				},
			);
		});

		describe("when a failed fast sync reinstalls the app", () => {
			let watchActions: number;
			let afterInstall: string[];
			let reinstalls: boolean;

			const syncChange = async (device: any) => {
				const projectData = injector
					.resolve("projectDataService")
					.getProjectData(projectDir);
				await (<any>runController).syncChangedDataOnDevices(
					{
						files: ["/project/platforms/app/bundle.mjs"],
						staleFiles: [],
						hasOnlyHotUpdateFiles: false,
						hasNativeChanges: false,
						hmrData: null,
						platform: device.deviceInfo.platform,
					},
					projectData,
					hmrLiveSyncInfo,
				);
			};

			beforeEach(() => {
				watchActions = 0;
				afterInstall = [];
				reinstalls = true;
				injector.resolve("deviceInstallAppService").installOnDeviceIfNeeded =
					async () => reinstalls;
				for (const name of ["iOSLiveSyncService", "androidLiveSyncService"]) {
					const liveSyncService = injector.resolve(name);
					liveSyncService.liveSyncWatchAction = async (
						device: Mobile.IDevice,
					) => {
						if (++watchActions === 1) {
							throw new Error("app not running");
						}
						return {
							modifiedFilesData: <any[]>[],
							isFullSync: false,
							useHotModuleReload: true,
							deviceAppData: {
								appIdentifier,
								device,
								platform: device.deviceInfo.platform,
							},
						};
					};
					liveSyncService.syncAfterInstall = async (device: Mobile.IDevice) => {
						afterInstall.push(device.deviceInfo.identifier);
					};
				}
			});

			for (const target of [androidEmulator, iOSSimulator, iOSDevice]) {
				it(`delivers dev-server.json again to ${target.deviceInfo.identifier}`, async () => {
					await run([target]);

					await syncChange(target);

					assert.deepStrictEqual(afterInstall, [target.deviceInfo.identifier]);
					assert.equal(watchActions, 2);
				});
			}

			it("delivers dev-server.json on the next sync when the delivery after a reinstall failed", async () => {
				await run([androidEmulator]);
				const deliver = injector.resolve(
					"androidLiveSyncService",
				).syncAfterInstall;
				let failDelivery = true;
				injector.resolve("androidLiveSyncService").syncAfterInstall = async (
					device: Mobile.IDevice,
				) => {
					await deliver(device);
					if (failDelivery) {
						throw new Error("socket closed");
					}
				};

				await syncChange(androidEmulator);
				reinstalls = false;
				failDelivery = false;
				await syncChange(androidEmulator);
				await syncChange(androidEmulator);

				assert.deepStrictEqual(afterInstall, [
					"emulator-5554",
					"emulator-5554",
				]);
			});

			it("delivers nothing when nothing was reinstalled", async () => {
				reinstalls = false;
				await run([iOSSimulator]);

				await syncChange(iOSSimulator);

				assert.deepStrictEqual(afterInstall, []);
				assert.equal(watchActions, 2);
			});

			it("delivers nothing for a @nativescript/vite without dev-server.json", async () => {
				devServerFilePlatforms = [];
				await run([iOSSimulator]);

				await syncChange(iOSSimulator);

				assert.deepStrictEqual(afterInstall, []);
				assert.equal(watchActions, 2);
			});
		});

		describe("a bundler's sync-only change", () => {
			let watchInfos: any[];
			let refreshed: number;

			beforeEach(() => {
				watchInfos = [];
				refreshed = 0;
				(<any>runController).refreshApplication = async () => {
					refreshed++;
				};
				for (const name of ["iOSLiveSyncService", "androidLiveSyncService"]) {
					injector.resolve(name).liveSyncWatchAction = async (
						_device: Mobile.IDevice,
						watchInfo: any,
					) => {
						watchInfos.push({ ...watchInfo });
						return {};
					};
				}
			});

			for (const target of [androidEmulator, iOSSimulator]) {
				it(`copies the files to ${target.deviceInfo.identifier} and removes the stale ones without refreshing or restarting the app`, async () => {
					await run([target]);
					restarted.length = 0;
					refreshed = 0;
					watchInfos = [];
					const projectData = injector
						.resolve("projectDataService")
						.getProjectData(projectDir);

					await (<any>runController).syncChangedDataOnDevices(
						{
							files: ["/platform/app/app/ns-vite-dev-snapshot/main.mjs"],
							staleFiles: [],
							removedFiles: ["/platform/app/app/ns-vite-dev-snapshot/old.mjs"],
							hasOnlyHotUpdateFiles: true,
							hasNativeChanges: false,
							syncOnly: true,
							hmrData: { hash: "", fallbackFiles: [] },
							platform: target.deviceInfo.platform,
						},
						projectData,
						hmrLiveSyncInfo,
					);

					assert.lengthOf(watchInfos, 1);
					assert.deepStrictEqual(watchInfos[0].filesToSync, [
						"/platform/app/app/ns-vite-dev-snapshot/main.mjs",
					]);
					assert.deepStrictEqual(watchInfos[0].filesToRemove, [
						"/platform/app/app/ns-vite-dev-snapshot/old.mjs",
					]);
					assert.equal(refreshed, 0);
					assert.deepStrictEqual(restarted, []);
				});
			}

			it("warns without a run error when the copy fails", async () => {
				await run([iOSSimulator]);
				const errors: unknown[] = [];
				const stoppedEvents: unknown[] = [];
				runController.on(RunOnDeviceEvents.runOnDeviceError, (error) =>
					errors.push(error),
				);
				runController.on(RunOnDeviceEvents.runOnDeviceStopped, (data) =>
					stoppedEvents.push(data),
				);
				injector.resolve("iOSLiveSyncService").liveSyncWatchAction =
					async () => {
						throw new Error("device disconnected");
					};
				const warnings: string[] = [];
				injector.resolve("logger").warn = (message: string) =>
					warnings.push(message);

				await (<any>runController).syncChangedDataOnDevices(
					{
						files: ["/platform/app/app/ns-vite-dev-snapshot/main.mjs"],
						staleFiles: [],
						hasOnlyHotUpdateFiles: true,
						hasNativeChanges: false,
						syncOnly: true,
						hmrData: { hash: "", fallbackFiles: [] },
						platform: "ios",
					},
					injector.resolve("projectDataService").getProjectData(projectDir),
					hmrLiveSyncInfo,
				);

				assert.deepStrictEqual(errors, []);
				assert.deepStrictEqual(stoppedEvents, []);
				assert.lengthOf(warnings, 1);
				assert.include(warnings[0], "device disconnected");
			});

			it("delivers dev-server.json first when the delivery after an install failed", async () => {
				await run([iOSSimulator]);
				const id = iOSSimulator.deviceInfo.identifier;
				const pending: Set<string> = (<any>runController)
					.pendingSyncAfterInstall;
				const syncOnlyChange = () =>
					(<any>runController).syncChangedDataOnDevices(
						{
							files: ["/platform/app/app/fonts/a.ttf"],
							staleFiles: [],
							hasOnlyHotUpdateFiles: true,
							hasNativeChanges: false,
							syncOnly: true,
							hmrData: { hash: "", fallbackFiles: [] },
							platform: "ios",
						},
						injector.resolve("projectDataService").getProjectData(projectDir),
						hmrLiveSyncInfo,
					);
				let deliveries = 0;
				let failDelivery = true;
				injector.resolve("iOSLiveSyncService").syncAfterInstall = async () => {
					deliveries++;
					if (failDelivery) {
						throw new Error("socket closed");
					}
				};
				pending.add(id);
				refreshed = 0;

				await syncOnlyChange();
				assert.isTrue(pending.has(id));

				failDelivery = false;
				await syncOnlyChange();
				await syncOnlyChange();

				assert.isFalse(pending.has(id));
				assert.equal(deliveries, 2);
				assert.equal(refreshed, 0);
			});

			it("deletes the bundler's removed files, not the watcher's stale ones, in a regular sync it merged into", async () => {
				await run([iOSSimulator]);
				watchInfos = [];
				const change = {
					hasOnlyHotUpdateFiles: false,
					hasNativeChanges: false,
					hmrData: <any>null,
					platform: "ios",
				};
				const merged = (<any>runController).mergeFilesChangeEvents(
					{
						...change,
						files: [],
						staleFiles: [],
						removedFiles: ["/app/manifest.json", "/app/rewritten.mjs"],
						syncOnly: true,
					},
					{
						...change,
						files: ["/app/rewritten.mjs"],
						staleFiles: ["/app/stale.mjs"],
					},
				);

				await (<any>runController).syncChangedDataOnDevices(
					merged,
					injector.resolve("projectDataService").getProjectData(projectDir),
					hmrLiveSyncInfo,
				);

				assert.isFalse(merged.syncOnly);
				assert.deepStrictEqual(watchInfos[0].filesToRemove, [
					"/app/manifest.json",
				]);
			});

			it("merges into a pending change as a regular sync unless both are sync-only", () => {
				const merge = (a: any, b: any) =>
					(<any>runController).mergeFilesChangeEvents(a, b).syncOnly;
				const event = (syncOnly?: boolean) => ({
					files: <string[]>[],
					platform: "ios",
					syncOnly,
				});

				assert.isTrue(merge(event(true), event(true)));
				assert.isFalse(merge(event(true), event()));
				assert.isFalse(merge(event(), event(true)));
			});
		});

		it("skips adb reverse when the user opts out", async () => {
			process.env.NS_HMR_NO_ADB_REVERSE = "1";

			await run([androidEmulator]);

			assert.deepStrictEqual(adbCalls, []);
			assert.equal(
				JSON.parse(filesAtFullSync["emulator-5554"]).origin,
				"http://10.0.2.2:5173",
			);
		});

		it("keeps the bundle's origin and the bundler env for a @nativescript/vite without dev-server.json", async () => {
			devServerFilePlatforms = [];

			await run([iOSDevice, androidEmulator]);

			assert.deepStrictEqual(openedFor, []);
			assert.deepStrictEqual(filesAtFullSync, {
				myiOSDevice: null,
				"emulator-5554": null,
			});
			assert.equal(process.env.NS_ADB_REVERSE_READY, "1");
			assert.equal(process.env.NS_DEVICE_SERIAL, "emulator-5554");
			assert.equal(process.env.NS_ADB_PATH, "adb");
			assert.include(events, "adb reverse tcp:5173 tcp:5173");
			assert.isBelow(
				events.indexOf("adb reverse tcp:5173 tcp:5173"),
				events.indexOf("prepare android"),
			);
		});

		it("chooses no origin without HMR", async () => {
			await run([iOSDevice], liveSyncInfo);

			assert.deepStrictEqual(openedFor, []);
			assert.deepStrictEqual(filesAtFullSync, { myiOSDevice: null });
		});

		it("opens a new tunnel for a device whose tunnel drops, rewrites its file and restarts only its app", async () => {
			await run([iOSDevice, secondIOSDevice]);
			restarted = [];
			const before = injector
				.get(DevServerOriginService)
				.getOrigin("mySecondiOSDevice");

			delete tunnelAddresses.myiOSDevice;
			await tunnelLost("myiOSDevice");

			assert.deepStrictEqual(openedFor, [
				"myiOSDevice",
				"mySecondiOSDevice",
				"myiOSDevice",
			]);
			assert.lengthOf(rewritten, 1);
			assert.equal(rewritten[0].device, "myiOSDevice");
			assert.equal(
				JSON.parse(rewritten[0].file).origin,
				"http://[fd00::3]:5173",
			);
			assert.deepStrictEqual(restarted, ["myiOSDevice"]);
			assert.equal(
				injector.get(DevServerOriginService).getOrigin("mySecondiOSDevice"),
				before,
			);
		});

		it("moves a device to the LAN when no new tunnel comes up", async () => {
			await run([iOSDevice]);
			restarted = [];
			injector.get(IOSDeviceTunnelService).open = async () => null;

			delete tunnelAddresses.myiOSDevice;
			await tunnelLost("myiOSDevice");

			assert.equal(
				JSON.parse(rewritten[0].file).origin,
				`http://${lanAddress}:5173`,
			);
			assert.deepStrictEqual(restarted, ["myiOSDevice"]);
		});

		it("opens at most one new tunnel a minute for a device, then uses the LAN", async () => {
			await run([iOSDevice]);

			delete tunnelAddresses.myiOSDevice;
			await tunnelLost("myiOSDevice");
			delete tunnelAddresses.myiOSDevice;
			await tunnelLost("myiOSDevice");

			assert.deepStrictEqual(openedFor, ["myiOSDevice", "myiOSDevice"]);
			assert.deepStrictEqual(
				rewritten.map((r) => JSON.parse(r.file).origin),
				["http://[fd00::2]:5173", `http://${lanAddress}:5173`],
			);
		});

		it("acts on a tunnel lost during the initial sync", async () => {
			let lossDuringSync: Promise<void>;
			const iOSLiveSyncService = injector.resolve("iOSLiveSyncService");
			const fullSync = iOSLiveSyncService.fullSync;
			iOSLiveSyncService.fullSync = async (syncInfo: IFullSyncInfo) => {
				const result = await fullSync(syncInfo);
				injector.get(IOSDeviceTunnelService).open = async () => null;
				delete tunnelAddresses.myiOSDevice;
				lossDuringSync = tunnelLost("myiOSDevice");
				return result;
			};

			await run([iOSDevice]);
			await lossDuringSync;

			assert.equal(
				JSON.parse(rewritten[0].file).origin,
				`http://${lanAddress}:5173`,
			);
		});

		it("leaves a device alone when its origin does not change", async () => {
			process.env.NS_HMR_HOST = "dev.example.test";
			await run([iOSDevice]);
			restarted = [];

			await tunnelLost("myiOSDevice");

			assert.deepStrictEqual(rewritten, []);
			assert.deepStrictEqual(restarted, []);
		});

		it("ignores a tunnel loss for a device on the bundle-baked origin", async () => {
			devServerFilePlatforms = [];
			await run([iOSDevice]);
			restarted = [];

			await tunnelLost("myiOSDevice");

			assert.deepStrictEqual(rewritten, []);
			assert.deepStrictEqual(restarted, []);
		});

		it("forgets the origin and closes the tunnel of a device that stops", async () => {
			await run([iOSDevice]);

			await runController.stop({
				projectDir,
				deviceIdentifiers: ["myiOSDevice"],
			});

			assert.deepStrictEqual(closed, ["myiOSDevice"]);
			assert.isNull(
				injector.get(DevServerOriginService).getDevServerFile("myiOSDevice"),
			);
		});
	});

	describe("restartApplication", () => {
		let restartedApps: Array<{ device: string; isFullSync: boolean }> = null;
		let infoMessages: string[] = null;

		beforeEach(() => {
			restartedApps = [];
			infoMessages = [];

			const logger = injector.resolve("logger");
			logger.info = (message: string) => infoMessages.push(message);

			for (const service of ["iOSLiveSyncService", "androidLiveSyncService"]) {
				const liveSyncService = injector.resolve(service);
				liveSyncService.getAppData = async (syncInfo: IFullSyncInfo) => ({
					appIdentifier,
					device: syncInfo.device,
					platform: syncInfo.device.deviceInfo.platform,
				});
				liveSyncService.shouldRestart = async () => false;
				liveSyncService.tryRefreshApplication = async () => true;
				liveSyncService.restartApplication = async (
					_projectData: any,
					liveSyncResultInfo: ILiveSyncResultInfo,
				) => {
					restartedApps.push({
						device:
							liveSyncResultInfo.deviceAppData.device.deviceInfo.identifier,
						isFullSync: liveSyncResultInfo.isFullSync,
					});
				};
			}
		});

		function startSession(
			descriptors: ILiveSyncDeviceDescriptor[],
			devices: Mobile.IDevice[],
		): void {
			mockDevicesService(injector, devices);
			injector.resolve("liveSyncProcessDataService").persistData(
				projectDir,
				descriptors,
				devices.map((device) => device.deviceInfo.platform),
				liveSyncInfo,
			);
		}

		it("restarts the app on every device of the session", async () => {
			startSession(
				[iOSDeviceDescriptor, androidDeviceDescriptor],
				[iOSDevice, androidDevice],
			);

			await runController.restartApplication({ projectDir });

			assert.deepStrictEqual(restartedApps, [
				{ device: "myiOSDevice", isFullSync: false },
				{ device: "myAndroidDevice", isFullSync: false },
			]);
		});

		it("restarts the app only on the devices it was asked for", async () => {
			startSession(
				[iOSDeviceDescriptor, androidDeviceDescriptor],
				[iOSDevice, androidDevice],
			);

			await runController.restartApplication({
				projectDir,
				deviceIdentifiers: ["myAndroidDevice"],
			});

			assert.deepStrictEqual(restartedApps, [
				{ device: "myAndroidDevice", isFullSync: false },
			]);
		});

		it("neither prepares nor builds", async () => {
			startSession([iOSDeviceDescriptor], [iOSDevice]);
			prepareData = null;

			await runController.restartApplication({ projectDir });

			assert.isNull(prepareData);
			assert.lengthOf(restartedApps, 1);
		});

		it("re-attaches the debugger of a debug session", async () => {
			const attached: string[] = [];
			injector.resolve(
				"debugController",
			).enableDebuggingCoreWithoutWaitingCurrentAction = async (
				_projectDir: string,
				deviceIdentifier: string,
			) => {
				attached.push(deviceIdentifier);
			};

			startSession(
				[<any>{ ...iOSDeviceDescriptor, debuggingEnabled: true }],
				[iOSDevice],
			);

			await runController.restartApplication({ projectDir });

			assert.deepStrictEqual(attached, ["myiOSDevice"]);
		});

		it("says so rather than restarting when the session has stopped", async () => {
			startSession([iOSDeviceDescriptor], [iOSDevice]);
			await runController.stop({ projectDir });
			infoMessages = [];

			await runController.restartApplication({ projectDir });

			assert.lengthOf(restartedApps, 0);
			assert.deepStrictEqual(infoMessages, [
				"There is no running application to restart. Start a run or debug session first.",
			]);
		});

		it("says so rather than restarting when no device matches", async () => {
			startSession([iOSDeviceDescriptor], [iOSDevice]);
			infoMessages = [];

			await runController.restartApplication({
				projectDir,
				deviceIdentifiers: ["someOtherDevice"],
			});

			assert.lengthOf(restartedApps, 0);
			assert.deepStrictEqual(infoMessages, [
				"There is no device to restart the application on.",
			]);
		});

		it("skips a device stopped while the restart waited its turn", async () => {
			startSession(
				[iOSDeviceDescriptor, androidDeviceDescriptor],
				[iOSDevice, androidDevice],
			);
			const persisted = injector
				.resolve("liveSyncProcessDataService")
				.getPersistedData(projectDir);
			let release: () => void;
			persisted.actionsChain = new Promise<void>((resolve) => {
				release = resolve;
			});

			const restarting = runController.restartApplication({ projectDir });
			await new Promise((resolve) => setImmediate(resolve));
			_.remove(
				persisted.deviceDescriptors,
				(descriptor: ILiveSyncDeviceDescriptor) =>
					descriptor.identifier === "myAndroidDevice",
			);
			release();
			await restarting;

			assert.deepStrictEqual(restartedApps, [
				{ device: "myiOSDevice", isFullSync: false },
			]);
		});

		describe("requested by the bundler", () => {
			let bundlerCompilerService: EventEmitter = null;

			beforeEach(async () => {
				bundlerCompilerService = injector.resolve("bundlerCompilerService");
				mockDevicesService(injector, []);
				await runController.run({ liveSyncInfo, deviceDescriptors: [] });

				startSession(
					[iOSDeviceDescriptor, androidDeviceDescriptor],
					[iOSDevice, androidDevice],
				);
				injector.resolve("devicesService").getDevicesForPlatform = (
					platform: string,
				) =>
					[iOSDevice, androidDevice].filter(
						(device) => device.deviceInfo.platform === platform,
					);
				infoMessages = [];
			});

			async function requestRestart(platform: string, reason: string) {
				bundlerCompilerService.emit(BUNDLER_APP_RESTART_REQUESTED, {
					projectDir,
					platform,
					reason,
				});
				await injector
					.resolve("liveSyncProcessDataService")
					.getPersistedData(projectDir).actionsChain;
			}

			it("restarts the app only on the session's devices of that platform", async () => {
				await requestRestart("android", "vite.config.ts changed");

				assert.deepStrictEqual(restartedApps, [
					{ device: "myAndroidDevice", isFullSync: false },
				]);
				assert.deepStrictEqual(infoMessages, [
					"Restarting the app on android: vite.config.ts changed",
				]);
			});

			it("restarts nothing when the session has no device of that platform", async () => {
				const persisted = injector
					.resolve("liveSyncProcessDataService")
					.getPersistedData(projectDir);
				_.remove(
					persisted.deviceDescriptors,
					(descriptor: ILiveSyncDeviceDescriptor) =>
						descriptor.identifier === "myAndroidDevice",
				);

				await requestRestart("android", "vite.config.ts changed");

				assert.lengthOf(restartedApps, 0);
				assert.lengthOf(infoMessages, 0);
			});

			it("waits for the action already running on the session", async () => {
				const persisted = injector
					.resolve("liveSyncProcessDataService")
					.getPersistedData(projectDir);
				let release: () => void;
				persisted.actionsChain = new Promise<void>((resolve) => {
					release = resolve;
				});

				const restarting = requestRestart("ios", "app.ts changed");
				await new Promise((resolve) => setImmediate(resolve));
				assert.lengthOf(restartedApps, 0);

				release();
				await restarting;

				assert.deepStrictEqual(restartedApps, [
					{ device: "myiOSDevice", isFullSync: false },
				]);
			});

			it("stops listening once the session stops", async () => {
				await runController.stop({ projectDir });

				assert.strictEqual(
					bundlerCompilerService.listenerCount(BUNDLER_APP_RESTART_REQUESTED),
					0,
				);
			});
		});
	});

	describe("stopRunOnDevices", () => {
		const testCases = [
			{
				name: "stops LiveSync operation for all devices and emits liveSyncStopped for all of them when stopLiveSync is called without deviceIdentifiers",
				currentDeviceIdentifiers: ["device1", "device2", "device3"],
				expectedDeviceIdentifiers: ["device1", "device2", "device3"],
			},
			{
				name: "stops LiveSync operation for all devices and emits liveSyncStopped for all of them when stopLiveSync is called without deviceIdentifiers (when a single device is attached)",
				currentDeviceIdentifiers: ["device1"],
				expectedDeviceIdentifiers: ["device1"],
			},
			{
				name: "stops LiveSync operation for specified devices and emits liveSyncStopped for each of them (when a single device is attached)",
				currentDeviceIdentifiers: ["device1"],
				expectedDeviceIdentifiers: ["device1"],
				deviceIdentifiersToBeStopped: ["device1"],
			},
			{
				name: "stops LiveSync operation for specified devices and emits liveSyncStopped for each of them",
				currentDeviceIdentifiers: ["device1", "device2", "device3"],
				expectedDeviceIdentifiers: ["device1", "device3"],
				deviceIdentifiersToBeStopped: ["device1", "device3"],
			},
			{
				name: "does not raise liveSyncStopped event for device, which is not currently being liveSynced",
				currentDeviceIdentifiers: ["device1", "device2", "device3"],
				expectedDeviceIdentifiers: ["device1"],
				deviceIdentifiersToBeStopped: ["device1", "device4"],
			},
			{
				name: "stops LiveSync operation for all devices when stop method is called with empty array",
				currentDeviceIdentifiers: ["device1", "device2", "device3"],
				expectedDeviceIdentifiers: ["device1", "device2", "device3"],
				deviceIdentifiersToBeStopped: [],
			},
		];

		for (const testCase of testCases) {
			it(testCase.name, async () => {
				const liveSyncProcessDataService = injector.resolve(
					"liveSyncProcessDataService",
				);
				(<any>liveSyncProcessDataService).persistData(
					projectDir,
					testCase.currentDeviceIdentifiers.map(
						(identifier) => <any>{ identifier },
					),
					["ios"],
				);

				const emittedDeviceIdentifiersForLiveSyncStoppedEvent: string[] = [];

				runController.on(RunOnDeviceEvents.runOnDeviceStopped, (data: any) => {
					assert.equal(data.projectDir, projectDir);
					emittedDeviceIdentifiersForLiveSyncStoppedEvent.push(
						data.deviceIdentifier,
					);
				});

				await runController.stop({
					projectDir,
					deviceIdentifiers: testCase.deviceIdentifiersToBeStopped,
				});

				assert.deepStrictEqual(
					emittedDeviceIdentifiersForLiveSyncStoppedEvent,
					testCase.expectedDeviceIdentifiers,
				);
			});
		}
	});
});
