import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assert } from "chai";
import { quote } from "../../../lib/common/mobile/harmonyos/hdc";
import { findDevEco } from "../../../lib/common/mobile/harmonyos/deveco";
import {
	HarmonyOSDeviceDiscovery,
	parseTargets,
} from "../../../lib/common/mobile/harmonyos/harmonyos-device-discovery";
import {
	HARMONYOS_FILES_DIR,
	HarmonyOSDeviceFileSystem,
} from "../../../lib/common/mobile/harmonyos/harmonyos-device-file-system";
import { HarmonyOSDevice } from "../../../lib/common/mobile/harmonyos/harmonyos-device";
import { HarmonyOSApplicationManager } from "../../../lib/common/mobile/harmonyos/harmonyos-application-manager";
import { HarmonyOSDeviceDebugService } from "../../../lib/services/harmonyos-device-debug-service";
import { DeviceDiscoveryEventNames } from "../../../lib/common/constants";
import * as stubs from "../../stubs";
import { failure, fakeHdc } from "./fake-hdc";

const appId = "org.nativescript.demo";
const ROOT = "uid=0(root) gid=0(root)\n";
const SHELL = "uid=2000(shell) gid=2000(shell)\n";
const STARTED = "start ability successfully.\n";
const BUNDLE = `${appId}:\n${JSON.stringify({
	mainEntry: "entry",
	hapModuleInfos: [
		{ moduleName: "other", mainElementName: "Other" },
		{ moduleName: "entry", mainElementName: "MainAbility" },
	],
})}`;

let previousHdc: string;
let root: string;

beforeEach(() => {
	previousHdc = process.env.HDC;
	root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-harmonyos-test-"));
});

