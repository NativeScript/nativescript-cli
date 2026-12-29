import { DeviceConnectionType } from "../../../constants";
import {
	CONNECTED_STATUS,
	DeviceTypes,
	UNREACHABLE_STATUS,
} from "../../constants";
import { IHooksService } from "../../declarations";
import { Hdc } from "./hdc";
import { HarmonyOSApplicationManager } from "./harmonyos-application-manager";
import { HarmonyOSDeviceFileSystem } from "./harmonyos-device-file-system";

export interface HarmonyOSDeviceProperties {
	model: string;
	name: string;
	version: string;
	type: string;
	status: string;
	isEmulator: boolean;
	/** DevEco Studio's name for it, if known. */
	emulator?: string;
	isWiFi: boolean;
	arch?: string;
}

export class HarmonyOSDevice implements Mobile.IDevice {
	public readonly applicationManager: HarmonyOSApplicationManager;
	public readonly fileSystem: HarmonyOSDeviceFileSystem;
	public readonly deviceInfo: Mobile.IDeviceInfo;
	public readonly isEmulator: boolean;
	public readonly isOnlyWiFiConnected: boolean;
	public readonly arch?: string;

	constructor(
		private hdc: Hdc,
		properties: HarmonyOSDeviceProperties,
		private $logger: ILogger,
		$hooksService: IHooksService,
		$deviceLogProvider: Mobile.IDeviceLogProvider,
	) {
		const connected = properties.status === "Connected";
		this.isEmulator = properties.isEmulator;
		this.isOnlyWiFiConnected = properties.isWiFi;
		this.arch = properties.arch;
		this.deviceInfo = {
			identifier: hdc.target,
			imageIdentifier: properties.emulator || undefined,
			displayName: properties.name,
			model: properties.model,
			version: properties.version,
			vendor: "HarmonyOS",
			status: connected ? CONNECTED_STATUS : UNREACHABLE_STATUS,
			errorHelp: connected
				? null
				: `The device is ${properties.status.toLowerCase()}. Allow USB debugging on it.`,
			isTablet: /tablet|2in1/.test(properties.type),
			type: properties.isEmulator ? DeviceTypes.Emulator : DeviceTypes.Device,
			platform: "HarmonyOS",
			connectionTypes: [
				properties.isEmulator
					? DeviceConnectionType.Local
					: properties.isWiFi
						? DeviceConnectionType.Wifi
						: DeviceConnectionType.USB,
			],
		};
		this.applicationManager = new HarmonyOSApplicationManager(
			$logger,
			$hooksService,
			$deviceLogProvider,
			hdc,
			hdc.target,
		);
		this.fileSystem = this.applicationManager.fileSystem;
	}

	public async forwardToHost(port: number): Promise<boolean> {
		const node = `tcp:${port}`;
		const isForwarded = async () =>
			(await this.hdc.tryRun(["fport", "ls"]))
				.split("\n")
				.some(
					(task) =>
						task.startsWith(this.hdc.target) &&
						task.includes(`${node} ${node}`) &&
						task.includes("[Reverse]"),
				);
		if (await isForwarded()) {
			return true;
		}
		await this.hdc.tryRun(["rport", node, node]);
		const forwarded = await isForwarded();
		if (!forwarded) {
			this.$logger.warn(
				`Port ${port} couldn't be forwarded to ${this.deviceInfo.displayName}.`,
			);
		}
		return forwarded;
	}

	public async openDeviceLogStream(): Promise<void> {}

	public detach(): void {
		//
	}
}
