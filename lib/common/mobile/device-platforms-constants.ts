import { injector } from "../yok";

export class DevicePlatformsConstants
	implements Mobile.IDevicePlatformsConstants
{
	public iOS = "iOS";
	public Android = "Android";
	public visionOS = "visionOS";
	public Windows = "Windows";
	public Linux = "Linux";
	public Xbox = "Xbox";
	public HarmonyOS = "HarmonyOS";
	public Tizen = "Tizen";

	public isiOS(value: string) {
		return value.toLowerCase() === this.iOS.toLowerCase();
	}

	public isAndroid(value: string) {
		return value.toLowerCase() === this.Android.toLowerCase();
	}

	public isvisionOS(value: string) {
		return value.toLowerCase() === this.visionOS.toLowerCase();
	}

	public isWindows(value: string) {
		return value.toLowerCase() === this.Windows.toLowerCase();
	}

	public isLinux(value: string) {
		return value.toLowerCase() === this.Linux.toLowerCase();
	}

	public isXbox(value: string) {
		return value.toLowerCase() === this.Xbox.toLowerCase();
	}

	public isHarmonyOS(value: string) {
		return value.toLowerCase() === this.HarmonyOS.toLowerCase();
	}

	public isTizen(value: string) {
		return value.toLowerCase() === this.Tizen.toLowerCase();
	}
}
injector.register("devicePlatformsConstants", DevicePlatformsConstants);
