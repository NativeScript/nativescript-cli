import { DeviceDiscovery } from "../mobile-core/device-discovery";
import { IChildProcess, IHooksService } from "../../declarations";
import { injector } from "../../yok";
import { Sdb } from "./sdb";
import { TizenDevice } from "./tizen-device";
import { TIZEN_STUDIO_MISSING_MESSAGE, findTizenStudio } from "./tizen-studio";

interface SdbTarget {
	id: string;
	status: string;
	name: string;
}

function parseTargets(output: string): SdbTarget[] {
	return [
		...output.matchAll(
			/^(\S+)\s+(device|offline|unauthorized|locked|suspended|unknown)\b[ \t]*(.*)$/gm,
		),
	].map(([, id, status, name]) => ({ id, status, name: name.trim() }));
}

export class TizenDeviceDiscovery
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
	) {
		super();
	}

	public async startLookingForDevices(
		options?: Mobile.IDeviceLookingOptions,
	): Promise<void> {
		const requested = !!options?.platform;
		if (requested && !this.$mobileHelper.isTizenPlatform(options.platform)) {
			return;
		}
		if (!process.env.SDB && !findTizenStudio()) {
			if (requested) {
				this.$logger.warn(TIZEN_STUDIO_MISSING_MESSAGE);
			}
			return;
		}

		const sdb = new Sdb(this.$childProcess, this.$logger);
		const list = async () => parseTargets(await sdb.run(["devices"], 10_000));
		let targets = await list();
		const address = process.env.NS_TIZEN_TV;
		if (
			requested &&
			address &&
			!targets.some(
				(t) => t.id.startsWith(`${address}:`) && t.status === "device",
			)
		) {
			// sdb only lists TVs that it has been connected to
			await sdb.run(["connect", address], 10_000);
			targets = await list();
		}
		if (requested && !targets.length) {
			this.$logger.warn(
				address
					? `The TV at ${address} doesn't answer. Turn it on, and check that Developer Mode has this computer's address.`
					: "No TV is connected. Set NS_TIZEN_TV to the TV's IP address.",
			);
		}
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
			this.addDevice(await this.device(sdb.for(target.id), target));
		}
	}

	private async device(sdb: Sdb, target: SdbTarget): Promise<TizenDevice> {
		const capabilities =
			target.status === "device" ? await sdb.run(["capability"], 10_000) : "";
		sdb.hasShell = /^intershell_support:enabled$/m.test(capabilities);
		return new TizenDevice(
			sdb,
			{
				name: target.name || target.id,
				version: capabilities.match(/^platform_version:(.+)$/m)?.[1] ?? "",
				status: target.status,
				isEmulator: target.id.startsWith("emulator-"),
			},
			this.$logger,
			this.$hooksService,
			this.$deviceLogProvider,
		);
	}
}
injector.register("tizenDeviceDiscovery", TizenDeviceDiscovery);
