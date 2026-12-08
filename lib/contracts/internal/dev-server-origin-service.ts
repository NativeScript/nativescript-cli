import { Contract } from "../../common/di/contract";

export interface IDevServerOriginOptions {
	/** Android: `adb reverse tcp:<port> tcp:<port>` is confirmed for the device. */
	adbReverse?: boolean;
}

/**
 * Decides, per device, the origin an app uses to reach the platform's Vite
 * dev server, and the content of the `dev-server.json` file that hands the
 * origin and the dev server's token to the app.
 */
@Contract()
export abstract class DevServerOriginService {
	/**
	 * The token of the platform's dev server. Generated on first use and kept
	 * for the life of the process, so a restarted dev server still accepts the
	 * files already on the devices.
	 */
	abstract getToken(platform: string): string;

	/**
	 * Chooses the device's origin from what the CLI knows about how it reaches
	 * this machine, records it and resolves it. A physical iOS / visionOS
	 * device uses its USB tunnel only while one is open.
	 */
	abstract chooseOrigin(
		device: Mobile.IDevice,
		options?: IDevServerOriginOptions,
	): Promise<string>;

	/** The device's last chosen origin, if any. */
	abstract getOrigin(deviceIdentifier: string): string | undefined;

	/**
	 * The `dev-server.json` content for the device, or null when no origin was
	 * chosen for it, in which case nothing is delivered.
	 */
	abstract getDevServerFile(deviceIdentifier: string): string | null;

	abstract forget(deviceIdentifier: string): void;
}
