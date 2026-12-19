import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { ApplicationManagerBase } from "../application-manager-base";
import { IHooksService, IDictionary } from "../../declarations";
import { IBuildData } from "../../../definitions/build";
import { DevicePortal, IXboxPackage } from "./device-portal";
import { injector } from "../../yok";
import { IOptions } from "../../../declarations";

/** Where `ns run xbox` puts an app on the console: D:\DevelopmentFiles\LooseApps\<appId>. */
export function looseFolderFor(appId: string): string {
	return `LooseApps\\${appId}`;
}

/** Hashes of what was last uploaded, kept next to the staged build so redeploys send only changes. */
const DEPLOYED_STATE = ".xbox-deployed.json";

function walk(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
		const file = path.join(dir, e.name);
		return e.isDirectory() ? walk(file) : [file];
	});
}

function hashFile(file: string): string {
	return crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex");
}

/**
 * Installs a staged build (a loose app folder: host, app/ and AppxManifest.xml) on the console by
 * uploading it to LooseApps\<appId> and registering it, then launches and stops it over Device
 * Portal. The app's stderr (console.log) is written to LocalState\console.log by the host, and is
 * forwarded to the CLI's log while the app runs.
 */
export class XboxApplicationManager extends ApplicationManagerBase {
	private installed: IDictionary<string> = {};
	private logTimer: NodeJS.Timeout | null = null;
	private logPackage: string | null = null;

	constructor(
		$logger: ILogger,
		$hooksService: IHooksService,
		$deviceLogProvider: Mobile.IDeviceLogProvider,
		private portal: DevicePortal,
		private deviceIdentifier: string,
	) {
		super($logger, $hooksService, $deviceLogProvider);
		process.once("exit", () => this.stopLogs());
	}

	public async getInstalledApplications(): Promise<string[]> {
		return (await this.portal.packages()).map(
			(p) => p.PackageFullName.split("_")[0],
		);
	}

	public async isApplicationInstalled(appIdentifier: string): Promise<boolean> {
		return !!(await this.portal.packageFor(appIdentifier));
	}

	/** `packageFilePath` is the staged loose folder (see XboxProjectService.buildProject). */
	public async installApplication(
		packageFilePath: string,
		appIdentifier?: string,
		_buildData?: IBuildData,
	): Promise<void> {
		const stage = fs.statSync(packageFilePath).isDirectory()
			? packageFilePath
			: path.dirname(packageFilePath);
		const appId = appIdentifier ?? XboxApplicationManager.identityIn(stage);
		const existing = await this.portal.packageFor(appId);
		if (existing) {
			await this.portal.stop(existing.PackageFullName);
		}
		const { uploaded, total, changed } = await this.upload(stage, appId);
		this.$logger.info(
			uploaded === total
				? `Uploaded ${total} files to the console.`
				: `Uploaded ${uploaded} changed of ${total} files.`,
		);
		// a registered loose app reads its files from the folder: only a new manifest needs
		// registering again, which also resets the app type set in Dev Home (Game back to App)
		if (!existing || changed.includes("AppxManifest.xml")) {
			await this.portal.registerLooseFolder(appId);
		}
		this.installed[appId] = stage;
	}

	/** Uploads the files that changed since the last deploy of this folder. */
	public async upload(
		stage: string,
		appId: string,
		only?: string[],
	): Promise<{ uploaded: number; total: number; changed: string[] }> {
		// what's in the app's folder on the console, whichever stage (bin/ or release/) put it there:
		// kept next to both stages, in the platform's app project
		const statePath = path.join(stage, "..", "..", `${path.basename(stage)}${DEPLOYED_STATE}`);
		let state: IDictionary<string> = {};
		try {
			const saved = JSON.parse(fs.readFileSync(statePath, "utf8"));
			if (saved.appId === appId && saved.host === this.portal.connection.host) {
				state = saved.files ?? {};
			}
		} catch {
			// first deploy
		}
		const files = only ?? walk(stage);
		const root = looseFolderFor(appId);
		// a full deploy checks what's really on the console: another stage's deploy (debug and
		// release share the app's folder) may have replaced or removed files this state lists
		const remote = only ? null : await this.portal.listFiles(root);
		if (remote) {
			const present = new Set(remote.map((r) => r.toLowerCase()));
			for (const rel of Object.keys(state)) {
				if (!present.has(rel.toLowerCase())) delete state[rel];
			}
		}
		const folders = new Set<string>();
		const changed: string[] = [];
		for (const file of files) {
			const relLocal = path.relative(stage, file);
			const rel = relLocal.split(path.sep).join("\\");
			const hash = hashFile(file);
			if (state[rel] === hash) {
				continue;
			}
			// (dirname of the local path: the console's separators mean nothing to path on macOS/Linux)
			const relDir = path.dirname(relLocal);
			const dir = relDir === "." ? root : `${root}\\${relDir.split(path.sep).join("\\")}`;
			if (!folders.has(dir)) {
				await this.portal.ensureFolder(dir);
				folders.add(dir);
			}
			await this.portal.uploadFile(file, dir);
			state[rel] = hash;
			changed.push(rel);
		}
		if (remote) {
			// a full deploy mirrors the stage: drop what an earlier build (another stage, e.g. a debug
			// build's plaintext scripts under a source-protected release) left in the app's folder
			const local = new Set(files.map((f) => path.relative(stage, f).split(path.sep).join("\\").toLowerCase()));
			for (const rel of remote) {
				if (!local.has(rel.toLowerCase())) {
					const at = rel.lastIndexOf("\\");
					await this.portal.deleteFile(at < 0 ? root : `${root}\\${rel.slice(0, at)}`, rel.slice(at + 1));
					delete state[rel];
					this.$logger.trace(`Deleted ${rel} from the console (not in this build).`);
				}
			}
		}
		fs.writeFileSync(
			statePath,
			JSON.stringify({ appId, host: this.portal.connection.host, files: state }),
		);
		return { uploaded: changed.length, total: files.length, changed };
	}

