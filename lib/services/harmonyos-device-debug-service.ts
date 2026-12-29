import { LinuxDeviceDebugService } from "./linux-device-debug-service";
import { IErrors } from "../common/declarations";
import { injector } from "../common/yok";
import {
	PlatformTypes,
	SCOPED_HARMONYOS_HERMES_RUNTIME_NAME,
	SCOPED_HARMONYOS_QUICKJS_RUNTIME_NAME,
	SCOPED_HARMONYOS_RUNTIME_NAME,
} from "../constants";
import { IProjectDataService } from "../definitions/project";
import {
	IDebugData,
	IDebugOptions,
	IDebugResultInfo,
} from "../definitions/debug";
import { HarmonyOSApplicationManager } from "../common/mobile/harmonyos/harmonyos-application-manager";

export class HarmonyOSDeviceDebugService extends LinuxDeviceDebugService {
	public get platform() {
		return "harmonyos";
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
			PlatformTypes.harmonyos,
		);
		if (runtime?.name === SCOPED_HARMONYOS_QUICKJS_RUNTIME_NAME) {
			this.$errors.fail(
				`${runtime.name} has no debugger. Use ${SCOPED_HARMONYOS_RUNTIME_NAME} or ${SCOPED_HARMONYOS_HERMES_RUNTIME_NAME} to debug`,
			);
		}
		return super.debug(debugData, debugOptions);
	}

	protected inspectorPort(): Promise<number> {
		return (
			this.device.applicationManager as HarmonyOSApplicationManager
		).forwardInspector();
	}

	/** `hdc` accepts connections even when the app doesn't. */
	protected async isListening(port: number): Promise<boolean> {
		return (await this.targetPath(port)) !== null;
	}
}

injector.register(
	"harmonyOSDeviceDebugService",
	HarmonyOSDeviceDebugService,
	false,
);
