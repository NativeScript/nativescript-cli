import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawn } from "child_process";
import { ApplicationManagerBase } from "../application-manager-base";
import {
	IHooksService,
	IChildProcess,
	IDictionary,
	ISpawnResult,
} from "../../declarations";
import { IBuildData } from "../../../definitions/build";
import { ICleanupService } from "../../../definitions/cleanup-service";
import { IOptions } from "../../../declarations";
import { ISpawnCommandInfo } from "../../../detached-processes/cleanup-process-definitions";
import { getWindowsExecutableName } from "./windows-executable";

// LocalState sentinel files shared with the app host (RuntimeHost.cs).
export const WINDOWS_INSPECTOR_MARKER = "ns-inspector";
export const WINDOWS_DEBUGBREAK_MARKER = "ns-debugbreak";
export const WINDOWS_DEBUGGER_STARTED_MARKER = "ns-debugger-started";
// Present while the app's debug host is watching for WINDOWS_LIVESYNC_MARKER.
export const WINDOWS_LIVESYNC_READY_MARKER = "ns-livesync-ready";
export const WINDOWS_LIVESYNC_MARKER = "ns-livesync";
// {"pid", "startTime"} of the CLI that launched the app: a debug host exits when that process does
// (DevSessionWatchdog.cs), so a killed CLI doesn't leave the app running.
export const WINDOWS_DEV_SESSION_MARKER = "ns-dev-session";

// Start time (Unix ms) of this CLI process, as the app reads it from the process. Resolved once.
let cliStartTime: Promise<number> | null = null;

// Ends the processes started from $exe, and no others: an app with the same name started from
// another folder (another checkout, another app) is left alone.
const STOP_PROCESSES_OF_EXE =
	"Get-Process -Name ([WildcardPattern]::Escape([IO.Path]::GetFileNameWithoutExtension($exe))) -ErrorAction SilentlyContinue | " +
	"Where-Object { $_.Path -eq $exe } | " +
	"ForEach-Object { $_.Kill(); [void]$_.WaitForExit(10000) }";

const samePath = (a: string, b: string): boolean =>
	path.resolve(a).replace(/[\\/]+$/, "").toLowerCase() ===
	path.resolve(b).replace(/[\\/]+$/, "").toLowerCase();

export class WindowsApplicationManager extends ApplicationManagerBase {
	private _runningPid: number | null = null;
	// Keyed by appId so multiple UWP apps don't stomp each other's cached PFN.
	private _packageFamilyNames: Map<string, string> = new Map();
	// Folder each app's package is registered from (bin\ for a debug run), keyed like the PFNs.
	private _installLocations: Map<string, string> = new Map();
	// Populated by installApplication for .exe builds; keyed by both appIdentifier
	// and exe-basename so the two lookup paths in startApplication both work.
	private _installedExePaths: IDictionary<string> = {};
	// The stop scheduled for when the CLI exits, per app.
	private _stopOnExit: Map<string, ISpawnCommandInfo> = new Map();

	constructor(
		$logger: ILogger,
		$hooksService: IHooksService,
		$deviceLogProvider: Mobile.IDeviceLogProvider,
		private $childProcess: IChildProcess,
		private _restartLogStream?: () => Promise<void>,
		private $cleanupService?: ICleanupService,
		private $options?: IOptions,
	) {
		super($logger, $hooksService, $deviceLogProvider);
	}

	public async getInstalledApplications(): Promise<string[]> {
		try {
			const result = await this.$childProcess.spawnFromEvent(
				"powershell.exe",
				[
					"-NoProfile",
					"-Command",
					// Package Name is the app id (config `id` / `windows.id`).
					"Get-AppxPackage | Select-Object -ExpandProperty Name",
				],
				"close",
				{},
				{ throwError: false },
			);
			return (result.stdout || "")
				.split(/\r?\n/)
				.map((s: string) => s.trim())
				.filter(Boolean);
		} catch {
			return [];
		}
	}

