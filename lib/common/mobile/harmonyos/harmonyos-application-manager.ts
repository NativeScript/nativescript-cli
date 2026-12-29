import { ChildProcess } from "child_process";
import { ApplicationManagerBase } from "../application-manager-base";
import { IHooksService, IDictionary } from "../../declarations";
import { IBuildData } from "../../../definitions/build";
import { IOptions } from "../../../declarations";
import { sleep } from "../../helpers";
import { injector } from "../../yok";
import { Hdc, HdcError } from "./hdc";
import { HarmonyOSDeviceFileSystem } from "./harmonyos-device-file-system";

const INSPECTOR_PORT = 9229;
const INSTALL_TIMEOUT = 5 * 60_000;
const START_TIMEOUT = 5_000;

const INSTALL_HINTS: { code: RegExp; hint: string }[] = [
	{
		code: /9568319|9568320|9568321/,
		hint:
			"Devices only install signed apps. Open platforms/harmonyos in DevEco Studio, sign in, and turn on " +
			"File > Project Structure > Signing Configs > Automatically generate signature. Then run this command again.",
	},
	{
		code: /9568322|9568393/,
		hint: "The app's signature isn't valid for this device. Generate it again in DevEco Studio with the device connected.",
	},
	{
		code: /9568289/,
		hint: "The app asks for a permission that its signature doesn't allow, see requestPermissions in module.json5.",
	},
	{
		code: /9568332|9568286|9568336/,
		hint: "The installed app was signed differently. Uninstall it from the device, which also deletes its data.",
	},
	{
		code: /9568297/,
		hint: "The device's system is older than compatibleSdkVersion in the app's build-profile.json5.",
	},
];

export class HarmonyOSApplicationManager extends ApplicationManagerBase {
	public readonly fileSystem: HarmonyOSDeviceFileSystem;
	private abilities: IDictionary<string> = {};
	private logs: ChildProcess | null = null;
	private localInspectorPort: number | null = null;

	constructor(
		$logger: ILogger,
		$hooksService: IHooksService,
		$deviceLogProvider: Mobile.IDeviceLogProvider,
		private hdc: Hdc,
		private deviceIdentifier: string,
	) {
		super($logger, $hooksService, $deviceLogProvider);
		this.fileSystem = new HarmonyOSDeviceFileSystem(hdc, (appId) =>
			this.launch(appId),
		);
		process.once("exit", () => this.stopLogs());
	}

	public async getInstalledApplications(): Promise<string[]> {
		return [
			...(await this.hdc.shell("bm dump -a")).matchAll(/^\s+([\w.]+)\s*$/gm),
		].map((m) => m[1]);
	}

	public async installApplication(
		packageFilePath: string,
		appIdentifier?: string,
		buildData?: IBuildData,
	): Promise<void> {
		const output = await this.hdc.tryRun(
			["install", "-r", packageFilePath],
			INSTALL_TIMEOUT,
		);
		if (!/install bundle successfully/i.test(output)) {
			const hint = INSTALL_HINTS.find(({ code }) => code.test(output))?.hint;
			throw new Error([output.trim(), hint].filter(Boolean).join("\n"));
		}
		if (appIdentifier) {
			delete this.abilities[appIdentifier];
			if (!buildData?.release) {
				await this.fileSystem.deleteSyncedApp(appIdentifier);
			}
		}
	}

	public async uninstallApplication(appIdentifier: string): Promise<void> {
		await this.hdc.run(["uninstall", appIdentifier]);
	}

	public async startApplication(
		appData: Mobile.IStartApplicationData,
	): Promise<void> {
		if (appData.waitForDebugger) {
			this.$logger.warn("--debug-brk is not supported on HarmonyOS.");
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
		this.stopLogs();
		await this.hdc.shell(`aa force-stop ${appData.appId}`);
	}

	public async pid(appId: string): Promise<string | undefined> {
		return (await this.hdc.shell(`pidof ${appId}`)).match(/^\d+/)?.[0];
	}

	public async signalLiveSync(appId: string): Promise<boolean> {
		if (!(await this.pid(appId))) {
			return false;
		}
		await this.launch(appId, "--ps nativescript livesync");
		return true;
	}

	public async forwardInspector(): Promise<number> {
		if (this.localInspectorPort) {
			return this.localInspectorPort;
		}
		const first =
			parseInt(process.env.NS_HARMONYOS_INSPECTOR_PORT, 10) || INSPECTOR_PORT;
		let failure: Error;
		for (let port = first; port < first + 10; port++) {
			try {
				await this.hdc.run(["fport", `tcp:${port}`, `tcp:${INSPECTOR_PORT}`]);
				return (this.localInspectorPort = port);
			} catch (e) {
				const tasks = await this.hdc.tryRun(["fport", "ls"]);
				if (
					tasks
						.split("\n")
						.some(
							(t) =>
								t.startsWith(this.hdc.target) &&
								t.includes(`tcp:${port} tcp:${INSPECTOR_PORT}`),
						)
				) {
					return (this.localInspectorPort = port);
				}
				failure = e as Error;
			}
		}
		throw failure;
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

	private async launch(appId: string, parameters = ""): Promise<void> {
		const ability = (this.abilities[appId] ??= await this.mainAbility(appId));
		const output = await this.hdc.tryRun([
			"shell",
			`aa start -a ${ability} -b ${appId} ${parameters}`.trim(),
		]);
		if (!/start ability successfully/i.test(output)) {
			throw new HdcError(
				/10106102|screen is locked/i.test(output)
					? "The device is locked. Unlock it and try again."
					: `${appId} didn't start: ${output.trim()}`,
				output,
			);
		}
	}

	private async mainAbility(appId: string): Promise<string> {
		const output = await this.hdc.tryRun(["shell", `bm dump -n ${appId}`]);
		try {
			const info = JSON.parse(output.slice(output.indexOf("{")));
			const modules: { moduleName: string; mainElementName?: string }[] =
				info.hapModuleInfos;
			const entry =
				modules.find((m) => m.moduleName === info.mainEntry) ?? modules[0];
			return entry.mainElementName || "EntryAbility";
		} catch {
			throw new Error(`${appId} is not installed on the device.`);
		}
	}

	private async followLogs(appId: string): Promise<void> {
		const deadline = Date.now() + START_TIMEOUT;
		let pid = await this.pid(appId);
		while (!pid && Date.now() < deadline) {
			await sleep(200);
			pid = await this.pid(appId);
		}
		if (!pid) {
			this.$logger.warn(`${appId} stopped right after it started.`);
			return;
		}
		// `hdc hilog` ignores filters
		const logs = this.hdc.spawn(["shell", `hilog -T NativeScript -P ${pid}`]);
		this.logs = logs;
		let pending = "";
		logs.stdout.setEncoding("utf8");
		logs.stdout.on("data", (chunk: string) => {
			const lines = (pending + chunk).split(/\r?\n/);
			pending = lines.pop();
			for (const line of lines) {
				// 12-28 19:03:48.297  2452  2509 I A04e53/NativeScript: text
				const text = line.match(/NativeScript: (.*)$/)?.[1];
				if (text !== undefined) {
					this.$deviceLogProvider.logData(
						text,
						"HarmonyOS",
						this.deviceIdentifier,
					);
				}
			}
		});
	}

	private stopLogs(): void {
		this.logs?.kill();
		this.logs = null;
	}
}
