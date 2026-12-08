import * as path from "path";
import { PlatformLiveSyncServiceBase } from "./platform-livesync-service-base";
import { WindowsDeviceLiveSyncService } from "./windows-device-livesync-service";
import { APP_FOLDER_NAME, DEV_SERVER_FILE_NAME } from "../../constants";
import { IPlatformsDataService } from "../../definitions/platform";
import { IProjectData } from "../../definitions/project";
import { IProjectFilesManager, IFileSystem } from "../../common/declarations";
import { IInjector } from "../../common/definitions/yok";
import { IOptions } from "../../declarations";
import { ITempService } from "../../definitions/temp-service";
import { inject } from "../../common/di";
import { DevServerOriginService } from "../../contracts/internal/dev-server-origin-service";
import { injector } from "../../common/yok";

export class WindowsLiveSyncService
	extends PlatformLiveSyncServiceBase
	implements IPlatformLiveSyncService
{
	private devServerOriginService = inject(DevServerOriginService);

	constructor(
		protected $platformsDataService: IPlatformsDataService,
		protected $projectFilesManager: IProjectFilesManager,
		private $injector: IInjector,
		private $tempService: ITempService,
		$devicePathProvider: IDevicePathProvider,
		$fs: IFileSystem,
		$logger: ILogger,
		$options: IOptions,
	) {
		super(
			$fs,
			$logger,
			$platformsDataService,
			$projectFilesManager,
			$devicePathProvider,
			$options,
		);
	}

	public async fullSync(syncInfo: IFullSyncInfo): Promise<ILiveSyncResultInfo> {
		const result = await super.fullSync(syncInfo);
		await this.writeDevServerFile(result.deviceAppData, syncInfo.projectData);
		return result;
	}

	public async syncAfterInstall(
		device: Mobile.IDevice,
		liveSyncInfo: ILiveSyncWatchInfo,
	): Promise<void> {
		await this.syncDevServerFile(
			device,
			liveSyncInfo.projectData,
			liveSyncInfo.liveSyncDeviceData,
		);
	}

	public async syncDevServerFile(
		device: Mobile.IDevice,
		projectData: IProjectData,
		liveSyncDeviceData: ILiveSyncDeviceDescriptor,
	): Promise<void> {
		await this.writeDevServerFile(
			await this.getAppData({
				projectData,
				device,
				liveSyncDeviceData,
				watch: true,
				useHotModuleReload: true,
			}),
			projectData,
		);
	}

	/**
	 * Writes the app's `dev-server.json` next to `bundle.mjs`. The runtime loads the
	 * prepared app beside bin\ when it exists and bin\app otherwise, so both get it.
	 */
	private async writeDevServerFile(
		deviceAppData: Mobile.IDeviceAppData,
		projectData: IProjectData,
	): Promise<void> {
		const content = this.devServerOriginService.getDevServerFile(
			deviceAppData.device.deviceInfo.identifier,
		);
		if (!content) {
			return;
		}
		const localPath = await this.$tempService.path({
			prefix: "dev-server",
			suffix: ".json",
		});
		this.$fs.writeFile(localPath, content);
		const preparedAppDir = path.join(
			this.$platformsDataService.getPlatformData(
				deviceAppData.platform,
				projectData,
			).appDestinationDirectoryPath,
			APP_FOLDER_NAME,
		);
		const appDirs = new Set([
			preparedAppDir,
			await deviceAppData.getDeviceProjectRootPath(),
		]);
		for (const appDir of appDirs) {
			await deviceAppData.device.fileSystem.putFile(
				localPath,
				path.join(appDir, DEV_SERVER_FILE_NAME),
				deviceAppData.appIdentifier,
			);
		}
	}

	protected _getDeviceLiveSyncService(
		device: Mobile.IDevice,
		_data: IProjectData,
		_frameworkVersion: string,
	): INativeScriptDeviceLiveSyncService {
		return this.$injector.resolve<INativeScriptDeviceLiveSyncService>(
			WindowsDeviceLiveSyncService,
			{ device, platformsDataService: this.$platformsDataService },
		);
	}
}
injector.register("windowsLiveSyncService", WindowsLiveSyncService);