	// The base class checks getInstalledApplications(), which only knows about UWP
	// packages. Override so that EXE-based apps registered via installApplication()
	// are also considered "installed" without a PowerShell round-trip.
	public async isApplicationInstalled(appIdentifier: string): Promise<boolean> {
		if (
			appIdentifier &&
			Object.prototype.hasOwnProperty.call(
				this._installedExePaths,
				appIdentifier,
			)
		) {
			return true;
		}
		return super.isApplicationInstalled(appIdentifier);
	}

	public async installApplication(
		packageFilePath: string,
		appIdentifier?: string,
		_buildData?: IBuildData,
	): Promise<void> {
		if (packageFilePath?.toLowerCase().endsWith(".exe")) {
			this.$logger.info(`[Windows] Registering EXE: ${packageFilePath}`);
			const exeBase = path.basename(
				packageFilePath,
				path.extname(packageFilePath),
			);
			if (appIdentifier) {
				this._installedExePaths[appIdentifier] = packageFilePath;
			}
			// Secondary key so the projectName-based lookup in startApplication works
			// even when appIdentifier differs from the exe filename.
			this._installedExePaths[exeBase] = packageFilePath;
			return;
		}

		this.$logger.info(`[Windows] Installing MSIX/APPX from: ${packageFilePath}`);
		// Two distinct artifact shapes reach here (see WindowsProjectService's
		// getValidBuildOutputData): a debug build resolves to the loose bin/ output's
		// AppxManifest.xml, meant for `-Register` (in-place dev registration; no signature
		// validation, matches "AppxManifest.xml triggers Add-AppxPackage -Register (dev flow)");
		// a release build resolves to the packaged .msix/.msixupload under AppPackages/, which
		// `-Register` rejects outright ("An invalid manifest file name was passed to this
		// function") and which instead needs a plain package install via `-Path`. Exactly what
		// the generated Install.ps1/Add-AppDevPackage.ps1 next to it do. A `-Path` install of an
		// unsigned release package still fails signature validation (0x800B0100); that's expected
		// pass `--certificate`/`--certificate-thumbprint` at build time for a sideloadable
		// release package, this isn't something the install step can paper over.
		const isLooseManifest = packageFilePath.toLowerCase().endsWith("appxmanifest.xml");
		// Thread through any Dependencies\<arch>\*.msix (e.g. the Windows App SDK runtime
		// framework package) the same way Add-AppDevPackage.ps1 does via `-DependencyPath`.
		// Needed on a machine that doesn't already have that framework package installed.
		const arch = process.arch === "arm64" ? "arm64" : "x64";
		const dependencyDir = path.join(path.dirname(packageFilePath), "Dependencies", arch);
		if (isLooseManifest) {
			await this._registerLooseLayout(packageFilePath, appIdentifier);
			return;
		}
		// A package install doesn't replace a development registration of the same version
		// (0x80073CFB), so the existing package is removed first.
		if (appIdentifier) {
			try {
				this.$logger.info(`[Windows] Attempting to remove existing package: ${appIdentifier}`);
				await this.uninstallApplication(appIdentifier);
			} catch (err) {
				this.$logger.warn(`[Windows] Pre-install uninstall failed: ${err}`);
			}
		}
		const addAppxCommand = fs.existsSync(dependencyDir)
			? "$deps = Get-ChildItem -LiteralPath $env:NS_APPX_DEPS -Filter *.msix -ErrorAction SilentlyContinue; " +
				"if ($deps) { Add-AppxPackage -Path $env:NS_APPX_PATH -DependencyPath $deps.FullName -ForceApplicationShutdown } " +
				"else { Add-AppxPackage -Path $env:NS_APPX_PATH -ForceApplicationShutdown }"
			: "Add-AppxPackage -Path $env:NS_APPX_PATH -ForceApplicationShutdown";
		await this._powershell(
			addAppxCommand,
			{ NS_APPX_PATH: packageFilePath, NS_APPX_DEPS: dependencyDir },
			true,
		);
		// Pre-warm the PFN cache so startApplication does not need to resolve it.
		if (appIdentifier) {
			this._packageFamilyNames.delete(appIdentifier);
			this._installLocations.delete(appIdentifier);
			await this._resolvePackageFamilyName(appIdentifier);
		}
	}

