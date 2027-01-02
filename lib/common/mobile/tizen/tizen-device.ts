import { DeviceConnectionType } from "../../../constants";
import {
	CONNECTED_STATUS,
	DeviceTypes,
	UNREACHABLE_STATUS,
} from "../../constants";
import { IHooksService } from "../../declarations";
import { Sdb } from "./sdb";
import { TizenApplicationManager } from "./tizen-application-manager";
import { TizenDeviceFileSystem } from "./tizen-device-file-system";

export interface TizenDeviceProperties {
	name: string;
	version: string;
	status: string;
	isEmulator: boolean;
}

export class TizenDevice implements Mobile.IDevice {
	public readonly applicationManager: TizenApplicationManager;
	public readonly fileSystem: TizenDeviceFileSystem;
	public readonly deviceInfo: Mobile.IDeviceInfo;
	public readonly isEmulator: boolean;
	public readonly isOnlyWiFiConnected: boolean;
	/** The TV's IP address. Undefined for emulators. */
	public readonly networkAddress: string | undefined;

	constructor(
		private sdb: Sdb,
		properties: TizenDeviceProperties,
		private $logger: ILogger,
		$hooksService: IHooksService,
		$deviceLogProvider: Mobile.IDeviceLogProvider,
	) {
		const connected = properties.status === "device";
		this.isEmulator = properties.isEmulator;
		this.isOnlyWiFiConnected = !properties.isEmulator;
		this.networkAddress = properties.isEmulator
			? undefined
			: sdb.target.replace(/:\d+$/, "");
		this.deviceInfo = {
			identifier: sdb.target,
			displayName: properties.name,
			model: properties.name,
			version: properties.version,
			vendor: "Samsung",
			status: connected ? CONNECTED_STATUS : UNREACHABLE_STATUS,
			errorHelp: connected
				? null
				: `The TV is ${properties.status}. Turn it on, and check that Developer Mode has this computer's address.`,
			isTablet: false,
			type: properties.isEmulator ? DeviceTypes.Emulator : DeviceTypes.Device,
			platform: "Tizen",
			connectionTypes: [
				properties.isEmulator
					? DeviceConnectionType.Local
					: DeviceConnectionType.Wifi,
			],
		};
		this.applicationManager = new TizenApplicationManager(
			$logger,
			$hooksService,
			$deviceLogProvider,
			sdb,
			sdb.target,
			properties.version,
		);
		this.fileSystem = this.applicationManager.fileSystem;
	}

	/** Emulators only. TVs refuse `sdb reverse` and reach the computer over the network instead. */
	public async forwardToHost(port: number): Promise<boolean> {
		if (!this.isEmulator) {
			return false;
		}
		const node = `tcp:${port}`;
		await this.sdb.run(["reverse", node, node]);
		const forwarded = (await this.sdb.run(["reverse", "--list"]))
			.split("\n")
			.some((line) => line.split(/\s+/).includes(node));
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
