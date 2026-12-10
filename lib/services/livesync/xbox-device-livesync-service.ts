import { DeviceLiveSyncServiceBase } from "./device-livesync-service-base";
import { IPlatformsDataService } from "../../definitions/platform";
import { IProjectData } from "../../definitions/project";
import { XboxApplicationManager } from "../../common/mobile/xbox/xbox-application-manager";

/**
 * Changed files reach the console through XboxDeviceFileSystem (uploaded into the app's loose
 * folder). Without HMR the app restarts to load them; with Vite HMR it pulls changes from the
 * dev server itself.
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
		this.$logger.info(
			`Restarting ${projectData.projectName} on ${this.device.deviceInfo.displayName}`,
		);
		await this.applicationManager.restartApplication({
			appId: projectData.projectIdentifiers?.xbox ?? projectData.projectId,
			projectName: projectData.projectName,
			projectDir: projectData.projectDir,
		});
	}

	public async shouldRestart(
		_projectData: IProjectData,
		liveSyncInfo: ILiveSyncResultInfo,
	): Promise<boolean> {
		return !liveSyncInfo.useHotModuleReload || !!liveSyncInfo.isFullSync;
	}

	public async tryRefreshApplication(
		projectData: IProjectData,
		liveSyncInfo: ILiveSyncResultInfo,
	): Promise<boolean> {
		// vite: the app pulls changes from the dev server; webpack has no channel to the console
		return !!liveSyncInfo.useHotModuleReload && projectData.bundler === "vite";
	}

	public async removeFiles(
		_deviceAppData: Mobile.IDeviceAppData,
		_localToDevicePaths: Mobile.ILocalToDevicePathData[],
	): Promise<void> {
		// stale files in the loose folder are harmless; the next full deploy replaces the app folder
	}
}