	/** A file in the app's folder on the console (null if it isn't there). */
	public readFromApp(appId: string, fileName: string): Promise<Buffer | null> {
		return this.portal.downloadFile(looseFolderFor(appId), fileName);
	}

	/** Puts a local file in the app's folder on the console. */
	public async writeToApp(appId: string, localFile: string, fileName = path.basename(localFile)): Promise<void> {
		await this.portal.ensureFolder(looseFolderFor(appId));
		await this.portal.uploadFile(localFile, looseFolderFor(appId), fileName);
	}

	/** The Identity Name in a staged folder's AppxManifest.xml. */
	public static identityIn(stage: string): string {
		const manifest = fs.readFileSync(path.join(stage, "AppxManifest.xml"), "utf8");
		const match = manifest.match(/<Identity[^>]*\sName="([^"]+)"/);
		if (!match) {
			throw new Error(`No package identity in ${stage}\\AppxManifest.xml`);
		}
		return match[1];
	}

	public async uninstallApplication(appIdentifier: string): Promise<void> {
		const pkg = await this.portal.packageFor(appIdentifier);
		if (pkg) {
			await this.portal.uninstall(pkg.PackageFullName);
		}
		delete this.installed[appIdentifier];
	}

	public async startApplication(
		appData: Mobile.IStartApplicationData,
	): Promise<void> {
		const pkg = await this.requirePackage(appData.appId);
		await this.portal.stop(pkg.PackageFullName);
		await this.portal.deleteLocalState(pkg.PackageFullName, "console.log");
		await this.portal.deleteLocalState(pkg.PackageFullName, "host.log");
		await this.portal.launch(pkg);
		// --justlaunch: the log poll would keep the CLI running
		const options = injector.resolve<IOptions>("options");
		if (!appData.justLaunch && !options.justlaunch) {
			this.followLogs(pkg);
		}
	}

	public async stopApplication(appData: Mobile.IApplicationData): Promise<void> {
		const pkg = await this.portal.packageFor(appData.appId);
		if (pkg) {
			await this.portal.stop(pkg.PackageFullName);
		}
	}

	public async restartApplication(
		appData: Mobile.IStartApplicationData,
	): Promise<void> {
		await this.startApplication(appData);
	}

	public async getDebuggableApps(): Promise<
		Mobile.IDeviceApplicationInformation[]
	> {
		return [];
	}

	public async getDebuggableAppViews(
		_appIdentifiers: string[],
	): Promise<IDictionary<Mobile.IDebugWebViewInfo[]>> {
		return {};
	}

	private async requirePackage(appId: string): Promise<IXboxPackage> {
		const pkg = await this.portal.packageFor(appId);
		if (!pkg) {
			throw new Error(`${appId} is not installed on the console.`);
		}
		return pkg;
	}

	/**
	 * Polls the app's LocalState logs (deleted before each launch) and forwards new lines:
	 * console.log (the app's stdout/stderr) and the host's JS errors from host.log.
	 */
	private followLogs(pkg: IXboxPackage): void {
		this.stopLogs();
		this.logPackage = pkg.PackageFullName;
		const sources = [
			{ file: "console.log", offset: 0, pending: "", keep: (l: string) => !l.includes("winmd sideload skipped") },
			{ file: "host.log", offset: 0, pending: "", keep: (l: string) => /\[host\] js:|error|panic/i.test(l) },
		];
		const poll = async () => {
			for (const src of sources) {
				const data = await this.portal.readLocalState(pkg.PackageFullName, src.file);
				if (this.logPackage !== pkg.PackageFullName) return;
				if (!data) continue;
				if (data.length < src.offset) src.offset = 0;
				if (data.length > src.offset) {
					src.pending += data.subarray(src.offset).toString("utf8");
					src.offset = data.length;
					const lines = src.pending.split(/\r?\n/);
					src.pending = lines.pop() ?? "";
					for (const line of lines) {
						if (line && src.keep(line)) {
							this.$deviceLogProvider.logData(line, "Xbox", this.deviceIdentifier);
						}
					}
				}
			}
			this.logTimer = setTimeout(poll, 700);
		};
		this.logTimer = setTimeout(poll, 1000);
	}

	private stopLogs(): void {
		if (this.logTimer) {
			clearTimeout(this.logTimer);
			this.logTimer = null;
		}
		this.logPackage = null;
	}
}