	/**
	 * Registers the loose debug layout (bin\AppxManifest.xml) in place, keeping the app's LocalState,
	 * which Remove-AppxPackage deletes:
	 * - Re-registering the folder the package already runs from updates it when only its files
	 *   changed.
	 * - A changed manifest can't be re-registered at the same version (0x80073CFB), so the
	 *   development package is removed with -PreserveApplicationData and registered again.
	 * - A package of the same name registered from elsewhere (another checkout, a release install)
	 *   is removed first: -Register of a different folder keeps the old registration.
	 * Anything else falls back to uninstalling and registering.
	 */
	private async _registerLooseLayout(
		manifestPath: string,
		appIdentifier?: string,
	): Promise<void> {
		const register =
			"Add-AppxPackage -ForceApplicationShutdown -Register -Path $env:NS_APPX_PATH";
		const values = { NS_APPX_PATH: manifestPath, NS_APP_ID: appIdentifier ?? "" };
		if (!appIdentifier) {
			await this._powershell(register, values, true);
			return;
		}
		const script =
			"$ErrorActionPreference = 'Stop'; " +
			"$dir = [IO.Path]::GetFullPath((Split-Path -Parent $env:NS_APPX_PATH)).TrimEnd('\\'); " +
			"$name = [WildcardPattern]::Escape($env:NS_APP_ID); " +
			"Get-AppxPackage -Name $name | " +
			"Where-Object { -not $_.IsDevelopmentMode -or [IO.Path]::GetFullPath($_.InstallLocation).TrimEnd('\\') -ne $dir } | " +
			"ForEach-Object { 'Removing ' + $_.PackageFullName + ' registered from ' + $_.InstallLocation; Remove-AppxPackage -Package $_.PackageFullName }; " +
			`try { ${register} } catch { ` +
			"$own = @(Get-AppxPackage -Name $name); if ($own.Count -eq 0) { throw }; " +
			"'The manifest changed: registering ' + $env:NS_APP_ID + ' again, keeping its data'; " +
			"$own | ForEach-Object { Remove-AppxPackage -Package $_.PackageFullName -PreserveApplicationData }; " +
			`${register} }`;
		try {
			const result = await this._powershell(script, values, true);
			for (const line of (result.stdout || "").split(/\r?\n/)) {
				if (line.trim()) {
					this.$logger.info(`[Windows] ${line.trim()}`);
				}
			}
		} catch (err) {
			this.$logger.warn(
				`[Windows] Could not register ${appIdentifier} in place, reinstalling it: ${err}`,
			);
			await this.uninstallApplication(appIdentifier);
			await this._powershell(register, values, true);
		}
		this._packageFamilyNames.delete(appIdentifier);
		this._installLocations.delete(appIdentifier);
		await this._resolvePackageFamilyName(appIdentifier);
	}

	public async uninstallApplication(appIdentifier: string): Promise<void> {
		// Clean up EXE registration so isApplicationInstalled returns false.
		delete this._installedExePaths[appIdentifier];
		this._packageFamilyNames.delete(appIdentifier);
		this._installLocations.delete(appIdentifier);

		// -Name takes wildcards: escape the id so only this package is removed.
		await this._powershell(
			"Get-AppxPackage -Name ([WildcardPattern]::Escape($env:NS_APP_ID)) | Remove-AppxPackage",
			{ NS_APP_ID: appIdentifier },
			false,
		);
	}

	// Explicit override matching the interface contract (IStartApplicationData)
	// rather than relying on the base-class forwarding appData typed as the
	// narrower IApplicationData, which would silently drop waitForDebugger.
	public async restartApplication(
		appData: Mobile.IStartApplicationData,
	): Promise<void> {
		await this.stopApplication(appData);
		await this.startApplication(appData);
	}

