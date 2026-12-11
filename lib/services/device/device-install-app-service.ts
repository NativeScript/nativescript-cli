import { TrackActionNames, HASHES_FILE_NAME } from "../../constants";
import * as path from "path";
import {
	IBuildArtifactsService,
	IBuildInfoFileService,
	IBuildData,
} from "../../definitions/build";
import { IProjectDataService } from "../../definitions/project";
import {
	IPlatformsDataService,
	IBuildInfo,
	IPlatformData,
} from "../../definitions/platform";
import { IAnalyticsService, IFileSystem } from "../../common/declarations";
import { injector } from "../../common/yok";
import { isIOSMacDevice } from "../../common/mobile/ios/mac/ios-mac-constants";

export class DeviceInstallAppService implements IDeviceInstallAppService {
	constructor(
		private $analyticsService: IAnalyticsService,
		private $buildArtifactsService: IBuildArtifactsService,
		private $buildInfoFileService: IBuildInfoFileService,
		private $fs: IFileSystem,
		private $logger: ILogger,
		private $mobileHelper: Mobile.IMobileHelper,
		private $projectDataService: IProjectDataService,
		private $platformsDataService: IPlatformsDataService,
	) {}

	public async installOnDevice(
		device: Mobile.IDevice,
		buildData: IBuildData,
		packageFile?: string,
	): Promise<void> {
		this.$logger.info(
			`Installing on device ${device.deviceInfo.identifier}...`,
		);

		const platform = device.deviceInfo.platform.toLowerCase();
		const projectData = this.$projectDataService.getProjectData(
			buildData.projectDir,
		);
		const platformData = this.$platformsDataService.getPlatformData(
			platform,
			projectData,
		);

		await this.$analyticsService.trackEventActionInGoogleAnalytics({
			action: TrackActionNames.Deploy,
			device,
			projectDir: projectData.projectDir,
		});

		if (!packageFile) {
			packageFile = await this.$buildArtifactsService.getLatestAppPackagePath(
				platformData,
				buildData,
			);
		}

		await platformData.platformProjectService.cleanDeviceTempFolder(
			device.deviceInfo.identifier,
			projectData,
		);

		const appIdentifier = projectData.projectIdentifiers[platform];
		const outputFilePath =
			buildData.outputPath || platformData.getBuildOutputPath(buildData);

		await device.applicationManager.reinstallApplication(
			appIdentifier,
			packageFile,
			buildData,
		);

		await this.updateHashesOnDevice({
			device,
			appIdentifier,
			outputFilePath,
			platformData,
		});

		if (!buildData.release) {
			await this.$buildInfoFileService.saveDeviceBuildInfo(
				device,
				projectData,
				outputFilePath,
			);
		}

		this.$logger.info(
			`Successfully installed on device with identifier '${device.deviceInfo.identifier}'.`,
		);
	}

	public async installOnDeviceIfNeeded(
		device: Mobile.IDevice,
		buildData: IBuildData,
		packageFile?: string,
	): Promise<boolean> {
		const shouldInstall = await this.shouldInstall(device, buildData);
		if (shouldInstall) {
			await this.installOnDevice(device, buildData, packageFile);
		}
		return shouldInstall;
	}

	public async shouldInstall(
		device: Mobile.IDevice,
		buildData: IBuildData,
	): Promise<boolean> {
		const projectData = this.$projectDataService.getProjectData(
			buildData.projectDir,
		);
		const platformData = this.$platformsDataService.getPlatformData(
			device.deviceInfo.platform,
			projectData,
		);
		const platform = device.deviceInfo.platform;
		const appIdentifier = projectData.projectIdentifiers[platform.toLowerCase()];
		if (
			!(await device.applicationManager.isApplicationInstalled(appIdentifier))
		) {
			return true;
		}

		// A debug build that is run from its output folder (Windows) must be the one registered: not
		// a release package installed since, nor another checkout's folder.
		const { applicationManager } = device;
		if (!buildData.release && applicationManager.isRegisteredFrom) {
			const outputPath =
				buildData.outputPath || platformData.getBuildOutputPath(buildData);
			if (
				!(await applicationManager.isRegisteredFrom(appIdentifier, outputPath))
			) {
				return true;
			}
		}

		const deviceBuildInfo: IBuildInfo =
			await this.$buildInfoFileService.getDeviceBuildInfo(device, projectData);
		const localBuildInfo = this.$buildInfoFileService.getLocalBuildInfo(
			platformData,
			{
				...buildData,
				buildForDevice: !device.isEmulator,
				buildForMac: isIOSMacDevice(device),
			},
		);

		return (
			!localBuildInfo ||
			!deviceBuildInfo ||
			deviceBuildInfo.buildTime !== localBuildInfo.buildTime
		);
	}

	private async updateHashesOnDevice(data: {
		device: Mobile.IDevice;
		appIdentifier: string;
		outputFilePath: string;
		platformData: IPlatformData;
	}): Promise<void> {
		const { device, appIdentifier, platformData, outputFilePath } = data;

		if (
			!this.$mobileHelper.isAndroidPlatform(platformData.normalizedPlatformName)
		) {
			return;
		}

		let hashes = {};
		const hashesFilePath = path.join(outputFilePath, HASHES_FILE_NAME);
		if (this.$fs.exists(hashesFilePath)) {
			hashes = this.$fs.readJson(hashesFilePath);
		}

		await device.fileSystem.updateHashesOnDevice(hashes, appIdentifier);
	}
}
injector.register("deviceInstallAppService", DeviceInstallAppService);
