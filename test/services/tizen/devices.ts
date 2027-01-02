import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assert } from "chai";
import { TizenDeviceDiscovery } from "../../../lib/common/mobile/tizen/tizen-device-discovery";
import { TizenDevice } from "../../../lib/common/mobile/tizen/tizen-device";
import {
	TIZEN_APP_DIR,
	TIZEN_FILES_DIR,
	TizenDeviceFileSystem,
} from "../../../lib/common/mobile/tizen/tizen-device-file-system";
import {
	TizenDevChannel,
	devKey,
} from "../../../lib/common/mobile/tizen/tizen-dev-channel";
import { TizenApplicationManager } from "../../../lib/common/mobile/tizen/tizen-application-manager";
import { DeviceDiscoveryEventNames } from "../../../lib/common/constants";
import * as stubs from "../../stubs";
import { SERIAL, failure, fakeApp, fakeSdb, withProfileDir } from "./fakes";

const appId = "org.nativescript.demo";
const LAUNCHED = "... successfully launched pid = 12 with debug 0\n";

let root: string;
let restore: () => void;
let previous: { sdb: string; tv: string };

beforeEach(() => {
	previous = { sdb: process.env.SDB, tv: process.env.NS_TIZEN_TV };
	delete process.env.NS_TIZEN_TV;
	root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-tizen-test-"));
	restore = withProfileDir(root);
});

afterEach(() => {
	restore();
	for (const [name, value] of [
		["SDB", previous.sdb],
		["NS_TIZEN_TV", previous.tv],
	]) {
		if (value === undefined) {
			delete process.env[name];
		} else {
			process.env[name] = value;
		}
	}
	fs.rmSync(root, { recursive: true, force: true });
});

describe("TizenDeviceDiscovery", () => {
	const tizen = <any>{ platform: "tizen" };
	const discover = (childProcess: any, logger = new stubs.LoggerStub()) => {
		const discovery = new TizenDeviceDiscovery(
			childProcess,
			<any>{ isTizenPlatform: (p: string) => p === "tizen" },
			logger,
			<any>{},
			<any>{},
		);
		const found: TizenDevice[] = [];
		const lost: TizenDevice[] = [];
		discovery.on(DeviceDiscoveryEventNames.DEVICE_FOUND, (d) => found.push(d));
		discovery.on(DeviceDiscoveryEventNames.DEVICE_LOST, (d) => lost.push(d));
		return { discovery, found, lost, logger };
	};

	it("finds the TVs sdb is connected to, and notices when they go", async () => {
		let devices = `List of devices attached \n${SERIAL} \tdevice    \tUN85DU7000\nemulator-26101 \toffline \tT-9.0\n`;
		const { childProcess } = fakeSdb([
			[/^devices/, () => devices],
			[/^capability/, "profile_name:tv\nplatform_version:9.0\n"],
		]);
		const { discovery, found, lost } = discover(childProcess);
		await discovery.startLookingForDevices(tizen);
		assert.deepEqual(
			found.map(({ deviceInfo: d }) => [
				d.identifier,
				d.displayName,
				d.version,
				d.type,
				d.status,
			]),
			[
				[SERIAL, "UN85DU7000", "9.0", "Device", "Connected"],
				["emulator-26101", "T-9.0", "", "Emulator", "Unreachable"],
			],
		);

		devices = "List of devices attached \n";
		await discovery.startLookingForDevices(tizen);
		assert.lengthOf(lost, 2);
	});

	it("connects to NS_TIZEN_TV", async () => {
		process.env.NS_TIZEN_TV = "10.0.0.5";
		let connected = false;
		const { childProcess, calls } = fakeSdb([
			[
				/^devices/,
				() => (connected ? `${SERIAL} \tdevice \tUN85DU7000\n` : ""),
			],
			[
				/^connect/,
				() => {
					connected = true;
					return "";
				},
			],
		]);
		const { discovery, found } = discover(childProcess);
		await discovery.startLookingForDevices(tizen);
		await discovery.startLookingForDevices(tizen);
		assert.lengthOf(found, 1);
		assert.equal(calls.filter((c) => c === "connect 10.0.0.5").length, 1);
	});

	it("reaches the computer from a TV over the network, which refuses tunnels", async () => {
		const node = "tcp:5174 tcp:5174";
		const { childProcess, calls } = fakeSdb([
			[
				/^devices/,
				`${SERIAL} \tdevice \tUN85DU7000\nemulator-26101 \tdevice \tT-9.0\n`,
			],
			[/^reverse --list/, `emulator-26101 ${node}\n`],
		]);
		const { discovery, found } = discover(childProcess);
		await discovery.startLookingForDevices(tizen);
		const [tv, emulator] = found;
		assert.equal(tv.networkAddress, "10.0.0.5");
		assert.isFalse(await tv.forwardToHost(5174));
		assert.isEmpty(calls.filter((c) => c.startsWith("reverse")));
		assert.isUndefined(emulator.networkAddress);
		assert.isTrue(await emulator.forwardToHost(5174));
	});

	it("leaves sdb alone for other platforms", async () => {
		const { childProcess, calls } = fakeSdb([]);
		await discover(childProcess).discovery.startLookingForDevices(<any>{
			platform: "android",
		});
		assert.isEmpty(calls);
	});
});

