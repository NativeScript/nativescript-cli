import { IInjector } from "../common/definitions/yok";
import { injector } from "../common/yok";
import { IErrors } from "../common/declarations";

export class LiveSyncServiceResolver implements ILiveSyncServiceResolver {
	constructor(
		private $errors: IErrors,
		private $injector: IInjector,
		private $mobileHelper: Mobile.IMobileHelper,
	) {}

	public resolveLiveSyncService(platform: string): IPlatformLiveSyncService {
		if (this.$mobileHelper.isApplePlatform(platform)) {
			return this.$injector.resolve("iOSLiveSyncService");
		} else if (this.$mobileHelper.isAndroidPlatform(platform)) {
			return this.$injector.resolve("androidLiveSyncService");
		} else if (this.$mobileHelper.isWindowsPlatform(platform)) {
			return this.$injector.resolve("windowsLiveSyncService");
		} else if (this.$mobileHelper.isLinuxPlatform(platform)) {
			return this.$injector.resolve("linuxLiveSyncService");
		} else if (this.$mobileHelper.isXboxPlatform(platform)) {
			return this.$injector.resolve("xboxLiveSyncService");
		} else if (this.$mobileHelper.isHarmonyOSPlatform(platform)) {
			return this.$injector.resolve("harmonyOSLiveSyncService");
		} else if (this.$mobileHelper.isTizenPlatform(platform)) {
			return this.$injector.resolve("tizenLiveSyncService");
		}

		this.$errors.fail(
			`Invalid platform ${platform}. Supported platforms are: ${this.$mobileHelper.platformNames.join(
				", ",
			)}`,
		);
	}
}
injector.register("liveSyncServiceResolver", LiveSyncServiceResolver);
