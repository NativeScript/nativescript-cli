import { HostLiveSyncServiceBase } from "./host-livesync-service-base";
import { HarmonyOSDeviceLiveSyncService } from "./harmonyos-device-livesync-service";
import { IPlatformsDataService } from "../../definitions/platform";
import { IProjectData } from "../../definitions/project";
import { IProjectFilesManager, IFileSystem } from "../../common/declarations";
import { IInjector } from "../../common/definitions/yok";
import { IOptions } from "../../declarations";
import { ITempService } from "../../definitions/temp-service";
import { injector } from "../../common/yok";

export class HarmonyOSLiveSyncService
	extends HostLiveSyncServiceBase
	implements IPlatformLiveSyncService
{
	constructor(
		$platformsDataService: IPlatformsDataService,
		$projectFilesManager: IProjectFilesManager,
		private $injector: IInjector,
		$tempService: ITempService,
		$devicePathProvider: IDevicePathProvider,
		$fs: IFileSystem,
		$logger: ILogger,
		$options: IOptions,
	) {
		super(
			$platformsDataService,
			$projectFilesManager,
			$tempService,
			$devicePathProvider,
			$fs,
			$logger,
			$options,
		);
	}

	protected async getDevServerFileDirs(
		deviceAppData: Mobile.IDeviceAppData,
	): Promise<string[]> {
		return [await deviceAppData.getDeviceProjectRootPath()];
	}

	protected _getDeviceLiveSyncService(
		device: Mobile.IDevice,
		_data: IProjectData,
		_frameworkVersion: string,
	): INativeScriptDeviceLiveSyncService {
		return this.$injector.resolve<INativeScriptDeviceLiveSyncService>(
			HarmonyOSDeviceLiveSyncService,
			{ device, platformsDataService: this.$platformsDataService },
		);
	}
}
injector.register("harmonyOSLiveSyncService", HarmonyOSLiveSyncService);