describe("TizenDevChannel", () => {
	it("keeps one key, which only this user can read", () => {
		assert.match(devKey(), /^[0-9a-f]{32}$/);
		assert.equal(devKey(), devKey());
		if (process.platform !== "win32") {
			const { mode } = fs.statSync(path.join(root, "tizen-dev-key"));
			assert.equal(mode & 0o077, 0);
		}
	});

	it("says when the app belongs to another computer", async () => {
		const app = await fakeApp(() => "another key");
		const { sdb } = fakeSdb([[/^forward --list/, app.forward]]);
		assert.include(
			await failure(new TizenDevChannel(sdb).connect()),
			"another computer",
		);
		await app.close();
	});
});

describe("TizenDeviceFileSystem", () => {
	const local = (file: string, content: string) => {
		const target = path.join(root, file);
		fs.writeFileSync(target, content);
		return target;
	};
	const pathData = (from: string, to: string): any => ({
		getLocalPath: () => from,
		getDevicePath: () => to,
	});

	it("changes the files of the running app", async () => {
		const app = await fakeApp(devKey);
		const { sdb } = fakeSdb([[/^forward --list/, app.forward]]);
		const files = new TizenDeviceFileSystem(
			new TizenDevChannel(sdb),
			async () => assert.fail("it runs"),
		);
		app.files.set("app/old.js", "");
		app.files.set(".nsbuildinfo", "{\n}");
		await files.transferDirectory(
			<any>{ appIdentifier: appId },
			[
				pathData(local("a", "const s = `ü\n`;"), `${TIZEN_APP_DIR}/bundle.js`),
				pathData(local("b", "body"), `${TIZEN_APP_DIR}/a folder/app.css`),
				pathData(path.join(root, "missing"), `${TIZEN_APP_DIR}/missing`),
			],
			root,
		);
		assert.deepEqual(
			[...app.files],
			[
				[".nsbuildinfo", "{\n}"],
				["app/bundle.js", "const s = `ü\n`;"],
				["app/a folder/app.css", "body"],
			],
		);
		await files.deleteFile(`${TIZEN_APP_DIR}/bundle.js`, appId);
		assert.deepEqual(
			[...app.files.keys()],
			[".nsbuildinfo", "app/a folder/app.css"],
		);
		assert.equal(
			await files.getFileContent(`${TIZEN_FILES_DIR}/.nsbuildinfo`, appId),
			"{\n}",
		);
		assert.include(
			await failure(files.getFile(`${TIZEN_FILES_DIR}/missing`, appId)),
			"no such file",
		);

		assert.include(
			await failure(
				files.putFile(local("c", ""), `${TIZEN_FILES_DIR}/denied`, appId),
			),
			"read-only",
		);
		assert.include(
			await failure(files.putFile(local("c", ""), "/etc/passwd", appId)),
			"is not in",
		);
		await app.close();
	});

	it("starts the app when it isn't running", async () => {
		const app = await fakeApp(devKey);
		let started = false;
		const { sdb } = fakeSdb([
			[
				/^forward --list/,
				() => (started ? app.forward : `${SERIAL} tcp:1 tcp:18271\n`),
			],
		]);
		const files = new TizenDeviceFileSystem(
			new TizenDevChannel(sdb),
			async (id) => {
				assert.equal(id, appId);
				started = true;
			},
		);
		await files.putFile(local("a", "x"), `${TIZEN_APP_DIR}/a.js`, appId);
		assert.deepEqual([...app.files], [["app/a.js", "x"]]);
		await app.close();
	});
});