	/**
	 * Returns the path of the runtime's trace log for the most recently started app.
	 * The runtime writes console.log to ApplicationData.LocalFolder (LocalState), alongside the
	 * crash/panic/lastcalls logs. NOTE: earlier builds assumed a UWP app's GetTempPathW() virtualises
	 * to AC\Temp, but the app is `runFullTrust` (not an app container), so GetTempPathW() resolves to
	 * the *system* temp, which is neither AC\Temp nor a path the CLI could reliably find. The runtime
	 * now targets LocalState explicitly (runtime_set_local_folder → set_log_dir), so pin that here.
	 * Falls back to the system temp path when no PFN is known (unpackaged EXE).
	 */
	public getLogFilePath(): string {
		if (this._packageFamilyNames.size > 0) {
			const pfn = this._packageFamilyNames.values().next().value as string;
			const localAppData = process.env.LOCALAPPDATA;
			if (localAppData && pfn) {
				return path.join(localAppData, "Packages", pfn, "LocalState", "console.log");
			}
		}

		const systemConsoleLog = path.join(os.tmpdir(), "console.log");
		const systemLegacyLog = path.join(os.tmpdir(), "ns_trace.log");
		if (fs.existsSync(systemConsoleLog)) return systemConsoleLog;
		if (fs.existsSync(systemLegacyLog)) return systemLegacyLog;
		return systemConsoleLog;
	}

	/**
	 * Returns the path of the C# crash/exception log written by CrashDiagnostics.
	 * Lives in LocalState (persistent app data).
	 * Returns null when no PFN is known (e.g. unpackaged EXE targets).
	 */
	public getCrashLogPath(): string | null {
		if (this._packageFamilyNames.size > 0) {
			const pfn = this._packageFamilyNames.values().next().value as string;
			const localAppData = process.env.LOCALAPPDATA;
			if (localAppData && pfn) {
				return path.join(localAppData, "Packages", pfn, "LocalState", "nativescript-crash.log");
			}
		}
		return null;
	}

	public async startApplication(
		appData: Mobile.IStartApplicationData,
	): Promise<void> {
		const exeCandidate =
			(appData.appId && this._installedExePaths[appData.appId]) ||
			(appData.projectName && this._installedExePaths[appData.projectName]);
		const isExe = !!(exeCandidate && fs.existsSync(exeCandidate));

		// For UWP, pre-populate the PFN cache before calling getLogFilePath() so
		// that the truncation and the subsequent log stream restart both target the
		// correct container TempState path instead of the system temp fallback.
		if (!isExe) {
			await this._resolvePackageFamilyName(appData.appId);
		}

		// Truncate the trace log so the streamer starts from a clean state each run.
		try {
			fs.writeFileSync(this.getLogFilePath(), "", "utf8");
		} catch { /* ignore: log dir may not exist yet */ }

		if (isExe) {
			if (appData.waitForDebugger) {
				this.$logger.info(
					`[Windows] --debug-brk is not supported for EXE targets.`,
				);
			}
			this.$logger.info(`[Windows] Launching EXE: ${exeCandidate}`);
			const proc = spawn(exeCandidate as string, [], { detached: true, stdio: "ignore" });
			proc.unref();
			this._runningPid = proc.pid ?? null;
			const pid = proc.pid ? String(proc.pid) : null;
			if (pid && this._ownsSession(appData)) {
				await this.$cleanupService?.addKillProcess(pid);
			}
			// Clear stale PID when the process exits so stopApplication falls back to
			// the Stop-Process path on the next restart instead of killing a reused PID.
			proc.on("exit", () => {
				if (this._runningPid === proc.pid) {
					this._runningPid = null;
				}
				if (pid) {
					this.$cleanupService?.removeKillProcess(pid).catch((): void => undefined);
				}
			});
		} else {
			// PFN already cached from the pre-resolve above; no extra round-trip.
			const pfn = this._packageFamilyNames.get(appData.appId) ?? appData.appId;
			// Any debug session starts the inspector; --debug-brk additionally signals break-on-start.
			// Clear the last session's port so the debug service waits.
			if (appData.debugMode || appData.waitForDebugger) {
				this._deleteMarker(pfn, WINDOWS_DEBUGGER_STARTED_MARKER);
			}
			if (appData.debugMode) {
				this._writeMarker(pfn, WINDOWS_INSPECTOR_MARKER);
			}
			if (appData.waitForDebugger) {
				this._writeMarker(pfn, WINDOWS_DEBUGBREAK_MARKER);
			}
			if (this._ownsSession(appData)) {
				await this._startDevSession(appData, pfn);
			} else {
				this._deleteMarker(pfn, WINDOWS_DEV_SESSION_MARKER);
			}
			// UWP apps are launched via shell:AppsFolder\<PFN>!<ApplicationId>.
			// The ApplicationId comes from the <Application Id="..."> attribute in the manifest.
			const appId = "App";
			this.$logger.info(`[Windows] Launching UWP: ${pfn}!${appId}`);
			const proc = spawn("explorer.exe", [`shell:AppsFolder\\${pfn}!${appId}`], {
				detached: true,
				stdio: "ignore",
			});
			proc.unref();
		}

		// Restart the log stream so the tailer picks up the correct path (UWP
		// container TempState vs. system temp) and resets its offset to 0. Without
		// this the tailer keeps the stale offset from device-discovery time and
		// skips every log line written after the file was truncated above.
		if (this._restartLogStream) {
			await this._restartLogStream();
		}
	}

