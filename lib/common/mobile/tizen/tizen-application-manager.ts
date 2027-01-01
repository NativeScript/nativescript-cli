import { ApplicationManagerBase } from "../application-manager-base";
import { IHooksService, IDictionary } from "../../declarations";
import { IOptions } from "../../../declarations";
import { injector } from "../../yok";
import { Sdb } from "./sdb";
import {
	DevConnection,
	NotRunningError,
	TizenDevChannel,
} from "./tizen-dev-channel";
import { TizenDeviceFileSystem } from "./tizen-device-file-system";

const INSPECTOR_PORT = 9229;
const INSTALL_TIMEOUT = 5 * 60_000;
const START_TIMEOUT = 15_000;
// The runtime is built for .NET 6, and TVs before Tizen 6.0 also refuse native code.
const MIN_TIZEN_VERSION = 8;

const INSTALL_HINTS: { code: RegExp; hint: string }[] = [
	{
		code: /\b-11\b|author certificate/i,
		hint: "The installed app was signed differently. Uninstall it from the TV, which also deletes its data.",
	},
	{
		code: /\b-1[2-7]\b|certificate|signature/i,
		hint: "The certificate doesn't allow this TV. Make a Samsung certificate that has the TV's DUID in Tizen Studio's Certificate Manager.",
	},
	{
		code: /api[- ]version/i,
		hint: "The TV's system is older than api-version in the app's tizen-manifest.xml.",
	},
];

export class TizenApplicationManager extends ApplicationManagerBase {
	public readonly fileSystem: TizenDeviceFileSystem;
	private channel: TizenDevChannel;
	private logs: DevConnection | null = null;

	constructor(
		$logger: ILogger,
		$hooksService: IHooksService,
		$deviceLogProvider: Mobile.IDeviceLogProvider,
		private sdb: Sdb,
		private deviceIdentifier: string,
		private tizenVersion: string,
	) {
		super($logger, $hooksService, $deviceLogProvider);
		this.channel = new TizenDevChannel(sdb);
		this.fileSystem = new TizenDeviceFileSystem(this.channel, (appId) =>
			this.launch(appId),
		);
	}

	public async getInstalledApplications(): Promise<string[]> {
		return [
			...(await this.sdb.command("applist")).matchAll(
				/^\s*'.*'\s+'([^']+)'\s*$/gm,
			),
		].map((m) => m[1]);
	}

	public async installApplication(packageFilePath: string): Promise<void> {
		// older TVs install the app and report that it started, but it never runs
		if (parseInt(this.tizenVersion, 10) < MIN_TIZEN_VERSION) {
			throw new Error(
				`This TV has Tizen ${this.tizenVersion}. NativeScript apps need Tizen ${MIN_TIZEN_VERSION}.0 or later, which TVs from 2024 on have`,
			);
		}
		const output = await this.sdb.run(
			["install", packageFilePath],
			INSTALL_TIMEOUT,
		);
		if (!/install completed|key\[end\] val\[ok\]/i.test(output)) {
			const reason = output
				.split("\n")
				.filter((line) => /fail|error|reason/i.test(line))
				.join("\n");
			const hint = INSTALL_HINTS.find(({ code }) => code.test(reason))?.hint;
			throw new Error(
				[reason.trim() || output.trim(), hint].filter(Boolean).join("\n"),
			);
		}
	}

	public async uninstallApplication(appIdentifier: string): Promise<void> {
		const output = await this.sdb.run(["uninstall", appIdentifier]);
		if (/not installed|failed/i.test(output)) {
			throw new Error(output.trim());
		}
	}

	public async startApplication(
		appData: Mobile.IStartApplicationData,
	): Promise<void> {
		if (appData.waitForDebugger) {
			this.$logger.warn("--debug-brk is not supported on Samsung TVs.");
		}
		await this.stopApplication(appData);
		await this.launch(appData.appId);
		if (
			!appData.justLaunch &&
			!injector.resolve<IOptions>("options").justlaunch
		) {
			await this.followLogs(appData.appId);
		}
	}

	public async stopApplication(
		appData: Mobile.IApplicationData,
	): Promise<void> {
		this.logs?.close();
		this.logs = null;
		await this.sdb.command("kill", appData.appId);
	}

	public async isRunning(): Promise<boolean> {
		try {
			(await this.channel.connect()).close();
			return true;
		} catch (e) {
			if (e instanceof NotRunningError) {
				return false;
			}
			throw e;
		}
	}

	public async signalLiveSync(): Promise<boolean> {
		try {
			const connection = await this.channel.connect();
			try {
				await connection.send("livesync");
			} finally {
				connection.close();
			}
			return true;
		} catch (e) {
			if (e instanceof NotRunningError) {
				return false;
			}
			throw e;
		}
	}

	public forwardInspector(): Promise<number> {
		return this.sdb.forward(INSPECTOR_PORT);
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

	private async launch(appId: string): Promise<void> {
		const output = await this.sdb.command("execute", appId);
		if (!/successfully launched/i.test(output)) {
			throw new Error(
				/not available/i.test(output)
					? `${appId} is not installed on the TV.`
					: `${appId} didn't start: ${output.trim()}`,
			);
		}
	}

	private async followLogs(appId: string): Promise<void> {
		let connection: DevConnection;
		try {
			connection = await this.channel.connectWithin(START_TIMEOUT);
		} catch (e) {
			this.$logger.warn(
				e instanceof NotRunningError
					? `No output from ${appId}: it stopped, or is a release build.`
					: (e as Error).message,
			);
			return;
		}
		this.logs = connection;
		void connection.follow((line) =>
			this.$deviceLogProvider.logData(line, "Tizen", this.deviceIdentifier),
		);
	}
}
