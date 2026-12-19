import { DeviceDiscovery } from "../mobile-core/device-discovery";
import { XboxDevice } from "./xbox-device";
import { DevicePortal, xboxConnectionFromEnv } from "./device-portal";
import { IHooksService } from "../../declarations";
import { injector } from "../../yok";

/** The console named by NS_XBOX_HOST (see device-portal.ts), when Device Portal answers. */
export class XboxDeviceDiscovery
	extends DeviceDiscovery
	implements Mobile.IDeviceDiscovery
{
	private _looked = false;

	constructor(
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
		if (options?.platform && !this.$mobileHelper.isXboxPlatform(options.platform)) {
			return;
		}
		if (this._looked) {
			return;
		}
		this._looked = true;
		const connection = xboxConnectionFromEnv();
		this.$logger.trace(`[Xbox] looking for ${connection ? connection.host : "(NS_XBOX_HOST unset)"}`);
		if (!connection) {
			if (options?.platform) {
				this.$logger.warn(
					"No Xbox configured: set NS_XBOX_HOST (and NS_XBOX_USER / NS_XBOX_PASSWORD) to the console's Device Portal.",
				);
			}
			return;
		}
		const portal = new DevicePortal(connection);
		try {
			const [name, os] = await Promise.all([portal.machineName(), portal.osInfo()]);
			const version = os.OsVersion?.split(".").slice(0, 2).join(".") ?? "";
			this.$logger.trace(`[Xbox] found ${name}`);
			this.addDevice(
				new XboxDevice(
					portal,
					name,
					os.Platform ?? "Xbox",
					version,
					this.$logger,
					this.$hooksService,
					this.$deviceLogProvider,
				),
			);
		} catch (e) {
			this.$logger.warn(
				`The Xbox in NS_XBOX_HOST didn't answer over Device Portal: ${(e as Error).message}`,
			);
		}
	}
}
injector.register("xboxDeviceDiscovery", XboxDeviceDiscovery);
