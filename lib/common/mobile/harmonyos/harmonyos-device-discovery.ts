import * as fs from "fs";
import { DeviceDiscovery } from "../mobile-core/device-discovery";
import { IChildProcess, IHooksService } from "../../declarations";
import { injector } from "../../yok";
import { DEVECO_MISSING_MESSAGE, findDevEco } from "./deveco";
import { Hdc } from "./hdc";
import { HarmonyOSDevice } from "./harmonyos-device";

export interface HdcTarget {
	id: string;
	connection: string;
	status: string;
}

export function parseTargets(output: string): HdcTarget[] {
	return output
		.split("\n")
		.map((line) => line.trim().split(/\t+/))
		.filter(([id, connection, status]) => id && connection && status)
		.map(([id, connection, status]) => ({ id, connection, status }))
		.filter(({ connection }) => connection === "USB" || connection === "TCP");
}

const PROPERTIES = [
	"const.product.model",
	"const.product.name",
	"const.product.software.version",
	"const.ohos.fullname",
	"const.product.devicetype",
	"const.product.cpu.abilist",
];

export class HarmonyOSDeviceDiscovery
	extends DeviceDiscovery
	implements Mobile.IDeviceDiscovery
{
	private known = new Map<string, string>();

	constructor(
		private $childProcess: IChildProcess,
		private $mobileHelper: Mobile.IMobileHelper,
		private $logger: ILogger,
		private $hooksService: IHooksService,
		private $deviceLogProvider: Mobile.IDeviceLogProvider,
		private $harmonyOSEmulatorServices: Mobile.IEmulatorPlatformService,
	) {
		super();
	}

	public async startLookingForDevices(
		options?: Mobile.IDeviceLookingOptions,
	): Promise<void> {
		const requested = !!options?.platform;
		if (
			requested &&
			!this.$mobileHelper.isHarmonyOSPlatform(options.platform)
		) {
			return;
		}
		const hdcPath = process.env.HDC || findDevEco()?.hdc;
		if (!hdcPath || !fs.existsSync(hdcPath)) {
			if (requested) {
				this.$logger.warn(DEVECO_MISSING_MESSAGE);
			}
			return;
		}

		const hdc = new Hdc(this.$childProcess, this.$logger);
		const targets = parseTargets(
			await hdc.tryRun(["list", "targets", "-v"], 10_000),
		).filter((t) => t.status !== "Offline");
		for (const id of [...this.known.keys()]) {
			if (!targets.some((t) => t.id === id)) {
				this.known.delete(id);
				this.removeDevice(id);
			}
		}
		for (const target of targets) {
			const known = this.known.get(target.id);
			if (known === target.status) {
				continue;
			}
			if (known) {
				this.removeDevice(target.id);
			}
			this.known.set(target.id, target.status);
			this.addDevice(await this.device(hdc.for(target.id), target));
		}
	}

	private async device(hdc: Hdc, target: HdcTarget): Promise<HarmonyOSDevice> {
		const [
			model = "",
			name = "",
			software = "",
			system = "",
			type = "",
			abis = "",
		] =
			target.status === "Connected"
				? (
						await hdc.tryRun([
							"shell",
							// a missing one prints an error, on one line too
							PROPERTIES.map((p) => `param get ${p}`).join("; "),
						])
					)
						.split("\n")
						.map((v) => (/fail!/i.test(v) ? "" : v.trim()))
				: [];
		const isTcp = target.connection === "TCP";
		const isEmulator =
			/emulator/i.test(`${model} ${name}`) ||
			(isTcp && /^(127\.0\.0\.1|localhost):/.test(target.id));
		return new HarmonyOSDevice(
			hdc,
			{
				model: model || target.id,
				name: name || model || target.id,
				// "OpenHarmony-7.0.0.39" and "SGT-AL00 5.0.0.102(C00...)"
				version: (system || software).match(/\d+(\.\d+)+/)?.[0] ?? "",
				type,
				status: target.status,
				isEmulator,
				emulator: isEmulator
					? await this.$harmonyOSEmulatorServices.getRunningEmulatorImageIdentifier(
							target.id,
						)
					: undefined,
				isWiFi: isTcp,
				arch: /arm64/.test(abis)
					? "arm64"
					: /x86_64/.test(abis)
						? "x64"
						: undefined,
			},
			this.$logger,
			this.$hooksService,
			this.$deviceLogProvider,
		);
	}
}
injector.register("harmonyOSDeviceDiscovery", HarmonyOSDeviceDiscovery);