describe("TizenApplicationManager", () => {
	const manager = (sdb: any, lines: string[] = [], version = "9.0") =>
		new TizenApplicationManager(
			new stubs.LoggerStub(),
			<any>{},
			<any>{ logData: (line: string) => lines.push(line) },
			sdb,
			SERIAL,
			version,
		);

	it("lists the installed apps", async () => {
		const { sdb } = fakeSdb([
			[
				/^shell 0 applist/,
				"\tApplication List for user 5001\n\t' Name ' \n\t'It's a demo'\t 'org.nativescript.demo' \n\t'Gallery'\t 'com.samsung.tv.gallery'\n",
			],
		]);
		assert.deepEqual(await manager(sdb).getInstalledApplications(), [
			appId,
			"com.samsung.tv.gallery",
		]);
	});

	it("explains why the TV didn't install an app", async () => {
		const { sdb } = fakeSdb([
			[
				/^install/,
				`pushed\napp_id[${appId}] installing[9]\napp_id[${appId}] install failed[118, -12], reason: Check certificate error\nspend time for wascmd is [100]ms\n`,
			],
		]);
		const message = await failure(manager(sdb).installApplication("demo.tpk"));
		assert.include(message, "Check certificate error");
		assert.include(message, "DUID");
		assert.notInclude(message, "spend time");
	});

	it("doesn't install on TVs that can't run the app", async () => {
		const { sdb, calls } = fakeSdb([[/^install/, "install completed\n"]]);
		for (const version of ["5.5", "7.0"]) {
			assert.include(
				await failure(manager(sdb, [], version).installApplication("demo.tpk")),
				`This TV has Tizen ${version}.`,
			);
		}
		assert.isEmpty(calls);
		for (const version of ["8.0", "10.0", ""]) {
			await manager(sdb, [], version).installApplication("demo.tpk");
		}
		assert.lengthOf(calls, 3);
	});

	it("restarts the app and prints its output", async () => {
		const app = await fakeApp(devKey, ["CONSOLE LOG: hello", "second"]);
		const { sdb, calls } = fakeSdb([
			[/^forward --list/, app.forward],
			[/^shell 0 execute/, LAUNCHED],
		]);
		const lines: string[] = [];
		await manager(sdb, lines).startApplication(<any>{ appId });
		assert.deepEqual(calls.slice(0, 2), [
			`shell 0 kill ${appId}`,
			`shell 0 execute ${appId}`,
		]);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.deepEqual(lines, ["CONSOLE LOG: hello", "second"]);
		await app.close();
	});

	it("fails to start an app that isn't there", async () => {
		const { sdb } = fakeSdb([
			[
				/^shell 0 execute/,
				`The app with ID: ${appId} is not available for the user 5001\n`,
			],
		]);
		assert.include(
			await failure(manager(sdb).startApplication(<any>{ appId })),
			"not installed",
		);
	});

	it("uses app_launcher on devices that have a shell, like Tizen's emulator", async () => {
		const { sdb, calls } = fakeSdb([
			[
				/^install/,
				"__return_cb req_id[1] pkg_type[tpk] pkgid[org.demo] key[end] val[ok]\n",
			],
			[/^shell app_launcher -l/, "\t'Demo'\t 'org.demo'\n"],
		]);
		sdb.hasShell = true;
		const apps = manager(sdb);
		await apps.installApplication("demo.tpk");
		assert.deepEqual(await apps.getInstalledApplications(), ["org.demo"]);
		await apps.stopApplication(<any>{ appId: "org.demo" });
		assert.include(calls, "shell app_launcher -k org.demo");
	});

	it("tells a running app to apply changes", async () => {
		const app = await fakeApp(devKey);
		const running = fakeSdb([[/^forward --list/, app.forward]]);
		assert.isTrue(await manager(running.sdb).signalLiveSync());
		assert.deepEqual(app.commands, ["livesync"]);
		await app.close();
		const stopped = fakeSdb([
			[/^forward --list/, `${SERIAL} tcp:1 tcp:18271\n`],
		]);
		assert.isFalse(await manager(stopped.sdb).signalLiveSync());
	});
});
