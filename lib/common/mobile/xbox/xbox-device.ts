import { DeviceConnectionType } from "../../../constants";
import { CONNECTED_STATUS, DeviceTypes } from "../../constants";
import { IHooksService } from "../../declarations";
import { DevicePortal } from "./device-portal";
import { XboxApplicationManager } from "./xbox-application-manager";
import { XboxDeviceFileSystem } from "./xbox-device-file-system";

/** A console in Dev Mode, driven over Windows Device Portal. */
export class XboxDevice implements Mobile.IDevice {
	public applicationManager: XboxApplicationManager;
	public fileSystem: Mobile.IDeviceFileSystem;
	public readonly isEmulator = false;
	public readonly isOnlyWiFiConnected = true;
	public readonly deviceInfo: Mobile.IDeviceInfo;
	/** The console's address: the dev server origin uses this machine's route to it. */
	public readonly networkAddress: string;

	constructor(
		portal: DevicePortal,
		name: string,
		model: string,
		version: string,
		$logger: ILogger,
		$hooksService: IHooksService,
		$deviceLogProvider: Mobile.IDeviceLogProvider,
	) {
		this.networkAddress = portal.connection.host;
		// identified by its console name: the address stays out of `ns devices` and the logs
		this.deviceInfo = {
			identifier: name,
			displayName: `${name} (${model})`,
			model,
			version,
			vendor: "Microsoft",
			status: CONNECTED_STATUS,
			errorHelp: null,
			isTablet: false,
			type: DeviceTypes.Device,
			platform: "Xbox",
			connectionTypes: [DeviceConnectionType.Wifi],
		};
		this.applicationManager = new XboxApplicationManager(
			$logger,
			$hooksService,
			$deviceLogProvider,
			portal,
			name,
		);
		this.fileSystem = new XboxDeviceFileSystem(this.applicationManager);
	}

	public async openDeviceLogStream(): Promise<void> {
		// the application manager follows LocalState\console.log while the app runs
	}

	public detach(): void {
		// nothing to release
	}
}
