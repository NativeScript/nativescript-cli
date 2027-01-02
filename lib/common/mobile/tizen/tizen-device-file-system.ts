import * as fs from "fs";
import * as path from "path";
import { APP_FOLDER_NAME } from "../../../constants";
import { fromWindowsRelativePathToUnix } from "../../helpers";
import {
	DevConnection,
	NotRunningError,
	TizenDevChannel,
} from "./tizen-dev-channel";

/** The root of the files a debug build lets the CLI change. They are only reachable while the app runs. */
export const TIZEN_FILES_DIR = "/files";

/** The copy of the app's JavaScript that runs instead of the packaged one. */
export const TIZEN_APP_DIR = `${TIZEN_FILES_DIR}/${APP_FOLDER_NAME}`;

const START_TIMEOUT = 15_000;

export class TizenDeviceFileSystem implements Mobile.IDeviceFileSystem {
	constructor(
		private channel: TizenDevChannel,
		private startApplication: (appId: string) => Promise<void>,
	) {}

	public async listFiles(): Promise<any> {
		throw new Error("Listing files is not supported on Samsung TVs.");
	}

	public async getFile(
		deviceFilePath: string,
		appIdentifier: string,
		outputFilePath?: string,
	): Promise<void> {
		const content = await this.getFileContent(deviceFilePath, appIdentifier);
		if (outputFilePath) {
			fs.writeFileSync(outputFilePath, content);
		}
	}

	public async getFileContent(
		deviceFilePath: string,
		appIdentifier: string,
	): Promise<string> {
		let content: Buffer;
		await this.withApp(appIdentifier, async (connection) => {
			content = await connection.get(this.relative(deviceFilePath));
		});
		return content.toString("utf8");
	}

	public async putFile(
		localFilePath: string,
		deviceFilePath: string,
		appIdentifier: string,
	): Promise<void> {
		await this.withApp(appIdentifier, (connection) =>
			this.put(connection, localFilePath, deviceFilePath),
		);
	}

	public async deleteFile(
		deviceFilePath: string,
		appIdentifier: string,
	): Promise<void> {
		await this.withApp(appIdentifier, (connection) =>
			connection.send(`delete ${this.relative(deviceFilePath)}`),
		);
	}

	public async transferFiles(
		deviceAppData: Mobile.IDeviceAppData,
		localToDevicePaths: Mobile.ILocalToDevicePathData[],
	): Promise<Mobile.ILocalToDevicePathData[]> {
		await this.withApp(deviceAppData.appIdentifier, (connection) =>
			this.putAll(connection, localToDevicePaths),
		);
		return localToDevicePaths;
	}

	public async transferDirectory(
		deviceAppData: Mobile.IDeviceAppData,
		localToDevicePaths: Mobile.ILocalToDevicePathData[],
		_projectFilesPath: string,
	): Promise<Mobile.ILocalToDevicePathData[]> {
		await this.withApp(deviceAppData.appIdentifier, async (connection) => {
			await connection.send("clear");
			await this.putAll(connection, localToDevicePaths);
		});
		return localToDevicePaths;
	}

	public async updateHashesOnDevice(): Promise<void> {}

	private async putAll(
		connection: DevConnection,
		paths: Mobile.ILocalToDevicePathData[],
	): Promise<void> {
		for (const file of paths) {
			await this.put(connection, file.getLocalPath(), file.getDevicePath());
		}
	}

	private async put(
		connection: DevConnection,
		from: string,
		to: string,
	): Promise<void> {
		if (fs.existsSync(from) && fs.statSync(from).isFile()) {
			const content = fs.readFileSync(from);
			await connection.send(
				`put ${content.length} ${this.relative(to)}`,
				content,
			);
		}
	}

	private relative(devicePath: string): string {
		const file = path.posix.relative(
			TIZEN_FILES_DIR,
			fromWindowsRelativePathToUnix(devicePath),
		);
		if (!file || file.startsWith("..")) {
			throw new Error(`${devicePath} is not in ${TIZEN_FILES_DIR}.`);
		}
		return file;
	}

	private async withApp(
		appId: string,
		action: (connection: DevConnection) => Promise<unknown>,
	): Promise<void> {
		let connection: DevConnection;
		try {
			connection = await this.channel.connect();
		} catch (e) {
			if (!(e instanceof NotRunningError)) {
				throw e;
			}
			await this.startApplication(appId);
			connection = await this.channel.connectWithin(START_TIMEOUT);
		}
		try {
			await action(connection);
		} finally {
			connection.close();
		}
	}
}