	public async stopApplication(
		appData: Mobile.IApplicationData,
	): Promise<void> {
		if (this._runningPid) {
			const pid = this._runningPid;
			try {
				process.kill(pid);
			} catch {
				/* already gone */
			}
			this._runningPid = null;
			await this.$cleanupService?.removeKillProcess(String(pid));
		} else {
			const pfn = this._packageFamilyNames.get(appData.appId);
			if (pfn) {
				this._deleteMarker(pfn, WINDOWS_DEV_SESSION_MARKER);
			}
			const exePath = await this._getPackagedExePath(appData);
			if (exePath) {
				await this._powershell(
					`$exe = $env:NS_EXE_PATH; ${STOP_PROCESSES_OF_EXE}`,
					{ NS_EXE_PATH: exePath },
					false,
				);
			}
		}
	}

	public async tryStartApplication(
		appData: Mobile.IApplicationData,
	): Promise<void> {
		try {
			await this.startApplication(appData as Mobile.IStartApplicationData);
		} catch {
			/* ignore */
		}
	}

	public async getDebuggableApps(): Promise<
		Mobile.IDeviceApplicationInformation[]
	> {
		return [];
	}

	public async getDebuggableAppViews(
		_appIdentifiers: string[],
	): Promise<IDictionary<Mobile.IDebugWebViewInfo[]>> {
		return {} as IDictionary<Mobile.IDebugWebViewInfo[]>;
	}

	private async _resolvePackageFamilyName(appId: string): Promise<string> {
		if (!this._packageFamilyNames.get(appId)) {
			await this._queryPackage(appId);
		}
		return this._packageFamilyNames.get(appId) ?? appId;
	}

	// Looks up the app's package and caches its family name and install location.
	private async _queryPackage(
		appId: string,
	): Promise<{ installLocation: string; isDevelopmentMode: boolean } | null> {
		try {
			const result = await this._powershell(
				"$id = $env:NS_APP_ID; $like = '*' + [WildcardPattern]::Escape($id) + '*'; " +
					"$p = Get-AppxPackage | Where-Object { $_.Name -eq $id -or $_.PackageFullName -like $like } | Select-Object -First 1; " +
					"if ($p) { $p.PackageFamilyName; $p.InstallLocation; $p.IsDevelopmentMode }",
				{ NS_APP_ID: appId },
				false,
			);
			const [pfn, installLocation, isDevelopmentMode] = (result.stdout || "")
				.split(/\r?\n/)
				.map((line: string) => line.trim());
			if (!pfn) {
				return null;
			}
			this._packageFamilyNames.set(appId, pfn);
			if (installLocation) {
				this._installLocations.set(appId, installLocation);
			}
			return {
				installLocation: installLocation || "",
				isDevelopmentMode: /^true$/i.test(isDevelopmentMode || ""),
			};
		} catch {
			/* fall back to appId as the protocol target */
			return null;
		}
	}

