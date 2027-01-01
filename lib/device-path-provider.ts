import { fromWindowsRelativePathToUnix } from "./common/helpers";
import { APP_FOLDER_NAME } from "./constants";
import { LiveSyncPaths } from "./common/constants";
import * as path from "path";
import { IErrors } from "./common/declarations";
import { IPlatformsDataService } from "./definitions/platform";
import { injector } from "./common/yok";
import { HARMONYOS_FILES_DIR } from "./common/mobile/harmonyos/harmonyos-device-file-system";
import {
	TIZEN_APP_DIR,
	TIZEN_FILES_DIR,
} from "./common/mobile/tizen/tizen-device-file-system";
import { isIOSMacDevice } from "./common/mobile/ios/mac/ios-mac-constants";
import type { IOSMacDevice } from "./common/mobile/ios/mac/ios-mac-device";

export class DevicePathProvider implements IDevicePathProvider {
	constructor(
		private $mobileHelper: Mobile.IMobileHelper,
		private $iOSSimResolver: Mobile.IiOSSimResolver,
		private $errors: IErrors,
		private $platformsDataService: IPlatformsDataService,
	) {}

	public async getDeviceProjectRootPath(
		device: Mobile.IDevice,
		options: IDeviceProjectRootOptions,
	): Promise<string> {
		let projectRoot = "";
		if (isIOSMacDevice(device)) {
			projectRoot = (<IOSMacDevice>device).applicationBundlePath;
			if (!options.getDirname) {
				projectRoot = path.join(projectRoot, APP_FOLDER_NAME);
			}
		} else if (this.$mobileHelper.isApplePlatform(device.deviceInfo.platform)) {
			projectRoot = device.isEmulator
				? await this.$iOSSimResolver.iOSSim.getApplicationPath(
						device.deviceInfo.identifier,
						options.appIdentifier,
					)
				: LiveSyncPaths.IOS_DEVICE_PROJECT_ROOT_PATH;

			if (!projectRoot) {
				this.$errors.fail("Unable to get application path on device.");
			}

			if (!options.getDirname) {
				projectRoot = path.join(projectRoot, APP_FOLDER_NAME);
			}
		} else if (
			this.$mobileHelper.isAndroidPlatform(device.deviceInfo.platform)
		) {
			projectRoot = `${LiveSyncPaths.ANDROID_TMP_DIR_NAME}/${options.appIdentifier}`;
			if (!options.getDirname) {
				const hashService = (<Mobile.IAndroidDevice>(
					device
				)).fileSystem.getDeviceHashService(options.appIdentifier);
				const hashFile = await hashService.doesShasumFileExistsOnDevice();
				const syncFolderName =
					options.watch || hashFile
						? LiveSyncPaths.SYNC_DIR_NAME
						: LiveSyncPaths.FULLSYNC_DIR_NAME;
				projectRoot = path.join(projectRoot, syncFolderName);
			}
		} else if (
			this.$mobileHelper.isHarmonyOSPlatform(device.deviceInfo.platform)
		) {
			projectRoot = options.getDirname
				? HARMONYOS_FILES_DIR
				: `${HARMONYOS_FILES_DIR}/${APP_FOLDER_NAME}`;
		} else if (this.$mobileHelper.isTizenPlatform(device.deviceInfo.platform)) {
			projectRoot = options.getDirname ? TIZEN_FILES_DIR : TIZEN_APP_DIR;
		} else if (
			this.$mobileHelper.isWindowsPlatform(device.deviceInfo.platform) ||
			this.$mobileHelper.isLinuxPlatform(device.deviceInfo.platform) ||
			this.$mobileHelper.isXboxPlatform(device.deviceInfo.platform)
		) {
			const projectData = options.projectData;
			if (!projectData) {
				this.$errors.fail(
					"Unable to get the application path on the local device without the project data.",
				);
			}
			const platformData = this.$platformsDataService.getPlatformData(
				device.deviceInfo.platform,
				projectData,
			);
			if (options.getDirname) {
				// Where the installed build's .nsbuildinfo is kept. Not the build output: its
				// .nsbuildinfo describes the latest build, and sharing that one file made every
				// build look installed already.
				return platformData.appDestinationDirectoryPath;
			}
			// Sync into bin\app (the registered package root) so the running app
			// picks up changes without a rebuild.
			return path.join(
				platformData.getBuildOutputPath({} as never),
				APP_FOLDER_NAME,
			);
		}

		return fromWindowsRelativePathToUnix(projectRoot);
	}

	public getDeviceSyncZipPath(device: Mobile.IDevice): string {
		return this.$mobileHelper.isApplePlatform(device.deviceInfo.platform) &&
			!device.isEmulator
			? LiveSyncPaths.IOS_DEVICE_SYNC_ZIP_PATH
			: undefined;
	}
}

injector.register("devicePathProvider", DevicePathProvider);
