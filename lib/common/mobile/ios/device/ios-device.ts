import * as applicationManagerPath from "./ios-application-manager";
import * as fileSystemPath from "./ios-device-file-system";
import * as commonConstants from "../../../constants";
import * as constants from "../../../../constants";
import * as net from "net";
import * as _ from "lodash";
import { cache } from "../../../decorators";
import * as helpers from "../../../../common/helpers";
import { IOSDeviceBase } from "../ios-device-base";
import { IiOSSocketRequestExecutor } from "../../../../declarations";
import { IErrors } from "../../../declarations";
import { IInjector } from "../../../definitions/yok";
import { injector } from "../../../yok";

export class IOSDevice extends IOSDeviceBase {
	public applicationManager: Mobile.IDeviceApplicationManager;
	public fileSystem: Mobile.IDeviceFileSystem;
	public deviceInfo: Mobile.IDeviceInfo;
	private _deviceLogHandler: (...args: any[]) => void;
	private _deviceLogEntryHandler: (...args: any[]) => void;

	constructor(
		private deviceActionInfo: IOSDeviceLib.IDeviceActionInfo,
		protected $errors: IErrors,
		private $injector: IInjector,
		protected $iOSDebuggerPortService: IIOSDebuggerPortService,
		protected $deviceLogProvider: Mobile.IDeviceLogProvider,
		protected $logger: ILogger,
		protected $lockService: ILockService,
		private $iOSSocketRequestExecutor: IiOSSocketRequestExecutor,
		private $devicePlatformsConstants: Mobile.IDevicePlatformsConstants,
		private $iOSDeviceProductNameMapper: Mobile.IiOSDeviceProductNameMapper,
		private $iosDeviceOperations: IIOSDeviceOperations,
		private $mobileHelper: Mobile.IMobileHelper,
	) {
		super();
		this.applicationManager = this.$injector.resolve(
			applicationManagerPath.IOSApplicationManager,
			{ device: this, devicePointer: this.deviceActionInfo },
		);
		this.fileSystem = this.$injector.resolve(
			fileSystemPath.IOSDeviceFileSystem,
			{ device: this, devicePointer: this.deviceActionInfo },
		);
		const productType = deviceActionInfo.productType;
		const isTablet = this.$mobileHelper.isiOSTablet(productType);
		const deviceStatus =
			deviceActionInfo.status || commonConstants.UNREACHABLE_STATUS;
		this.deviceInfo = {
			identifier: deviceActionInfo.deviceId,
			vendor: "Apple",
			platform: this.getPlatform(productType),
			status: deviceStatus,
			errorHelp:
				deviceStatus === commonConstants.UNREACHABLE_STATUS
					? `Device ${deviceActionInfo.deviceId} is ${commonConstants.UNREACHABLE_STATUS}`
					: null,
			type: "Device",
			isTablet: isTablet,
			displayName:
				this.$iOSDeviceProductNameMapper.resolveProductName(
					deviceActionInfo.deviceName,
				) || deviceActionInfo.deviceName,
			model: this.$iOSDeviceProductNameMapper.resolveProductName(productType),
			version: deviceActionInfo.productVersion,
			color: deviceActionInfo.deviceColor,
			activeArchitecture: this.getActiveArchitecture(productType),
			connectionTypes: [],
		};

		if (deviceActionInfo.isUSBConnected) {
			this.deviceInfo.connectionTypes.push(constants.DeviceConnectionType.USB);
		}
		if (deviceActionInfo.isWiFiConnected) {
			this.deviceInfo.connectionTypes.push(constants.DeviceConnectionType.Wifi);
		}
	}

	public get isEmulator(): boolean {
		return false;
	}

	public get isOnlyWiFiConnected(): boolean {
		const result = this.deviceInfo.connectionTypes.every(
			(connectionType) =>
				connectionType === constants.DeviceConnectionType.Wifi,
		);
		return result;
	}

	@cache()
	public async openDeviceLogStream(): Promise<void> {
		if (this.deviceInfo.status === commonConstants.UNREACHABLE_STATUS) {
			return;
		}

		// Structured logs need the app's executable name to select its entries;
		// without one (e.g. `ns device log`) the whole device log is shown.
		const processName = this.$deviceLogProvider.getProjectNameForDevice(
			this.deviceInfo.identifier,
		);
		if (processName) {
			this.startStructuredDeviceLog(processName);
		} else {
			this.startSyslogDeviceLog();
		}
	}

