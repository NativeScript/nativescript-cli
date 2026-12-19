import * as fs from "fs";
import * as path from "path";
import { LinuxDeviceFileSystem } from "../linux/linux-device-file-system";
import { XboxApplicationManager } from "./xbox-application-manager";

/** The CLI's build info file (see BuildInfoFileService). */
const BUILD_INFO = ".nsbuildinfo";

/** The staged loose folder a synced file belongs to (the one holding AppxManifest.xml). */
function stageOf(file: string): string | null {
	let dir = path.dirname(file);
	while (dir !== path.dirname(dir)) {
		if (fs.existsSync(path.join(dir, "AppxManifest.xml"))) {
			return dir;
		}
		dir = path.dirname(dir);
	}
	return null;
}

/**
 * LiveSync writes into the staged build (bin/<name>/app, see DevicePathProvider) like on a
 * desktop, then the changed files are uploaded to the app's loose folder on the console, where
 * the registered app reads them on its next launch.
 */
export class XboxDeviceFileSystem extends LinuxDeviceFileSystem {
	constructor(private applicationManager: XboxApplicationManager) {
		super();
	}

	/**
	 * The build info that decides whether to reinstall is kept on the console (in the app's loose
	 * folder), not beside the staged build, which is also where the local build info lives: there
	 * the two would always match and a new build (a new host, a rebuilt addon) would never install.
	 */
	public async getFile(
		deviceFilePath: string,
		appIdentifier: string,
		outputFilePath?: string,
	): Promise<void> {
		if (path.basename(deviceFilePath) !== BUILD_INFO) {
			return super.getFile(deviceFilePath, appIdentifier, outputFilePath);
		}
		const data = await this.applicationManager.readFromApp(
			appIdentifier,
			BUILD_INFO,
		);
		if (!data) throw new Error(`No ${BUILD_INFO} on the console.`);
		if (outputFilePath) fs.writeFileSync(outputFilePath, data);
	}

	public async getFileContent(
		deviceFilePath: string,
		appIdentifier: string,
	): Promise<string> {
		if (path.basename(deviceFilePath) !== BUILD_INFO) {
			return super.getFileContent(deviceFilePath, appIdentifier);
		}
		const data = await this.applicationManager.readFromApp(
			appIdentifier,
			BUILD_INFO,
		);
		return data ? data.toString("utf8") : null;
	}

	/** A file put into a staged loose folder (the app's dev-server.json) is uploaded too. */
	public async putFile(
		localFilePath: string,
		deviceFilePath: string,
		appIdentifier: string,
	): Promise<void> {
		if (path.basename(deviceFilePath) !== BUILD_INFO) {
			await super.putFile(localFilePath, deviceFilePath, appIdentifier);
			await this.uploadFiles([deviceFilePath]);
			return;
		}
		await this.applicationManager.writeToApp(
			appIdentifier,
			localFilePath,
			BUILD_INFO,
		);
	}

	public async transferFiles(
		deviceAppData: Mobile.IDeviceAppData,
		localToDevicePaths: Mobile.ILocalToDevicePathData[],
	): Promise<Mobile.ILocalToDevicePathData[]> {
		await super.transferFiles(deviceAppData, localToDevicePaths);
		await this.uploadSynced(localToDevicePaths);
		return localToDevicePaths;
	}

	public async transferDirectory(
		deviceAppData: Mobile.IDeviceAppData,
		localToDevicePaths: Mobile.ILocalToDevicePathData[],
		projectFilesPath: string,
	): Promise<Mobile.ILocalToDevicePathData[]> {
		await super.transferDirectory(
			deviceAppData,
			localToDevicePaths,
			projectFilesPath,
		);
		await this.uploadSynced(localToDevicePaths);
		return localToDevicePaths;
	}

	private uploadSynced(
		localToDevicePaths: Mobile.ILocalToDevicePathData[],
	): Promise<void> {
		return this.uploadFiles(localToDevicePaths.map((p) => p.getDevicePath()));
	}

	private async uploadFiles(files: string[]): Promise<void> {
		const byStage = new Map<string, string[]>();
		for (const file of files) {
			if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) continue;
			const stage = stageOf(file);
			if (!stage) continue;
			byStage.set(stage, [...(byStage.get(stage) ?? []), file]);
		}
		for (const [stage, stageFiles] of byStage) {
			await this.applicationManager.upload(
				stage,
				XboxApplicationManager.identityIn(stage),
				stageFiles,
			);
		}
	}
}