	/**
	 * Whether the app is registered for development from `directory` (the loose debug layout in
	 * bin\). False when it was installed from a package, e.g. by a release run, or registered from
	 * another folder, so that a debug run registers its own build again.
	 */
	public async isRegisteredFrom(
		appIdentifier: string,
		directory: string,
	): Promise<boolean> {
		if (Object.prototype.hasOwnProperty.call(this._installedExePaths, appIdentifier)) {
			return true;
		}
		const registered = await this._queryPackage(appIdentifier);
		return (
			!!registered?.installLocation &&
			registered.isDevelopmentMode &&
			samePath(registered.installLocation, directory)
		);
	}

	// The registered app's exe: the manifest's executable is $targetnametoken$.exe, the assembly name.
	private async _getPackagedExePath(
		appData: Mobile.IApplicationData,
	): Promise<string | null> {
		if (!this._installLocations.get(appData.appId)) {
			await this._queryPackage(appData.appId);
		}
		const installLocation = this._installLocations.get(appData.appId);
		return installLocation
			? path.join(
					installLocation,
					`${getWindowsExecutableName(appData.projectName)}.exe`,
				)
			: null;
	}

	/**
	 * Returns a path in the app's LocalState folder, or null without %LOCALAPPDATA%.
	 */
	public async getLocalStateFilePath(
		appId: string,
		fileName: string,
	): Promise<string | null> {
		const pfn = await this._resolvePackageFamilyName(appId);
		return this._localStatePath(pfn, fileName);
	}

	/**
	 * Asks the running app to apply the files just synced into bin\app: the debug host watches
	 * LocalState for the marker and calls global.__onLiveSync(), which runs webpack's hot update.
	 * Returns false when the app's host does not watch for it (EXE targets, older runtimes).
	 */
	public async signalLiveSync(appId: string): Promise<boolean> {
		const pfn = await this._resolvePackageFamilyName(appId);
		const readyPath = this._localStatePath(pfn, WINDOWS_LIVESYNC_READY_MARKER);
		const markerPath = this._localStatePath(pfn, WINDOWS_LIVESYNC_MARKER);
		if (!readyPath || !markerPath || !fs.existsSync(readyPath)) {
			return false;
		}
		try {
			// New content on every sync, so a marker the host has not consumed yet still changes.
			fs.writeFileSync(markerPath, String(Date.now()), "utf8");
			return true;
		} catch (e) {
			this.$logger.trace(`[Windows] Could not write ${WINDOWS_LIVESYNC_MARKER} marker: ${e}`);
			return false;
		}
	}

	// `ns run`/`ns debug` keep running and own the app they launch; --justlaunch leaves it running.
	private _ownsSession(appData: Mobile.IApplicationData): boolean {
		return !this.$options?.justlaunch && !appData.justLaunch;
	}