	private startStructuredDeviceLog(processName: string): void {
		this._deviceLogEntryHandler = this.actionOnDeviceLogEntry.bind(this);
		this.$iosDeviceOperations.on(
			commonConstants.DEVICE_LOG_ENTRY_EVENT_NAME,
			this._deviceLogEntryHandler,
		);
		this.$iosDeviceOperations.startDeviceLogStream(
			this.deviceInfo.identifier,
			processName,
		);
	}

	private startSyslogDeviceLog(): void {
		this._deviceLogHandler = this.actionOnDeviceLog.bind(this);
		this.$iosDeviceOperations.on(
			commonConstants.DEVICE_LOG_EVENT_NAME,
			this._deviceLogHandler,
		);
		this.$iosDeviceOperations.startDeviceLog(this.deviceInfo.identifier);
	}

	protected async getDebugSocketCore(appId: string): Promise<net.Socket> {
		await this.$iOSSocketRequestExecutor.executeAttachRequest(
			this,
			constants.AWAIT_NOTIFICATION_TIMEOUT_SECONDS,
			appId,
		);
		const port = await super.getDebuggerPort(appId);
		const deviceId = this.deviceInfo.identifier;

		const socket = await helpers.connectEventuallyUntilTimeout(async () => {
			const deviceResponse = _.first(
				(
					await this.$iosDeviceOperations.connectToPort([
						{ deviceId: deviceId, port: port },
					])
				)[deviceId],
			);
			const _socket = new net.Socket();
			_socket.connect(deviceResponse.port, deviceResponse.host);
			return _socket;
		}, commonConstants.SOCKET_CONNECTION_TIMEOUT_MS);

		return socket;
	}

	private actionOnDeviceLog(response: IOSDeviceLib.IDeviceLogData): void {
		if (response.deviceId === this.deviceInfo.identifier) {
			this.$deviceLogProvider.logData(
				response.message,
				this.$devicePlatformsConstants.iOS,
				this.deviceInfo.identifier,
			);
		}
	}

	private actionOnDeviceLogEntry(
		response: IOSDeviceLib.IDeviceLogEntryData,
	): void {
		if (response.deviceId !== this.deviceInfo.identifier) {
			return;
		}

		if (response.error) {
			this.$logger.trace(
				`Structured device logs are not available for ${this.deviceInfo.identifier}, falling back to the syslog relay.`,
				response.error,
			);
			this.removeDeviceLogEntryHandler();
			this.startSyslogDeviceLog();
			return;
		}

		this.$deviceLogProvider.logEntry(
			response.entry,
			this.$devicePlatformsConstants.iOS,
			this.deviceInfo.identifier,
		);
	}

	private removeDeviceLogEntryHandler(): void {
		if (this._deviceLogEntryHandler) {
			this.$iosDeviceOperations.removeListener(
				commonConstants.DEVICE_LOG_ENTRY_EVENT_NAME,
				this._deviceLogEntryHandler,
			);
			this._deviceLogEntryHandler = null;
		}
	}

	public detach(): void {
		if (this._deviceLogHandler) {
			this.$iosDeviceOperations.removeListener(
				commonConstants.DEVICE_LOG_EVENT_NAME,
				this._deviceLogHandler,
			);
		}
		this.removeDeviceLogEntryHandler();
	}

	private getActiveArchitecture(productType: string): string {
		let activeArchitecture = "";
		if (productType) {
			productType = productType.toLowerCase().trim();
			const majorVersionAsString = productType.match(/.*?(\d+)\,(\d+)/)[1];
			const majorVersion = parseInt(majorVersionAsString);
			let isArm64Architecture = false;
			//https://en.wikipedia.org/wiki/List_of_iOS_devices
			if (_.startsWith(productType, "iphone")) {
				isArm64Architecture = majorVersion >= 6;
			} else if (_.startsWith(productType, "ipad")) {
				isArm64Architecture = majorVersion >= 4;
			} else if (_.startsWith(productType, "ipod")) {
				isArm64Architecture = majorVersion >= 7;
			} else if (_.startsWith(productType, "realitydevice")) {
				// visionos
				isArm64Architecture = true;
			} else if (_.startsWith(productType, "appletv")) {
				// tvos (Apple TV HD and later are arm64)
				isArm64Architecture = true;
			}

			activeArchitecture = isArm64Architecture ? "arm64" : "armv7";
		}

		return activeArchitecture;
	}

	private getPlatform(productType: string): string {
		productType = productType.toLowerCase().trim();
		if (_.startsWith(productType, "realitydevice")) {
			// visionos
			return this.$devicePlatformsConstants.visionOS;
		}
		if (_.startsWith(productType, "appletv")) {
			// tvos
			return this.$devicePlatformsConstants.tvOS;
		}
		return this.$devicePlatformsConstants.iOS;
	}
}

injector.register("iOSDevice", IOSDevice);
