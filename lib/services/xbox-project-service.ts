import * as path from "path";
import * as fs from "fs";
import * as constants from "../constants";
import * as projectServiceBaseLib from "./platform-project-service-base";
import { IPlatformData, IValidBuildOutputData } from "../definitions/platform";
import {
	IProjectData,
	IProjectDataService,
	IValidatePlatformOutput,
} from "../definitions/project";
import { IOptions, IDependencyData } from "../declarations";
import { IPluginData } from "../definitions/plugins";
import { IFileSystem, IRelease, ISpawnResult } from "../common/declarations";
import { injector } from "../common/yok";
import { IProjectChangesInfo } from "../definitions/project-changes";
import { readWinmdRuntimeClasses } from "./xbox/winmd";
import { writeBundle, patchHostKey } from "./xbox/nsbundle";
import { markDebugHost } from "./xbox/debug-host";
import { writeMsix, writeMsixUpload } from "./xbox/msix";
import * as crypto from "crypto";

/** Xbox consoles are x64; plugins ship their natives in platforms/xbox/x64. */
const ARCH = "x64";
/** Names of the plugin native files last copied into the stage, so a removed plugin's are deleted. */
const STAGED_NATIVES_FILE = ".ns-natives.json";

/** Scripts a source-protected build serves from app.nsbundle and leaves off disk. */
const SEALED_SCRIPTS = /\.(m?js|cjs)$/i;
/** Sealed too (`require`d JSON), but kept on disk: apps also read JSON files as data. */
const SEALED_DATA = /\.json$/i;

/** `xbox` options of nativescript.config. */
interface XboxConfig {
	id?: string;
	displayName?: string;
	/** Partner Center: Product identity > Package/Identity/Publisher (CN=...). */
	publisher?: string;
	/** Partner Center: Product identity > Package/Properties/PublisherDisplayName. */
	publisherDisplayName?: string;
	/** Seal release builds' JavaScript into an encrypted app.nsbundle. */
	sourceProtect?: boolean;
}

/** Package identity names: letters, digits, dots and dashes, 3 to 50 of them. */
const IDENTITY_NAME = /^[A-Za-z0-9.-]{3,50}$/;

/**
 * Xbox apps run on a prebuilt UWP host (`@nativescript/xbox`), so a build is a staged loose
 * folder: the host, the bundled `app/` and an AppxManifest.xml with the app's identity. The
 * application manager uploads it to the console and registers it in place (no packaging or
 * signing), which also lets LiveSync send just the files that changed.
 *
 * Runtime package layout (`<package>/framework`):
 *   host/                      NativeScriptXbox.exe, its DLLs and WinRT components
 *   Assets/                    tile, logo and splash images (App_Resources/Xbox/Assets overrides them)
 *   AppxManifest.template.xml  __APP_ID__, __APP_NAME__, __APP_VERSION__, __EXTENSIONS__
 *
 * Plugins (core included) ship prebuilt natives in `platforms/xbox/x64/`: WinRT components
 * (.dll + .winmd), Node-API addons (.node) and the DLLs they load. They're copied next to the host,
 * and each component's runtime classes, read from its .winmd, are registered in the manifest.
 *
 * App_Resources/Xbox:
 *   Assets/              overrides the runtime's tile, logo and splash images
 *   AppxManifest.xml     optional; replaces the runtime's template (same placeholders)
 *
 * Release builds (`--release`) stage into release/<name> instead, with the plain runtime DLL, no
 * source maps and, with source protection, the JavaScript sealed into app.nsbundle. They also
 * write the Store package, AppPackages/<name>.msixupload (and the .msix it holds).
 */
