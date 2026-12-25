import { assert } from "chai";
import { EventEmitter } from "events";
import { InjectorStub } from "../stubs";
import { LiveSyncCommandHelper } from "../../lib/helpers/livesync-command-helper";
import { ErrorCodes } from "../../lib/common/enums";
import { RunOnDeviceEvents } from "../../lib/constants";

const device = (identifier: string, platform: string = "iOS"): any => ({
	deviceInfo: { identifier, platform },
	isEmulator: false,
});

function createTestInjector(attached: any[]) {
	const injector = new InjectorStub();
	const runController = Object.assign(new EventEmitter(), {
		stops: <any[]>[],
		runs: <any[]>[],
		deviceDescriptors: attached.map((d: any) => ({
			identifier: d.deviceInfo.identifier,
		})),
		getDeviceDescriptors: (_data?: any) => runController.deviceDescriptors,
		stop: async (data: any): Promise<void> =>
			void runController.stops.push(data),
		run: async (data: any): Promise<void> => void runController.runs.push(data),
	});

	injector.register("options", {
		argv: {},
		watch: true,
	});
	injector.register("projectData", { projectDir: "/project" });
	injector.register("runController", runController);
	injector.register("devicesService", {
		initialize: async (): Promise<void> => undefined,
		getDeviceInstances: () => attached,
	});
	injector.register("buildDataService", {
		getBuildData: (projectDir: string, platform: string, data: any) => ({
			...data,
			projectDir,
			platform,
		}),
	});
	injector.register("androidBundleValidatorHelper", {
		validateDeviceApiLevel: (): void => undefined,
	});
	injector.register("buildController", { build: async () => "/package" });
	injector.register("deployController", {});
	injector.register("iosDeviceOperations", {
		setShouldDispose: (): void => undefined,
	});
	injector.register("iOSSimulatorLogProvider", {
		setShouldDispose: (): void => undefined,
	});
	injector.register("analyticsService", {
		setShouldDispose: (): void => undefined,
	});
	injector.register("cleanupService", {
		setShouldDispose: (): void => undefined,
	});
	injector.register("mobileHelper", {
		isApplePlatform: () => true,
		platformNames: ["iOS", "Android"],
	});
	injector.register("liveSyncCommandHelper", LiveSyncCommandHelper);

	return { injector, runController };
}

const identifiers = (descriptors: any[]): string[] =>
	descriptors.map((descriptor) => descriptor.identifier);

