import { DeviceLiveSyncServiceBase } from "./device-livesync-service-base";
import { IPlatformsDataService } from "../../definitions/platform";
import { IProjectData } from "../../definitions/project";
import { XboxApplicationManager } from "../../common/mobile/xbox/xbox-application-manager";

/**
 * Changed files reach the console through XboxDeviceFileSystem (uploaded into the app's loose
 * folder); the app then restarts to load them. There is no HMR channel to the console yet.
 */
export class XboxDeviceLiveSyncService
	extends DeviceLiveSyncServiceBase
	implements INativeScriptDeviceLiveSyncService
{
	constructor(
		protected platformsDataService: IPlatformsDataService,
		protected device: Mobile.IDevice,
		private $logger: ILogger,
	) {
		super(platformsDataService, device);
	}

	private get applicationManager(): XboxApplicationManager {
		return this.device.applicationManager as XboxApplicationManager;
	}

	public async restartApplication(
		projectData: IProjectData,
		_liveSyncInfo: ILiveSyncResultInfo,
	): Promise<void> {
		this.$logger.info(`Restarting ${projectData.projectName} on ${this.device.deviceInfo.displayName}`);
		await this.applicationManager.restartApplication({
			appId: projectData.projectIdentifiers?.xbox ?? projectData.projectId,
			projectName: projectData.projectName,
			projectDir: projectData.projectDir,
		});
	}

	public async shouldRestart(): Promise<boolean> {
		return true;
	}

	public async tryRefreshApplication(): Promise<boolean> {
		return false;
	}

	public async removeFiles(
		_deviceAppData: Mobile.IDeviceAppData,
		_localToDevicePaths: Mobile.ILocalToDevicePathData[],
	): Promise<void> {
		// stale files in the loose folder are harmless; the next full deploy replaces the app folder
	}
}