export class XboxProjectService
	extends projectServiceBaseLib.PlatformProjectServiceBase
{
	private static PLATFORM_NAME = "xbox";
	private _platformData: IPlatformData | null = null;

	constructor(
		$fs: IFileSystem,
		$projectDataService: IProjectDataService,
		private $options: IOptions,
		private $logger: ILogger,
	) {
		super($fs, $projectDataService);
	}

	public getPlatformData(projectData: IProjectData): IPlatformData {
		if (!projectData && !this._platformData) {
			throw new Error(
				"First call of getPlatformData without providing projectData.",
			);
		}
		if (projectData && projectData.platformsDir) {
			const projectRoot = this.$options.hostProjectPath
				? this.$options.hostProjectPath
				: path.join(projectData.platformsDir, XboxProjectService.PLATFORM_NAME);
			const runtimePackage = this.$projectDataService.getRuntimePackage(
				projectData.projectDir,
				constants.PlatformTypes.xbox,
			);
			const appProject = path.join(projectRoot, projectData.projectName);
			this._platformData = {
				frameworkPackageName: runtimePackage.name,
				normalizedPlatformName: "Xbox",
				platformNameLowerCase: "xbox",
				appDestinationDirectoryPath: appProject,
				platformProjectService: <any>this,
				projectRoot,
				// the staged loose folder is the "package" the application manager installs
				// (a release build's Store package goes next to it, in AppPackages/)
				getBuildOutputPath: (options?: any): string =>
					path.join(
						appProject,
						options?.release ? "release" : "bin",
						projectData.projectName,
					),
				getValidBuildOutputData: (): IValidBuildOutputData => ({
					packageNames: ["AppxManifest.xml"],
				}),
				configurationFileName: "",
				frameworkDirectoriesExtensions: [],
				frameworkDirectoriesNames: ["host", "Assets"],
				// nothing is compiled: any OS can stage and deploy
				targetedOS: ["*"],
				relativeToFrameworkConfigurationFilePath: "",
				fastLivesyncFileExtensions: [
					".jpg",
					".jpeg",
					".png",
					".gif",
					".bmp",
					".svg",
				],
			};
		}
		return this._platformData as IPlatformData;
	}

	public async validateOptions(): Promise<boolean> {
		return true;
	}

	/** No local toolchain is needed; App_Resources/Xbox is created here, before prepare watches it. */
	public async validate(
		projectData: IProjectData,
		_options: IOptions,
	): Promise<IValidatePlatformOutput> {
		try {
			this.prepareAppResources(projectData);
		} catch (e) {
			this.$logger.trace(
				`Couldn't add App_Resources/Xbox: ${(e as Error).message}`,
			);
		}
		return {
			checkEnvironmentRequirementsOutput: {
				canExecute: true,
				selectedOption: null,
			},
		} as IValidatePlatformOutput;
	}

	public getAppResourcesDestinationDirectoryPath(
		projectData: IProjectData,
	): string {
		return path.join(this.appProject(projectData), "App_Resources");
	}

	public async createProject(
		frameworkDir: string,
		_frameworkVersion: string,
		projectData: IProjectData,
	): Promise<void> {
		const projectRoot = this.getPlatformData(projectData).projectRoot;
		this.$fs.ensureDirectoryExists(projectRoot);
		for (const entry of fs.readdirSync(frameworkDir)) {
			fs.cpSync(path.join(frameworkDir, entry), path.join(projectRoot, entry), {
				recursive: true,
			});
		}
		this.$fs.ensureDirectoryExists(
			path.join(this.appProject(projectData), constants.APP_FOLDER_NAME),
		);
	}

	public async interpolateData(_projectData: IProjectData): Promise<void> {}

	public interpolateConfigurationFile(_projectData: IProjectData): void {}

	public afterCreateProject(
		_projectRoot: string,
		_projectData: IProjectData,
	): void {}

	/** Stages host + app/ + AppxManifest.xml into bin/<name> (release/<name> for --release). */
	public async buildProject(
		projectRoot: string,
		projectData: IProjectData,
		buildConfig: any,
	): Promise<void> {
		const host = path.join(projectRoot, "host");
		if (!this.$fs.exists(path.join(host, "NativeScriptXbox.exe"))) {
			throw new Error(
				`The Xbox host was not found in ${host}. Reinstall the platform with \`ns platform clean xbox\`.`,
			);
		}
		const release = !!buildConfig?.release;
		const appId = this.appId(projectData);
		const stage = this.getPlatformData(projectData).getBuildOutputPath({
			release,
		});
		if (release) {
			// built from scratch: nothing from an earlier build (or a debug runtime) can slip in
			this.$fs.deleteDirectory(stage);
		}
		this.$fs.ensureDirectoryExists(stage);

		// the host and assets change only with the runtime: copy what differs so redeploys stay small
		this.syncDir(host, stage);
		// a debug stage's host loads the app from the Vite dev server (see debug-host.ts)
		if (!release) {
			markDebugHost(path.join(stage, "NativeScriptXbox.exe"), true);
		}
		this.syncDir(path.join(projectRoot, "Assets"), path.join(stage, "Assets"));
		const assets = this.xboxResources(projectData, "Assets");
		if (assets) {
			this.syncDir(assets, path.join(stage, "Assets"));
		}

		const components = this.stagePluginNatives(projectData, stage);

		const appSource = path.join(
			this.appProject(projectData),
			constants.APP_FOLDER_NAME,
		);
		const appStage = path.join(stage, constants.APP_FOLDER_NAME);
		this.$fs.deleteDirectory(appStage);
		fs.cpSync(appSource, appStage, { recursive: true });
		this.$fs.deleteDirectory(path.join(appStage, "App_Resources"));

		const manifest = this.manifest(
			projectData,
			projectRoot,
			appId,
			components,
			release,
		);
		const manifestPath = path.join(stage, "AppxManifest.xml");
		if (
			!fs.existsSync(manifestPath) ||
			fs.readFileSync(manifestPath, "utf8") !== manifest
		) {
			fs.writeFileSync(manifestPath, manifest);
		}

		if (release) {
			this.prepareRelease(projectData, stage);
			this.writeStorePackage(projectData, stage, appId);
		}
		this.$logger.info(
			`Staged ${appId} for Xbox${release ? " (release)" : ""}.`,
		);
	}

	private xboxConfig(projectData: IProjectData): XboxConfig {
		return ((projectData as any).nsConfig ?? {}).xbox ?? {};
	}

	/**
	 * A release stage ships no source maps and, with source protection, serves its JavaScript from
	 * an encrypted app.nsbundle. The key is per build (or --source-protect-key-hex /
	 * NS_XBOX_BUNDLE_KEY) and goes into the stage's copy of the host exe, which hands it to the runtime.
	 */
	private prepareRelease(projectData: IProjectData, stage: string): void {
		const app = path.join(stage, constants.APP_FOLDER_NAME);
		const files = this.listFiles(app).map((f) => f.split(path.sep).join("/"));
		for (const f of files.filter((f) => f.toLowerCase().endsWith(".map"))) {
			this.$fs.deleteFile(path.join(app, f));
		}
		const protect =
			(this.$options as any).sourceProtect ??
			this.xboxConfig(projectData).sourceProtect ??
			false;
		if (!protect) {
			return;
		}
		const keyHex: string | undefined =
			(this.$options as any).sourceProtectKeyHex ||
			process.env.NS_XBOX_BUNDLE_KEY;
		if (keyHex && !/^[0-9a-fA-F]{64}$/.test(keyHex)) {
			throw new Error(
				"Source protection failed: the key must be 64 hex characters (32 bytes).",
			);
		}
		const key = keyHex ? Buffer.from(keyHex, "hex") : crypto.randomBytes(32);
		const sealed = files.filter(
			(f) =>
				!f.toLowerCase().endsWith(".map") &&
				(SEALED_SCRIPTS.test(f) || SEALED_DATA.test(f)),
		);
		if (!sealed.some((f) => SEALED_SCRIPTS.test(f))) {
			throw new Error(
				"Source protection failed: the app has no JavaScript to seal.",
			);
		}
		try {
			writeBundle(app, sealed, path.join(stage, "app.nsbundle"), key);
			patchHostKey(path.join(stage, "NativeScriptXbox.exe"), key);
		} catch (e) {
			throw new Error(`Source protection failed: ${(e as Error).message}`);
		}
		for (const f of sealed.filter((f) => SEALED_SCRIPTS.test(f))) {
			this.$fs.deleteFile(path.join(app, f));
		}
		this.$logger.info(
			`Sealed ${sealed.length} files into app.nsbundle (source protected).`,
		);
	}

	/** AppPackages/<name>.msix and the <name>.msixupload to submit in Partner Center. */
	private writeStorePackage(
		projectData: IProjectData,
		stage: string,
		appId: string,
	): void {
		const config = this.xboxConfig(projectData);
		if (!config.publisher) {
			this.$logger.warn(
				`xbox.publisher isn't set in nativescript.config, so the package's publisher is a placeholder. ` +
					`Set xbox.id, xbox.publisher and xbox.publisherDisplayName to the values under Product identity in Partner Center before submitting.`,
			);
		}
		const out = path.join(path.dirname(path.dirname(stage)), "AppPackages");
		this.$fs.ensureDirectoryExists(out);
		const base = `${projectData.projectName}_${this.version(projectData)}_x64`;
		const msix = path.join(out, `${base}.msix`);
		const upload = path.join(out, `${base}.msixupload`);
		writeMsix(stage, msix);
		writeMsixUpload(msix, upload);
		this.$logger.info(`Store package for ${appId}: ${upload}`);
	}

	public async prepareProject<T>(
		_projectData: IProjectData,
		_prepareData: T,
	): Promise<void> {}

	/**
	 * The host and its assets come from the runtime, not the app: when they differ from the staged
	 * copy (a runtime update, a rebuilt native addon), that's a native change, so the app is staged
	 * and installed again rather than only its JavaScript being synced.
	 */
	public async checkForChanges(
		changesInfo: IProjectChangesInfo,
		_prepareData: any,
		projectData: IProjectData,
	): Promise<void> {
		const platformData = this.getPlatformData(projectData);
		const release = !!(_prepareData as any)?.release;
		const stage = platformData.getBuildOutputPath({ release });
		const root = platformData.projectRoot;
		if (
			this.differs(path.join(root, "host"), stage) ||
			this.differs(path.join(root, "Assets"), path.join(stage, "Assets")) ||
			this.pluginNativeDirs(projectData).some((dir) => this.differs(dir, stage))
		) {
			this.$logger.trace(
				"The Xbox host or a plugin's natives changed: the app will be staged and installed again.",
			);
			changesInfo.nativeChanged = true;
		}
	}

	/**
	 * App_Resources/Xbox is read at build time (Assets/ overrides the runtime's tile, logo and
	 * splash images). A project without one gets a copy of the runtime's images to edit.
	 */
	public prepareAppResources(projectData: IProjectData): void {
		const resources = projectData.appResourcesDirectoryPath;
		if (!resources || this.xboxResources(projectData, "")) {
			return;
		}
		const runtime = this.$projectDataService.getRuntimePackage(
			projectData.projectDir,
			constants.PlatformTypes.xbox,
		);
		const fromPackage = path.join(
			projectData.projectDir,
			"node_modules",
			runtime.name,
			"framework",
			"Assets",
		);
		const fromPlatform = path.join(
			this.getPlatformData(projectData).projectRoot,
			"Assets",
		);
		const assets = this.$fs.exists(fromPlatform) ? fromPlatform : fromPackage;
		const target = path.join(resources, "Xbox");
		this.$fs.ensureDirectoryExists(target);
		if (this.$fs.exists(assets)) {
			fs.cpSync(assets, path.join(target, "Assets"), { recursive: true });
		}
		this.$logger.info(`Added the default Xbox resources to ${target}`);
	}

	public isPlatformPrepared(
		projectRoot: string,
		projectData: IProjectData,
	): boolean {
		return this.$fs.exists(path.join(projectRoot, projectData.projectName));
	}

	/** Copies the plugin's platforms/xbox/x64 into plugins/<name>, which the build stages. */
	public async preparePluginNativeCode(
		pluginData: IPluginData,
		projectData: IProjectData,
	): Promise<void> {
		const source = path.join(
			pluginData.pluginPlatformsFolderPath(XboxProjectService.PLATFORM_NAME),
			ARCH,
		);
		const target = this.pluginNativeDir(projectData, pluginData.name);
		this.$fs.deleteDirectory(target);
		if (!this.$fs.exists(source)) {
			return;
		}
		this.$fs.ensureDirectoryExists(path.dirname(target));
		fs.cpSync(source, target, { recursive: true });
	}

	public async removePluginNativeCode(
		pluginData: IPluginData,
		projectData: IProjectData,
	): Promise<void> {
		this.$fs.deleteDirectory(
			this.pluginNativeDir(projectData, pluginData.name),
		);
	}

	public async beforePrepareAllPlugins(
		_projectData: IProjectData,
		dependencies?: IDependencyData[],
	): Promise<IDependencyData[]> {
		return dependencies ?? [];
	}

	public async handleNativeDependenciesChange(
		_d: IProjectData,
		_o: IRelease,
	): Promise<void> {}

	public async cleanDeviceTempFolder(
		_id: string,
		_d: IProjectData,
	): Promise<void> {}

	public async processConfigurationFilesFromAppResources(
		_d: IProjectData,
		_o: { release: boolean },
	): Promise<void> {}

	public ensureConfigurationFileInAppResources(_d: IProjectData): void {}

	public async stopServices(_projectRoot: string): Promise<ISpawnResult> {
		return { stderr: "", stdout: "", exitCode: 0 };
	}

	public async cleanProject(_projectRoot: string): Promise<void> {}

	/** The package identity: `xbox.id` in nativescript.config, else the app id. */
	private appId(projectData: IProjectData): string {
		const id = projectData.projectIdentifiers?.xbox || projectData.projectId;
		if (!IDENTITY_NAME.test(id ?? "")) {
			throw new Error(
				`"${id}" can't be an Xbox package name: use 3 to 50 letters, digits, dots or dashes (set xbox.id in nativescript.config).`,
			);
		}
		return id;
	}

	private displayName(projectData: IProjectData): string {
		const config: any = (projectData as any).nsConfig ?? {};
		return (
			config.xbox?.displayName || config.appName || projectData.projectName
		);
	}

	/** Partner Center's publisher (CN=...) for the package identity; a placeholder until it's set. */
	private publisher(projectData: IProjectData): string {
		return this.xboxConfig(projectData).publisher || "CN=NativeScript";
	}

	private publisherDisplayName(projectData: IProjectData): string {
		return this.xboxConfig(projectData).publisherDisplayName || "NativeScript";
	}

	/** package.json's version as a.b.c.0 (a package version has four numbers). */
	private version(projectData: IProjectData): string {
		let version = "1.0.0";
		try {
			version =
				JSON.parse(
					fs.readFileSync(
						path.join(projectData.projectDir, "package.json"),
						"utf8",
					),
				).version || version;
		} catch {}
		const parts = version
			.split(/[.+-]/)
			.map((n) => parseInt(n, 10))
			.filter((n) => !isNaN(n));
		while (parts.length < 3) parts.push(0);
		return `${parts.slice(0, 3).join(".")}.0`;
	}

	private xboxResources(projectData: IProjectData, sub: string): string | null {
		const resources = projectData.appResourcesDirectoryPath;
		const dir = ["Xbox", "xbox"]
			.map((d) => resources && path.join(resources, d, sub))
			.find((d) => d && this.$fs.exists(d));
		return dir ?? null;
	}

	/** Whether any file in `from` is missing from `to`, or differs from it (what `syncDir` would copy). */
	private differs(from: string, to: string): boolean {
		if (!this.$fs.exists(from)) return false;
		for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
			const src = path.join(from, entry.name);
			const dest = path.join(to, entry.name);
			if (entry.isDirectory()) {
				if (this.differs(src, dest)) return true;
				continue;
			}
			const a = fs.statSync(src);
			const b = fs.existsSync(dest) ? fs.statSync(dest) : null;
			if (!b || a.size !== b.size || a.mtimeMs > b.mtimeMs) return true;
		}
		return false;
	}

	/** Copies files that are missing or differ (size or mtime) from `from` into `to`. */
	private syncDir(from: string, to: string): void {
		if (!this.$fs.exists(from)) return;
		this.$fs.ensureDirectoryExists(to);
		for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
			const src = path.join(from, entry.name);
			const dest = path.join(to, entry.name);
			if (entry.isDirectory()) {
				this.syncDir(src, dest);
				continue;
			}
			const a = fs.statSync(src);
			const b = fs.existsSync(dest) ? fs.statSync(dest) : null;
			if (!b || a.size !== b.size || a.mtimeMs > b.mtimeMs) {
				fs.copyFileSync(src, dest);
			}
		}
	}

	private pluginNativeDir(
		projectData: IProjectData,
		pluginName: string,
	): string {
		return path.join(this.appProject(projectData), "plugins", pluginName);
	}

	/** plugins/<name> folders, scoped names (plugins/@scope/name) included. */
	private pluginNativeDirs(projectData: IProjectData): string[] {
		const root = path.join(this.appProject(projectData), "plugins");
		if (!this.$fs.exists(root)) return [];
		const dirs: string[] = [];
		for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const dir = path.join(root, entry.name);
			if (entry.name.startsWith("@")) {
				for (const scoped of fs.readdirSync(dir, { withFileTypes: true })) {
					if (scoped.isDirectory()) dirs.push(path.join(dir, scoped.name));
				}
			} else {
				dirs.push(dir);
			}
		}
		return dirs.sort();
	}

	/**
	 * Copies every plugin's natives next to the host (the exe's folder is where WinRT components and
	 * `system_lib://` addons load from), deletes the ones a removed plugin left behind, and returns
	 * the WinRT components (a .winmd with its .dll) to register in the manifest.
	 */
	private stagePluginNatives(
		projectData: IProjectData,
		stage: string,
	): { dll: string; classes: string[] }[] {
		// kept next to the stage (bin/), not in it: everything in the stage is uploaded
		const listPath = path.join(path.dirname(stage), STAGED_NATIVES_FILE);
		let previous: string[] = [];
		try {
			previous = JSON.parse(fs.readFileSync(listPath, "utf8"));
		} catch {}

		const staged = new Map<string, string>(); // relative path -> source dir
		const components: { dll: string; classes: string[] }[] = [];
		for (const dir of this.pluginNativeDirs(projectData)) {
			for (const file of this.listFiles(dir)) {
				const other = staged.get(file);
				if (other) {
					this.$logger.warn(
						`${file} is shipped by both ${other} and ${dir}; using the first.`,
					);
					continue;
				}
				staged.set(file, dir);
				if (file.toLowerCase().endsWith(".winmd") && !file.includes(path.sep)) {
					const dll = file.replace(/\.winmd$/i, ".dll");
					if (!this.$fs.exists(path.join(dir, dll))) {
						this.$logger.warn(
							`${path.join(dir, file)} has no ${dll} next to it; its classes aren't registered.`,
						);
						continue;
					}
					try {
						components.push({
							dll,
							classes: readWinmdRuntimeClasses(path.join(dir, file)),
						});
					} catch (e) {
						throw new Error(
							`Couldn't read ${path.join(dir, file)}: ${(e as Error).message}`,
						);
					}
				}
			}
			this.syncDir(dir, stage);
		}
		for (const file of previous) {
			if (!staged.has(file)) {
				this.$fs.deleteFile(path.join(stage, file));
			}
		}
		fs.writeFileSync(
			listPath,
			JSON.stringify([...staged.keys()].sort(), null, 2),
		);
		return components.sort((a, b) => a.dll.localeCompare(b.dll));
	}

	/** Files under `dir`, relative to it. */
	private listFiles(dir: string, prefix = ""): string[] {
		const files: string[] = [];
		for (const entry of fs.readdirSync(path.join(dir, prefix), {
			withFileTypes: true,
		})) {
			const rel = path.join(prefix, entry.name);
			if (entry.isDirectory()) files.push(...this.listFiles(dir, rel));
			else files.push(rel);
		}
		return files;
	}

	/**
	 * AppxManifest.xml from App_Resources/Xbox/AppxManifest.xml, else the runtime's template, with
	 * the placeholders filled in. `__EXTENSIONS__` becomes the plugin components' registrations; a
	 * manifest without it gets them before `</Package>`.
	 */
	private manifest(
		projectData: IProjectData,
		projectRoot: string,
		appId: string,
		components: { dll: string; classes: string[] }[],
		release = false,
	): string {
		const custom = this.xboxResources(projectData, "AppxManifest.xml");
		const template = fs.readFileSync(
			custom ?? path.join(projectRoot, "AppxManifest.template.xml"),
			"utf8",
		);
		const servers = components
			.filter((c) => c.classes.length)
			.map(
				(c) =>
					`    <Extension Category="windows.activatableClass.inProcessServer">\n` +
					`      <InProcessServer>\n` +
					`        <Path>${this.xmlEscape(c.dll)}</Path>\n` +
					c.classes
						.map(
							(id) =>
								`        <ActivatableClass ActivatableClassId="${this.xmlEscape(id)}" ThreadingModel="both" />\n`,
						)
						.join("") +
					`      </InProcessServer>\n` +
					`    </Extension>\n`,
			)
			.join("");
		const extensions = servers ? `<Extensions>\n${servers}  </Extensions>` : "";
		let manifest = template
			.replace(/__APP_ID__/g, appId)
			.replace(/__APP_NAME__/g, this.xmlEscape(this.displayName(projectData)))
			.replace(/__APP_VERSION__/g, this.version(projectData))
			.replace(
				/__APP_PUBLISHER__/g,
				this.xmlEscape(this.publisher(projectData)),
			)
			.replace(
				/__APP_PUBLISHER_DISPLAY_NAME__/g,
				this.xmlEscape(this.publisherDisplayName(projectData)),
			);
		// only a placeholder on its own line, so one mentioned in a comment isn't replaced
		const placeholder = /^([ \t]*)__EXTENSIONS__[ \t]*$/m;
		if (placeholder.test(manifest)) {
			manifest = manifest.replace(
				placeholder,
				(_m, indent: string) => indent + extensions,
			);
		} else if (extensions) {
			if (
				/<Extensions>/.test(
					manifest.replace(/<Application[\s\S]*?<\/Application>/g, ""),
				)
			) {
				this.$logger.warn(
					`${custom} has its own package-level <Extensions>: add __EXTENSIONS__ inside or next to it so plugin components get registered.`,
				);
			} else {
				manifest = manifest.replace(
					"</Package>",
					`  ${extensions}\n</Package>`,
				);
			}
		}
		return release ? manifest : this.withPrivateNetwork(manifest);
	}

	/**
	 * A debug build loads its code from the Vite dev server on the dev machine, a private network
	 * address a UWP app can reach only with privateNetworkClientServer.
	 */
	private withPrivateNetwork(manifest: string): string {
		if (/<Capability\s+Name="privateNetworkClientServer"/.test(manifest)) {
			return manifest;
		}
		const capability = '<Capability Name="privateNetworkClientServer" />';
		if (/<Capabilities\s*\/>/.test(manifest)) {
			return manifest.replace(
				/<Capabilities\s*\/>/,
				`<Capabilities>\n    ${capability}\n  </Capabilities>`,
			);
		}
		if (/<Capabilities>/.test(manifest)) {
			return manifest.replace(
				"<Capabilities>",
				`<Capabilities>\n    ${capability}`,
			);
		}
		// the schema puts Capabilities right after Applications
		return manifest.replace(
			"</Applications>",
			`</Applications>\n  <Capabilities>\n    ${capability}\n  </Capabilities>`,
		);
	}

	private xmlEscape(value: string): string {
		return value
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	private appProject(projectData: IProjectData): string {
		return path.join(
			this.getPlatformData(projectData).projectRoot,
			projectData.projectName,
		);
	}
}

injector.register("xboxProjectService", XboxProjectService);
