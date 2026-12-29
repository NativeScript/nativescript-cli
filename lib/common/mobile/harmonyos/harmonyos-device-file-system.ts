import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { APP_FOLDER_NAME } from "../../../constants";
import { sleep, fromWindowsRelativePathToUnix } from "../../helpers";
import { Hdc, quote } from "./hdc";

const DATA_DIR = "/data/storage/el2/base";

/** The app's `filesDir`. Debug builds run the `app` folder in it instead of the packaged one. */
export const HARMONYOS_FILES_DIR = `${DATA_DIR}/haps/entry/files`;

/** An app's sandbox can only be reached while the app runs, and is made when it first does. */
const NOT_RUNNING = /Invalid bundle name|no such file or directory/i;
const START_TIMEOUT = 10_000;

/** Takes the paths the app sees. Emulators with a root shell may not have `hdc -b`. */
export class HarmonyOSDeviceFileSystem implements Mobile.IDeviceFileSystem {
	private root: Promise<boolean> | undefined;

	constructor(
		private hdc: Hdc,
		private startApplication: (appId: string) => Promise<void>,
	) {}

	public async listFiles(
		devicePath: string,
		appIdentifier?: string,
	): Promise<string> {
		return this.shell(appIdentifier, (p) => `ls -a ${p(devicePath)}`);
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
		const content = await this.shell(
			appIdentifier,
			(p) => `cat ${p(deviceFilePath)}`,
		);
		if (/^(\S*: )?cat: .*(No such file|Permission denied)/i.test(content)) {
			throw new Error(content.trim());
		}
		return content;
	}

	public async putFile(
		localFilePath: string,
		deviceFilePath: string,
		appIdentifier: string,
	): Promise<void> {
		await this.send(appIdentifier, [
			{
				from: localFilePath,
				to: fromWindowsRelativePathToUnix(deviceFilePath),
			},
		]);
	}

	public async deleteFile(
		deviceFilePath: string,
		appIdentifier: string,
	): Promise<void> {
		await this.shell(appIdentifier, (p) => `rm -r ${p(deviceFilePath)}`);
	}

	public async transferFiles(
		deviceAppData: Mobile.IDeviceAppData,
		localToDevicePaths: Mobile.ILocalToDevicePathData[],
	): Promise<Mobile.ILocalToDevicePathData[]> {
		await this.send(
			deviceAppData.appIdentifier,
			localToDevicePaths.map((p) => ({
				from: p.getLocalPath(),
				to: p.getDevicePath(),
			})),
		);
		return localToDevicePaths;
	}

	public async transferDirectory(
		deviceAppData: Mobile.IDeviceAppData,
		localToDevicePaths: Mobile.ILocalToDevicePathData[],
		_projectFilesPath: string,
	): Promise<Mobile.ILocalToDevicePathData[]> {
		await this.deleteSyncedApp(deviceAppData.appIdentifier);
		return this.transferFiles(deviceAppData, localToDevicePaths);
	}

	public async deleteSyncedApp(appIdentifier: string): Promise<void> {
		await this.deleteFile(
			`${HARMONYOS_FILES_DIR}/${APP_FOLDER_NAME}`,
			appIdentifier,
		);
	}

	public async updateHashesOnDevice(): Promise<void> {
	}

	/** `hdc` merges a folder into the app's. */
	private async send(
		appId: string,
		files: { from: string; to: string }[],
	): Promise<void> {
		const stage = fs.mkdtempSync(path.join(os.tmpdir(), "ns-hdc-"));
		try {
			for (const { from, to } of files) {
				const relative = path.posix.relative(HARMONYOS_FILES_DIR, to);
				if (relative.startsWith("..")) {
					throw new Error(`${to} is not in ${HARMONYOS_FILES_DIR}.`);
				}
				if (fs.existsSync(from) && fs.statSync(from).isFile()) {
					const staged = path.join(stage, ...relative.split("/"));
					fs.mkdirSync(path.dirname(staged), { recursive: true });
					fs.copyFileSync(from, staged);
				}
			}
			const root = await this.isRoot();
			for (const entry of fs.readdirSync(stage)) {
				const local = path.join(stage, entry);
				// a folder goes into the one it's sent to, a file needs its name
				const to = fs.statSync(local).isDirectory()
					? HARMONYOS_FILES_DIR
					: `${HARMONYOS_FILES_DIR}/${entry}`;
				if (!root) {
					await this.inSandbox(appId, () =>
						this.hdc.run([
							"file",
							"send",
							"-b",
							appId,
							local,
							this.sandboxPath(to),
						]),
					);
					continue;
				}
				const dir = this.directPath(appId, HARMONYOS_FILES_DIR);
				await this.inSandbox(appId, async () => {
					if (
						/yes/.test(await this.hdc.shell(`[ -d ${quote(dir)} ] || echo yes`))
					) {
						throw new Error(`${dir}: no such file or directory`);
					}
					await this.hdc.run([
						"file",
						"send",
						local,
						this.directPath(appId, to),
					]);
				});
				await this.hdc.shell(
					`chown -R $(stat -c %u:%g ${quote(dir)}) ${quote(`${dir}/${entry}`)}`,
				);
			}
		} finally {
			fs.rmSync(stage, { recursive: true, force: true });
		}
	}

	private async shell(
		appId: string,
		command: (path: (devicePath: string) => string) => string,
	): Promise<string> {
		if (await this.isRoot()) {
			return this.hdc.shell(command((p) => quote(this.directPath(appId, p))));
		}
		return this.inSandbox(appId, () =>
			this.hdc.run([
				"shell",
				"-b",
				appId,
				command((p) => quote(this.sandboxPath(p))),
			]),
		);
	}

	private async inSandbox<T>(
		appId: string,
		action: () => Promise<T>,
	): Promise<T> {
		const deadline = Date.now() + START_TIMEOUT;
		let started = false;
		while (true) {
			try {
				return await action();
			} catch (e) {
				if (!NOT_RUNNING.test((e as Error).message) || Date.now() > deadline) {
					throw e;
				}
				if (!started) {
					started = true;
					await this.startApplication(appId);
				}
				await sleep(300);
			}
		}
	}

	private isRoot(): Promise<boolean> {
		this.root ??= this.hdc.shell("id").then(
			(id) => /\buid=0\b/.test(id),
			(e) => {
				this.root = undefined;
				throw e;
			},
		);
		return this.root;
	}

	/** Relative to the folder `hdc -b` works in. */
	private sandboxPath(devicePath: string): string {
		return devicePath.replace(/^\//, "");
	}

	private directPath(appId: string, devicePath: string): string {
		return devicePath.replace(DATA_DIR, `/data/app/el2/100/base/${appId}`);
	}
}
