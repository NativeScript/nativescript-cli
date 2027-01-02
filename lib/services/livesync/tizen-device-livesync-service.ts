import { DeviceLiveSyncServiceBase } from "./device-livesync-service-base";
import { IPlatformsDataService } from "../../definitions/platform";
import { IProjectData } from "../../definitions/project";
import { TizenApplicationManager } from "../../common/mobile/tizen/tizen-application-manager";

export class TizenDeviceLiveSyncService
	extends DeviceLiveSyncServiceBase
	implements INativeScriptDeviceLiveSyncService
{
	constructor(
		protected platformsDataService: IPlatformsDataService,
		protected device: Mobile.IDevice,
	) {
		super(platformsDataService, device);
	}

	private get applicationManager(): TizenApplicationManager {
		return this.device.applicationManager as TizenApplicationManager;
	}

	public async restartApplication(
		projectData: IProjectData,
		liveSyncInfo: ILiveSyncResultInfo,
	): Promise<void> {
		await this.applicationManager.restartApplication({
			appId: this.appId(projectData),
			projectName: projectData.projectName,
			projectDir: projectData.projectDir,
			waitForDebugger: liveSyncInfo?.waitForDebugger,
			debugMode: liveSyncInfo?.debugMode,
		} as Mobile.IStartApplicationData);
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
		if (!liveSyncInfo.useHotModuleReload) {
			return false;
		}
		// vite: the app pulls changes from the dev server itself
		return projectData.bundler === "vite"
			? this.applicationManager.isRunning()
			: this.applicationManager.signalLiveSync();
	}

	public async removeFiles(
		deviceAppData: Mobile.IDeviceAppData,
		localToDevicePaths: Mobile.ILocalToDevicePathData[],
	): Promise<void> {
		for (const pathData of localToDevicePaths) {
			await this.device.fileSystem.deleteFile(
				pathData.getDevicePath(),
				deviceAppData.appIdentifier,
			);
		}
	}

	private appId(projectData: IProjectData): string {
		return projectData.projectIdentifiers?.tizen ?? projectData.projectId;
	}
}
