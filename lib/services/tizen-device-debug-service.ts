import { LinuxDeviceDebugService } from "./linux-device-debug-service";
import { IErrors } from "../common/declarations";
import { injector } from "../common/yok";
import {
	PlatformTypes,
	SCOPED_TIZEN_QUICKJS_RUNTIME_NAME,
	SCOPED_TIZEN_RUNTIME_NAME,
} from "../constants";
import { IProjectDataService } from "../definitions/project";
import {
	IDebugData,
	IDebugOptions,
	IDebugResultInfo,
} from "../definitions/debug";
import { TizenApplicationManager } from "../common/mobile/tizen/tizen-application-manager";

export class TizenDeviceDebugService extends LinuxDeviceDebugService {
	public get platform() {
		return "tizen";
	}

	constructor(
		device: Mobile.IDevice,
		$devicesService: Mobile.IDevicesService,
		$errors: IErrors,
		$logger: ILogger,
		private $projectDataService: IProjectDataService,
	) {
		super(device, $devicesService, $errors, $logger);
	}

	public async debug(
		debugData: IDebugData,
		debugOptions: IDebugOptions,
	): Promise<IDebugResultInfo> {
		const runtime = this.$projectDataService.getRuntimePackage(
			debugData.projectDir,
			PlatformTypes.tizen,
		);
		if (runtime?.name === SCOPED_TIZEN_QUICKJS_RUNTIME_NAME) {
			this.$errors.fail(
				`${runtime.name} has no debugger. Use ${SCOPED_TIZEN_RUNTIME_NAME} to debug`,
			);
		}
		return super.debug(debugData, debugOptions);
	}

	protected inspectorPort(): Promise<number> {
		return (
			this.device.applicationManager as TizenApplicationManager
		).forwardInspector();
	}

	/** `sdb forward` accepts connections even when the app isn't listening, so ask the inspector itself. */
	protected async isListening(port: number): Promise<boolean> {
		return (await this.targetPath(port)) !== null;
	}
}

injector.register("tizenDeviceDebugService", TizenDeviceDebugService, false);