afterEach(() => {
	if (previousHdc === undefined) {
		delete process.env.HDC;
	} else {
		process.env.HDC = previousHdc;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

describe("hdc", () => {
	it("fails when the output says so, whatever the exit code", async () => {
		const { hdc } = fakeHdc([
			[/^uninstall/, "[Fail]ExecuteCommand need connect-key?\r\n"],
			[/^shell/, "it said [Fail] in passing\n"],
		]);
		assert.equal(
			await failure(hdc.run(["uninstall", appId])),
			"[Fail]ExecuteCommand need connect-key?",
		);
		assert.include(await hdc.shell("cat log"), "in passing");
	});

	it("quotes for the device's shell", () => {
		assert.equal(quote("it's $HOME"), `'it'\\''s $HOME'`);
	});

	it("finds DevEco Studio and the command line tools", () => {
		assert.isUndefined(findDevEco({ DEVECO_HOME: root }));

		const studio = path.join(root, "studio");
		fs.mkdirSync(path.join(studio, "Contents", "sdk"), { recursive: true });
		fs.mkdirSync(path.join(studio, "Contents", "tools"), { recursive: true });
		const found = findDevEco({ DEVECO_HOME: studio });
		assert.equal(found.home, path.join(studio, "Contents"));
		assert.include(found.ohpm, path.join("Contents", "tools", "ohpm", "bin"));

		const tools = path.join(root, "command-line-tools");
		fs.mkdirSync(path.join(tools, "sdk"), { recursive: true });
		assert.include(
			findDevEco({ DEVECO_HOME: tools }).hvigorw,
			path.join("command-line-tools", "hvigor", "bin"),
		);
	});
});

describe("HarmonyOSDeviceDiscovery", () => {
	it("parses the targets of hdc", () => {
		assert.deepEqual(
			parseTargets(
				"FMR0223\t\tUSB\tConnected\tlocalhost\thdc\n" +
					"127.0.0.1:5555\t\tTCP\tOffline\tlocalhost\thdc\n" +
					"COM3\t\tUART\tReady\tlocalhost\thdc\n[Empty]\n",
			),
			[
				{ id: "FMR0223", connection: "USB", status: "Connected" },
				{ id: "127.0.0.1:5555", connection: "TCP", status: "Offline" },
			],
		);
	});

	it("reports devices once, and when they change or leave", async () => {
		let targets = "";
		const { calls, childProcess } = fakeHdc([
			[/^list targets/, () => targets],
			[
				/param get/,
				"SGT-AL00\nMate\nSGT-AL00 5.0.0.102(C00E100)\nGet parameter fail! errNum\nphone\narm64-v8a\n",
			],
		]);
		const discovery = new HarmonyOSDeviceDiscovery(
			childProcess,
			<any>{ isHarmonyOSPlatform: (p: string) => p === "harmonyos" },
			new stubs.LoggerStub(),
			<any>{},
			<any>{},
			<any>{ getRunningEmulatorImageIdentifier: async () => "Phone" },
		);
		const events: string[] = [];
		let info: Mobile.IDeviceInfo;
		let arch: string;
		discovery.on(
			DeviceDiscoveryEventNames.DEVICE_FOUND,
			(device: Mobile.IDevice) => {
				info = device.deviceInfo;
				arch = (device as HarmonyOSDevice).arch;
				events.push(`+${info.status}`);
			},
		);
		discovery.on(DeviceDiscoveryEventNames.DEVICE_LOST, () => events.push("-"));
		const look = async (state: string) => {
			targets = state && `FMR0223\t\tUSB\t${state}\tlocalhost\thdc\n`;
			await discovery.startLookingForDevices();
		};

		await look("Unauthorized");
		assert.include(info.errorHelp, "unauthorized");
		await look("Connected");
		await look("Connected");
		assert.include(info, {
			identifier: "FMR0223",
			displayName: "Mate",
			model: "SGT-AL00",
			version: "5.0.0.102",
			platform: "HarmonyOS",
			type: "Device",
			errorHelp: null,
		});
		assert.isUndefined(info.imageIdentifier);
		assert.equal(arch, "arm64");
		await look("");
		assert.deepEqual(events, ["+Unreachable", "-", "+Connected", "-"]);

		targets = "127.0.0.1:5555\t\tTCP\tConnected\tlocalhost\thdc\n";
		await discovery.startLookingForDevices();
		assert.include(info, { type: "Emulator", imageIdentifier: "Phone" });

		calls.length = 0;
		await discovery.startLookingForDevices(<any>{ platform: "android" });
		assert.deepEqual(calls, []);
	});
});

describe("HarmonyOSDeviceFileSystem", () => {
	const file = (name: string, content = name) => {
		const local = path.join(root, name.replace(/\//g, "_"));
		fs.writeFileSync(local, content);
		return {
			getLocalPath: () => local,
			getDevicePath: () => `${HARMONYOS_FILES_DIR}/${name}`,
		};
	};
	const appData = <any>{ appIdentifier: appId };

	it("sends files as one folder", async () => {
		let sent: string[];
		const { hdc, calls } = fakeHdc([
			[/^shell id/, SHELL],
			[
				/^file send/,
				(args) => {
					sent = (
						fs.readdirSync(args[4], { recursive: true }) as string[]
					).sort();
					return "FileTransfer finish\n";
				},
			],
		]);
		const fileSystem = new HarmonyOSDeviceFileSystem(hdc, async () => {});
		await fileSystem.transferFiles(appData, <any>[
			file("app/bundle.mjs"),
			file("app/images/logo.png"),
			{
				getLocalPath: () => path.join(root, "deleted meanwhile"),
				getDevicePath: () => `${HARMONYOS_FILES_DIR}/app/deleted`,
			},
		]);
		assert.deepEqual(sent, [
			"bundle.mjs",
			"images",
			path.join("images", "logo.png"),
		]);
		const sends = calls.filter((c) => c.startsWith("file send"));
		assert.lengthOf(sends, 1);
		assert.match(
			sends[0],
			new RegExp(
				`^file send -b ${appId} .*app ${HARMONYOS_FILES_DIR.slice(1)}$`,
			),
		);
	});

	it("starts the app when its sandbox can't be reached", async () => {
		let running = false;
		const { hdc } = fakeHdc([
			[/^shell id/, SHELL],
			[
				/^file send/,
				() => (running ? "" : "[Fail][E006001] Invalid bundle name\n"),
			],
		]);
		let starts = 0;
		const fileSystem = new HarmonyOSDeviceFileSystem(hdc, async () => {
			starts++;
			running = true;
		});
		await fileSystem.transferFiles(appData, <any>[file("app/a.js")]);
		assert.equal(starts, 1);
	});

	it("uses the real folders when the shell is root", async () => {
		const { hdc, calls } = fakeHdc([[/^shell id/, ROOT]]);
		const fileSystem = new HarmonyOSDeviceFileSystem(hdc, async () => {});
		await fileSystem.transferFiles(appData, <any>[file("app/a.js")]);
		await fileSystem.deleteSyncedApp(appId);
		const files = `/data/app/el2/100/base/${appId}/haps/entry/files`;
		assert.isTrue(
			calls.some((c) => c.startsWith("file send") && c.endsWith(files)),
		);
		assert.isTrue(calls.some((c) => c.startsWith("shell chown -R")));
		assert.include(calls, `shell rm -r '${files}/app'`);
	});

	it("only writes to the app's files", async () => {
		const { hdc, calls } = fakeHdc([[/^shell id/, SHELL]]);
		const fileSystem = new HarmonyOSDeviceFileSystem(hdc, async () => {});
		const local = file("a.js").getLocalPath();
		assert.include(
			await failure(fileSystem.putFile(local, "/data/other/a.js", appId)),
			"is not in",
		);
		assert.isFalse(calls.some((c) => c.startsWith("file send")));
	});

	it("reads files, and says when there is none", async () => {
		const { hdc } = fakeHdc([
			[/^shell id/, SHELL],
			[/cat .*there/, "content\n"],
			[/cat .*missing/, "cat: x: No such file or directory\n"],
		]);
		const fileSystem = new HarmonyOSDeviceFileSystem(hdc, async () => {});
		assert.equal(
			await fileSystem.getFileContent("/data/there", appId),
			"content\n",
		);
		assert.include(
			await failure(fileSystem.getFileContent("/data/missing", appId)),
			"No such file",
		);
	});
});

describe("HarmonyOSApplicationManager", () => {
	const create = (replies: Parameters<typeof fakeHdc>[0]) => {
		const { hdc, calls } = fakeHdc([[/^shell id/, ROOT], ...replies]);
		const manager = new HarmonyOSApplicationManager(
			new stubs.LoggerStub(),
			<any>{},
			<any>{},
			hdc,
			"device-1",
		);
		return { manager, calls };
	};

	it("lists the installed apps", async () => {
		const { manager } = create([
			[/bm dump -a/, `ID: 100:\n\tcom.ohos.settings\n\t${appId}\n`],
		]);
		assert.deepEqual(await manager.getInstalledApplications(), [
			"com.ohos.settings",
			appId,
		]);
	});

	it("runs what a new debug package has, not what was synced before", async () => {
		const { manager, calls } = create([
			[
				/^install/,
				"[Info]App install path: msg:install bundle successfully.\n",
			],
		]);
		await manager.installApplication("demo.hap", appId);
		assert.isTrue(calls.some((c) => /^shell rm -r .*\/files\/app'$/.test(c)));
		calls.length = 0;
		await manager.installApplication("demo.hap", appId, <any>{ release: true });
		assert.deepEqual(calls, ["install -r demo.hap"]);
	});

	it("explains why an app can't be installed", async () => {
		const { manager } = create([
			[/^install/, "code:9568320 error: no signature file.\n"],
		]);
		const message = await failure(manager.installApplication("a.hap", appId));
		assert.include(message, "no signature file");
		assert.include(message, "Signing Configs");
	});

	it("starts the main ability and applies synced changes to a running app", async () => {
		let pid = "";
		const { manager, calls } = create([
			[/bm dump -n/, BUNDLE],
			[/aa start/, STARTED],
			[/pidof/, () => pid],
		]);
		assert.isFalse(await manager.signalLiveSync(appId));
		await manager.startApplication(<any>{ appId, justLaunch: true });
		pid = "2452\n";
		assert.isTrue(await manager.signalLiveSync(appId));
		assert.deepEqual(
			calls.filter((c) => c.includes("aa ")),
			[
				`shell aa force-stop ${appId}`,
				`shell aa start -a MainAbility -b ${appId}`,
				`shell aa start -a MainAbility -b ${appId} --ps nativescript livesync`,
			],
		);
	});

	it("says when the app is missing or the device is locked", async () => {
		const missing = create([
			[/bm dump -n/, "error: failed to get information"],
		]);
		assert.include(
			await failure(
				missing.manager.startApplication(<any>{ appId, justLaunch: true }),
			),
			"is not installed",
		);
		const locked = create([
			[/bm dump -n/, BUNDLE],
			[/aa start/, "error: failed to start ability.\nError Code:10106102\n"],
		]);
		assert.include(
			await failure(
				locked.manager.startApplication(<any>{ appId, justLaunch: true }),
			),
			"locked",
		);
	});

	it("forwards the inspector to a free port, or uses the forward it has", async () => {
		const first = process.env.NS_HARMONYOS_INSPECTOR_PORT;
		process.env.NS_HARMONYOS_INSPECTOR_PORT = "9500";
		try {
			let tasks = "";
			const replies: Parameters<typeof fakeHdc>[0] = [
				[/^fport tcp:9500 /, "[Fail]TCP Port listen failed at 9500\n"],
				[/^fport tcp:9501 /, "Forwardport result:OK\n"],
				[/^fport ls/, () => tasks],
			];
			assert.equal(await create(replies).manager.forwardInspector(), 9501);
			tasks = "device-1    tcp:9500 tcp:9229    [Forward]\n";
			assert.equal(await create(replies).manager.forwardInspector(), 9500);
		} finally {
			if (first === undefined) {
				delete process.env.NS_HARMONYOS_INSPECTOR_PORT;
			} else {
				process.env.NS_HARMONYOS_INSPECTOR_PORT = first;
			}
		}
	});
});

describe("harmonyOSDeviceDebugService", () => {
	it("says that QuickJS has no debugger", async () => {
		const service = new HarmonyOSDeviceDebugService(
			<any>{ applicationManager: {} },
			<any>{},
			new stubs.ErrorsStub(),
			new stubs.LoggerStub(),
			<any>{
				getRuntimePackage: () => ({
					name: "@nativescript/harmonyos-quickjs",
					version: "0.1.0",
				}),
			},
		);
		assert.include(
			await failure(service.debug(<any>{ projectDir: root }, {})),
			"@nativescript/harmonyos-quickjs has no debugger",
		);
	});
});
