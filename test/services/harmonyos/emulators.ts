import { EventEmitter } from "events";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assert } from "chai";
import { EmulatorHelper } from "../../../lib/common/mobile/emulator-helper";
import {
	HarmonyOSEmulatorServices,
	parseEmulators,
} from "../../../lib/common/mobile/harmonyos/harmonyos-emulator-services";
import * as stubs from "../../stubs";

const emulator = (name: string, version: string, isRunning = false) => ({
	deviceModel: "WATCH 5",
	deviceType: "wearable",
	"hvd.name": name,
	isRunning: `${isRunning}`,
	name,
	"os.osVersion": version,
});
const print = (...emulators: object[]) => JSON.stringify(emulators, null, 4);

describe("HarmonyOSEmulatorServices", () => {
	let root: string;
	let list: string;
	let targets: string;
	let started: string[];
	let onStart: (child: EventEmitter) => void;
	let services: HarmonyOSEmulatorServices;
	let previous: { deveco: string; hdc: string };

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-harmonyos-emulator-"));
		const tools = path.join(root, "tools", "emulator");
		fs.mkdirSync(tools, { recursive: true });
		fs.mkdirSync(path.join(root, "sdk"));
		for (const name of ["Emulator", "Emulator.exe"]) {
			fs.writeFileSync(path.join(tools, name), "");
		}
		previous = { deveco: process.env.DEVECO_HOME, hdc: process.env.HDC };
		process.env.DEVECO_HOME = root;
		process.env.HDC = "hdc";
		list = "[Empty]\n";
		targets = "[Empty]\n";
		started = [];
		onStart = () => {};
		services = new HarmonyOSEmulatorServices(
			<any>{
				spawnFromEvent: async (_command: string, args: string[]) => {
					const line = args.join(" ");
					const stdout = line.startsWith("-list")
						? list
						: line.startsWith("list targets")
							? targets
							: line.includes("bootevent.boot.completed")
								? "true \n"
								: "";
					return { stdout, stderr: "", exitCode: 0 };
				},
				spawn: (_command: string, args: string[]) => {
					started.push(args.join(" "));
					const child: any = new EventEmitter();
					child.unref = () => {};
					onStart(child);
					return child;
				},
			},
			new EmulatorHelper(),
			new stubs.LoggerStub(),
		);
	});

	afterEach(() => {
		for (const [name, value] of [
			["DEVECO_HOME", previous.deveco],
			["HDC", previous.hdc],
		]) {
			if (value === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = value;
			}
		}
		fs.rmSync(root, { recursive: true, force: true });
	});

	const boots = (id: string) => () => {
		targets = `${id}\t\tTCP\tConnected\tlocalhost\thdc\n`;
	};

	it("reads what DevEco Studio lists", () => {
		assert.deepEqual(parseEmulators("[Empty]\n"), []);
		const [found] = parseEmulators(
			`${print(emulator("Watch", "HarmonyOS 6.1.1(24)", true))}\n\n`,
		);
		assert.include(found, {
			imageIdentifier: "Watch",
			displayName: "Watch",
			model: "WATCH 5",
			version: "6.1.1",
			status: "Running",
			platform: "HarmonyOS",
		});
	});

	it("starts the newest one unless told which", async () => {
		list = print(
			emulator("Old", "HarmonyOS 5.0.5(17)"),
			emulator("New", "HarmonyOS 6.1.1(24)"),
		);
		onStart = boots("127.0.0.1:5555");
		assert.deepEqual(await services.startEmulator({}), { errors: [] });
		targets = "";
		onStart = boots("127.0.0.1:5557");
		await services.startEmulator({ emulatorIdOrName: "old" });
		assert.deepEqual(started, ["-start New", "-start Old"]);
		assert.equal(
			await services.getRunningEmulatorImageIdentifier("127.0.0.1:5557"),
			"Old",
		);
	});

	it("says when there is none, or it doesn't start", async () => {
		const none = await services.startEmulator({});
		assert.include(none.errors[0], "Device Manager");
		assert.deepEqual(started, []);

		list = print(emulator("Broken", "HarmonyOS 6.1.1(24)"));
		onStart = (child) => setImmediate(() => child.emit("exit", 0));
		const broken = await services.startEmulator({});
		assert.include(broken.errors[0], "Broken didn't start");
	});

	it("names a running one when it's the only one", async () => {
		const running = emulator("Phone", "HarmonyOS 6.1.1(24)", true);
		list = print(running, emulator("Watch", "HarmonyOS 6.1.1(24)"));
		const name = () =>
			services.getRunningEmulatorImageIdentifier("127.0.0.1:5555");
		assert.equal(await name(), "Phone");
		list = print(running, { ...running, name: "Tablet" });
		assert.equal(await name(), "");
	});
});