describe("LiveSyncCommandHelper", () => {
	describe("getDeviceInstances", () => {
		const attached = [
			device("phone", "iOS"),
			device("android", "Android"),
			device("vision", "visionOS"),
			device("tv", "tvOS"),
		];

		it("leaves tvOS devices out when no platform is given", async () => {
			const { injector } = createTestInjector(attached);
			const devices = await injector
				.resolve("liveSyncCommandHelper")
				.getDeviceInstances();

			assert.deepEqual(
				devices.map((d: any) => d.deviceInfo.identifier),
				["phone", "android", "vision"],
			);
		});

		it("returns tvOS devices for the tvOS platform", async () => {
			const { injector } = createTestInjector(attached);
			const devices = await injector
				.resolve("liveSyncCommandHelper")
				.getDeviceInstances("tvOS");

			assert.deepEqual(
				devices.map((d: any) => d.deviceInfo.identifier),
				["tv"],
			);
		});
	});

	describe("executeLiveSyncOperation with restartLiveSync", () => {
		it("restarts only the devices the session was given, not every attached one", async () => {
			const attached = [device("picked"), device("other")];
			const { injector, runController } = createTestInjector(attached);
			const helper = injector.resolve("liveSyncCommandHelper");

			await helper.executeLiveSyncOperation([attached[0]], "iOS", {
				restartLiveSync: true,
			});

			assert.lengthOf(runController.stops, 1);
			assert.deepEqual(runController.stops[0].deviceIdentifiers, ["picked"]);
			assert.lengthOf(runController.runs, 1);
			assert.deepEqual(identifiers(runController.runs[0].deviceDescriptors), [
				"picked",
			]);
		});

		it("drops a session device that is no longer attached", async () => {
			const gone = device("gone");
			const attached = [device("picked")];
			const { injector, runController } = createTestInjector(attached);
			const helper = injector.resolve("liveSyncCommandHelper");

			await helper.executeLiveSyncOperation([attached[0], gone], "iOS", {
				restartLiveSync: true,
			});

			assert.deepEqual(identifiers(runController.runs[0].deviceDescriptors), [
				"picked",
			]);
		});
	});

	describe("executeLiveSyncOperation runOnDeviceStopped handling", () => {
		const originalExit = process.exit;

		afterEach(() => {
			process.exit = originalExit;
		});

		it("exits with ALL_DEVICES_DISCONNECTED when initial sync emits runOnDeviceStopped during run()", async () => {
			const attached = [device("phone")];
			const { injector, runController } = createTestInjector(attached);
			const helper = injector.resolve("liveSyncCommandHelper");
			const exitCodes: number[] = [];
			(process.exit as any) = (code: number) => {
				exitCodes.push(code);
			};

			runController.run = async () => {
				runController.emit(RunOnDeviceEvents.runOnDeviceStopped, {
					projectDir: "/project",
					deviceIdentifier: "phone",
					keepProcessAlive: false,
				});
			};

			await helper.executeLiveSyncOperation(attached, "iOS", {});
			await new Promise((resolve) => setImmediate(resolve));

			assert.deepEqual(exitCodes, [ErrorCodes.ALL_DEVICES_DISCONNECTED]);
		});

		it("does not exit when a stopped device remains attached", async () => {
			const attached = [device("phone"), device("other")];
			const { injector, runController } = createTestInjector(attached);
			const helper = injector.resolve("liveSyncCommandHelper");
			const exitCodes: number[] = [];
			(process.exit as any) = (code: number) => {
				exitCodes.push(code);
			};

			runController.run = async () => {
				runController.emit(RunOnDeviceEvents.runOnDeviceStopped, {
					projectDir: "/project",
					deviceIdentifier: "phone",
					keepProcessAlive: false,
				});
			};

			await helper.executeLiveSyncOperation(attached, "iOS", {});
			await new Promise((resolve) => setImmediate(resolve));

			assert.deepEqual(exitCodes, []);
		});

		it("stays alive for the first failing session device and exits when the last session device fails", async () => {
			const attached = [device("phone1"), device("phone2")];
			const { injector, runController } = createTestInjector(attached);
			const helper = injector.resolve("liveSyncCommandHelper");
			const exitCodes: number[] = [];
			(process.exit as any) = (code: number) => {
				exitCodes.push(code);
			};

			runController.run = async () => {
				runController.deviceDescriptors = [{ identifier: "phone2" }];
				runController.emit(RunOnDeviceEvents.runOnDeviceStopped, {
					projectDir: "/project",
					deviceIdentifier: "phone1",
					keepProcessAlive: false,
				});
				assert.deepEqual(exitCodes, []);

				runController.deviceDescriptors = [];
				runController.emit(RunOnDeviceEvents.runOnDeviceStopped, {
					projectDir: "/project",
					deviceIdentifier: "phone2",
					keepProcessAlive: false,
				});
			};

			await helper.executeLiveSyncOperation(attached, "iOS", {});
			await new Promise((resolve) => setImmediate(resolve));

			assert.deepEqual(exitCodes, [ErrorCodes.ALL_DEVICES_DISCONNECTED]);
		});

		it("does not exit when keepProcessAlive is true", async () => {
			const attached = [device("phone")];
			const { injector, runController } = createTestInjector(attached);
			const helper = injector.resolve("liveSyncCommandHelper");
			const exitCodes: number[] = [];
			(process.exit as any) = (code: number) => {
				exitCodes.push(code);
			};

			runController.run = async () => {
				runController.emit(RunOnDeviceEvents.runOnDeviceStopped, {
					projectDir: "/project",
					deviceIdentifier: "phone",
					keepProcessAlive: true,
				});
			};

			await helper.executeLiveSyncOperation(attached, "iOS", {});
			await new Promise((resolve) => setImmediate(resolve));

			assert.deepEqual(exitCodes, []);
		});

		it("detaches the listener and propagates when run() rejects unexpectedly", async () => {
			const attached = [device("phone")];
			const { injector, runController } = createTestInjector(attached);
			const helper = injector.resolve("liveSyncCommandHelper");
			const expectedError = new Error("run failed");

			runController.deviceDescriptors = [];
			runController.run = async () => {
				throw expectedError;
			};

			let actualError: Error;
			try {
				await helper.executeLiveSyncOperation(attached, "iOS", {});
			} catch (err) {
				actualError = err;
			}

			assert.strictEqual(actualError, expectedError);
			assert.equal(
				runController.listenerCount(RunOnDeviceEvents.runOnDeviceStopped),
				0,
			);
		});

		it("keeps the listener attached and propagates when run() rejects while active session descriptors remain", async () => {
			const attached = [device("phone")];
			const { injector, runController } = createTestInjector(attached);
			const helper = injector.resolve("liveSyncCommandHelper");
			const expectedError = new Error("run failed");
			const exitCodes: number[] = [];
			(process.exit as any) = (code: number) => {
				exitCodes.push(code);
			};

			runController.run = async () => {
				throw expectedError;
			};

			let actualError: Error;
			try {
				await helper.executeLiveSyncOperation(attached, "iOS", {});
			} catch (err) {
				actualError = err;
			}

			assert.strictEqual(actualError, expectedError);
			assert.equal(
				runController.listenerCount(RunOnDeviceEvents.runOnDeviceStopped),
				1,
			);

			runController.deviceDescriptors = [];
			runController.emit(RunOnDeviceEvents.runOnDeviceStopped, {
				projectDir: "/project",
				deviceIdentifier: "phone",
				keepProcessAlive: false,
			});
			await new Promise((resolve) => setImmediate(resolve));

			assert.deepEqual(exitCodes, [ErrorCodes.ALL_DEVICES_DISCONNECTED]);
		});
	});
});
