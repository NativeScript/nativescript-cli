import * as fs from "fs";
import { DeviceConnectionType } from "../../../constants";
import {
	DeviceTypes,
	NOT_RUNNING_EMULATOR_STATUS,
	RUNNING_EMULATOR_STATUS,
} from "../../constants";
import { IChildProcess } from "../../declarations";
import { sleep } from "../../helpers";
import { injector } from "../../yok";
import { findDevEco } from "./deveco";
import { parseTargets } from "./harmonyos-device-discovery";
import { Hdc } from "./hdc";

const BOOT_TIMEOUT = 3 * 60_000;
const POLL_INTERVAL = 1000;

export function parseEmulators(output: string): Mobile.IDeviceInfo[] {
	const json = output.slice(output.indexOf("["), output.lastIndexOf("]") + 1);
	// it prints "[Empty]" when there are none
	const emulators: { [key: string]: string }[] =
		!json || json === "[Empty]" ? [] : JSON.parse(json);
	return emulators.map((e): Mobile.IDeviceInfo => ({
		imageIdentifier: e.name,
		identifier: "",
		displayName: e.name,
		model: e.deviceModel || e.productModel || e.name,
		version: (e["os.osVersion"] ?? "").match(/\d+(\.\d+)+/)?.[0] ?? "",
		vendor: "HarmonyOS",
		status:
			e.isRunning === "true"
				? RUNNING_EMULATOR_STATUS
				: NOT_RUNNING_EMULATOR_STATUS,
		errorHelp: null,
		isTablet: /tablet|2in1/.test(e.deviceType),
		type: DeviceTypes.Emulator,
		connectionTypes: [DeviceConnectionType.Local],
		platform: "HarmonyOS",
	}));
}

export class HarmonyOSEmulatorServices
	implements Mobile.IEmulatorPlatformService
{
	private started = new Map<string, string>();

	constructor(
		private $childProcess: IChildProcess,
		private $emulatorHelper: Mobile.IEmulatorHelper,
		private $logger: ILogger,
	) {}

	public async getEmulatorImages(): Promise<Mobile.IEmulatorImagesOutput> {
		const executable = this.executable;
		if (!executable) {
			return { devices: [], errors: [] };
		}
		try {
			const { stdout } = await this.$childProcess.spawnFromEvent(
				executable,
				["-list", "-details"],
				"close",
				{},
				{ throwError: false, timeout: 20_000 },
			);
			return { devices: parseEmulators(stdout), errors: [] };
		} catch (err) {
			return {
				devices: [],
				errors: [`Can't list the HarmonyOS emulators: ${err.message}`],
			};
		}
	}

	public async getRunningEmulatorIds(): Promise<string[]> {
		return [...(await this.connected())];
	}

	public async getRunningEmulatorName(emulatorId: string): Promise<string> {
		return this.getRunningEmulatorImageIdentifier(emulatorId);
	}

	/** DevEco Studio doesn't say which connection belongs to which emulator. */
	public async getRunningEmulatorImageIdentifier(
		emulatorId: string,
	): Promise<string> {
		if (this.started.has(emulatorId)) {
			return this.started.get(emulatorId);
		}
		const running = await this.running();
		return running.length === 1 ? running[0].imageIdentifier : "";
	}

	public async startEmulator(
		options: Mobile.IStartEmulatorOptions,
	): Promise<Mobile.IStartEmulatorOutput> {
		const { devices, errors } = await this.getEmulatorImages();
		const name = options.imageIdentifier || options.emulatorIdOrName;
		const emulator =
			options.emulator ??
			(name
				? this.$emulatorHelper.getEmulatorByImageIdentifier(name, devices)
				: devices.sort((a, b) =>
						b.version.localeCompare(a.version, "en", { numeric: true }),
					)[0]);
		if (!emulator) {
			return {
				errors: errors.length
					? errors
					: ["Create a HarmonyOS emulator in DevEco Studio's Device Manager."],
			};
		}

		const id = emulator.imageIdentifier;
		const before = await this.connected();
		this.$logger.info(`Starting the emulator ${id}`);
		let exited = false;
		const child = this.$childProcess.spawn(this.executable, ["-start", id], {
			stdio: "ignore",
			detached: true,
		});
		child.on("error", () => (exited = true));
		child.on("exit", () => (exited = true));
		child.unref();

		const end = Date.now() + BOOT_TIMEOUT;
		while (Date.now() < end) {
			const target = [...(await this.connected())].find((t) => !before.has(t));
			if (target && (await this.hasBooted(target))) {
				this.started.set(target, id);
				return { errors: [] };
			}
			if (
				exited &&
				!target &&
				!(await this.running()).some((e) => e.imageIdentifier === id)
			) {
				return {
					errors: [
						`The emulator ${id} didn't start. Start it in DevEco Studio's Device Manager to see why.`,
					],
				};
			}
			await sleep(POLL_INTERVAL);
		}
		return { errors: [`The emulator ${id} took too long to start.`] };
	}

	private get executable(): string | undefined {
		const file = findDevEco()?.emulator;
		return file && fs.existsSync(file) ? file : undefined;
	}

	private async running(): Promise<Mobile.IDeviceInfo[]> {
		return (await this.getEmulatorImages()).devices.filter((e) =>
			this.$emulatorHelper.isEmulatorRunning(e),
		);
	}

	private async connected(): Promise<Set<string>> {
		const targets = parseTargets(
			await this.hdc.tryRun(["list", "targets", "-v"], 10_000),
		);
		return new Set(
			targets.filter((t) => t.status === "Connected").map((t) => t.id),
		);
	}

	private async hasBooted(target: string): Promise<boolean> {
		const output = await this.hdc
			.for(target)
			.tryRun(["shell", "param get bootevent.boot.completed"], 10_000);
		return output.trim() === "true";
	}

	private get hdc(): Hdc {
		return new Hdc(this.$childProcess, this.$logger);
	}
}
injector.register("harmonyOSEmulatorServices", HarmonyOSEmulatorServices);