	/**
	 * Ties the app to this CLI process: the app is stopped when the CLI exits (Ctrl+C, SIGTERM,
	 * SIGBREAK, a normal exit or an error) by the CLI's cleanup process, which notices the CLI's
	 * exit on its own and runs its actions once, even when the CLI is killed. For a CLI killed
	 * together with its cleanup process, a debug app also watches this process itself
	 * (WINDOWS_DEV_SESSION_MARKER).
	 */
	private async _startDevSession(
		appData: Mobile.IApplicationData,
		pfn: string,
	): Promise<void> {
		const markerPath = this._localStatePath(pfn, WINDOWS_DEV_SESSION_MARKER);
		if (markerPath) {
			try {
				const session = { pid: process.pid, startTime: await this._getCliStartTime() };
				fs.mkdirSync(path.dirname(markerPath), { recursive: true });
				fs.writeFileSync(markerPath, JSON.stringify(session), "utf8");
				this.$logger.trace(`[Windows] Wrote ${WINDOWS_DEV_SESSION_MARKER} marker: ${JSON.stringify(session)}`);
			} catch (e) {
				this.$logger.trace(`[Windows] Could not write ${WINDOWS_DEV_SESSION_MARKER} marker: ${e}`);
			}
		}

		const exePath = await this._getPackagedExePath(appData);
		if (!this.$cleanupService || !exePath) {
			return;
		}
		// Self-contained, since the cleanup process runs it after the CLI is gone. The path goes in
		// as base64, which has no characters PowerShell or the command line would interpret.
		const exeBase64 = Buffer.from(exePath, "utf8").toString("base64");
		const script =
			`$exe = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${exeBase64}')); ` +
			STOP_PROCESSES_OF_EXE;
		const stop: ISpawnCommandInfo = {
			command: "powershell.exe",
			args: [
				"-NoProfile",
				"-NonInteractive",
				"-ExecutionPolicy",
				"Bypass",
				"-EncodedCommand",
				Buffer.from(script, "utf16le").toString("base64"),
			],
			timeout: 20000,
		};
		const scheduled = this._stopOnExit.get(appData.appId);
		if (scheduled && scheduled.args.join(" ") === stop.args.join(" ")) {
			return;
		}
		try {
			// The app was registered from another folder since (e.g. release, then debug).
			if (scheduled) {
				await this.$cleanupService.removeCleanupCommand(scheduled);
			}
			await this.$cleanupService.addCleanupCommand(stop);
			if (markerPath) {
				await this.$cleanupService.addCleanupDeleteAction(markerPath);
			}
			this._stopOnExit.set(appData.appId, stop);
		} catch (e) {
			this.$logger.trace(`[Windows] Could not schedule stopping the app on exit: ${e}`);
		}
	}

	// The exact start time the app compares against; estimated if PowerShell can't tell.
	private _getCliStartTime(): Promise<number> {
		if (!cliStartTime) {
			cliStartTime = (async () => {
				const estimate = Math.round(Date.now() - process.uptime() * 1000);
				try {
					const result = await this._powershell(
						"[DateTimeOffset]::new((Get-Process -Id $env:NS_CLI_PID).StartTime).ToUnixTimeMilliseconds()",
						{ NS_CLI_PID: String(process.pid) },
						false,
					);
					const exact = parseInt((result.stdout || "").trim(), 10);
					return Number.isFinite(exact) && exact > 0 ? exact : estimate;
				} catch {
					return estimate;
				}
			})();
		}
		return cliStartTime;
	}

	private _localStatePath(pfn: string, fileName: string): string | null {
		const localAppData = process.env.LOCALAPPDATA;
		// An unresolved PFN falls back to the config's app id; never let it leave Packages\.
		if (!localAppData || !/^[\w.-]+$/.test(pfn) || pfn.includes("..")) return null;
		return path.join(localAppData, "Packages", pfn, "LocalState", fileName);
	}

	private _deleteMarker(pfn: string, name: string): void {
		const markerPath = this._localStatePath(pfn, name);
		if (!markerPath) return;
		try {
			fs.rmSync(markerPath, { force: true });
		} catch (e) {
			this.$logger.trace(`[Windows] Could not delete ${name} marker: ${e}`);
		}
	}

	// Writes a sentinel file into the packaged app's LocalState that the C# host consumes on launch
	// (RuntimeHost.ConsumeMarker). Used to signal the inspector ("ns-inspector") and break-on-start
	// ("ns-debugbreak") out-of-band, since a UWP app launched via shell:AppsFolder inherits no env.
	private _writeMarker(pfn: string, name: string): void {
		const markerPath = this._localStatePath(pfn, name);
		if (!markerPath) return;
		try {
			fs.mkdirSync(path.dirname(markerPath), { recursive: true });
			fs.writeFileSync(markerPath, "", "utf8");
			this.$logger.info(`[Windows] Wrote ${name} marker: ${markerPath}`);
		} catch (e) {
			this.$logger.warn(`[Windows] Could not write ${name} marker: ${e}`);
		}
	}

	// Values go in as $env:NS_* variables, never script text, so they can't change the command.
	private _powershell(
		script: string,
		values: Record<string, string>,
		throwError: boolean,
	): Promise<ISpawnResult> {
		return this.$childProcess.spawnFromEvent(
			"powershell.exe",
			["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
			"close",
			{ env: { ...process.env, ...values } },
			{ throwError },
		);
	}
}
