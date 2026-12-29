import * as os from "os";
import * as path from "path";
import * as fs from "fs";
import * as crypto from "crypto";
import * as JSON5 from "json5";
import * as tar from "tar";
import * as constants from "../constants";
import { PlatformProjectServiceBase } from "./platform-project-service-base";
import { IPlatformData, IValidBuildOutputData } from "../definitions/platform";
import {
	IProjectData,
	IProjectDataService,
	IValidatePlatformOutput,
} from "../definitions/project";
import { IOptions, IDependencyData } from "../declarations";
import { IPluginData, IPluginsService } from "../definitions/plugins";
import {
	IChildProcess,
	IFileSystem,
	IRelease,
	ISpawnResult,
} from "../common/declarations";
import { injector } from "../common/yok";
import { IProjectChangesInfo } from "../definitions/project-changes";
import {
	DEVECO_MISSING_MESSAGE,
	DevEco,
	findDevEco,
	requireDevEco,
} from "../common/mobile/harmonyos/deveco";
import {
	LinuxNativeCodeBuilder,
	LinuxNativeUnit,
	NATIVE_ENTRIES,
	NativeToolchain,
	hasNativeCode,
	nativeUnitName,
	writeTypingsIndex,
} from "./linux-native-code";

const ARCHITECTURES: Record<string, { abi: string; triple: string }> = {
	arm64: { abi: "arm64-v8a", triple: "aarch64-linux-ohos" },
	x64: { abi: "x86_64", triple: "x86_64-linux-ohos" },
};
const DEFAULT_ARCH = "arm64";
const LIBS = path.join("entry", "libs");
const RESFILE = path.join("entry", "src", "main", "resources", "resfile");
const ARKTS = "entry/src/main/ets/";

const APP_JSON = "AppScope/app.json5";
const PROJECT_PROFILE = "build-profile.json5";
const MODULE_PROFILE = "entry/build-profile.json5";
const MODULE_PACKAGE = "entry/oh-package.json5";
const PROJECT_PACKAGE = "oh-package.json5";
const HVIGOR_CONFIG = "hvigor/hvigor-config.json5";
const SIGNING = "signing.json5";
const STRINGS = [
	{ file: "AppScope/resources/base/element/string.json", name: "app_name" },
	{
		file: "entry/src/main/resources/base/element/string.json",
		name: "ability_label",
	},
];

const GENERATED = [
	APP_JSON,
	PROJECT_PROFILE,
	MODULE_PROFILE,
	MODULE_PACKAGE,
	PROJECT_PACKAGE,
	HVIGOR_CONFIG,
	...STRINGS.map((s) => s.file),
];

const INPUTS = [
	...NATIVE_ENTRIES,
	SIGNING,
	constants.MetadataFilteringConstants.NATIVE_API_USAGE_FILE_NAME,
];

const RUNTIME_LIBRARY = "libnativescript.so";

const OVERLAY_STATE = ".ns-app-resources.json";

const BUNDLE_NAME = /^[A-Za-z]\w*(\.[A-Za-z0-9_]\w*)+$/;

function toPosix(file: string): string {
	return file.split(path.sep).join("/");
}

function listFiles(dir: string): string[] {
	if (!fs.existsSync(dir)) {
		return [];
	}
	return (fs.readdirSync(dir, { recursive: true }) as string[])
		.filter((f) => fs.statSync(path.join(dir, f)).isFile())
		.filter((f) => path.basename(f) !== ".DS_Store")
		.map(toPosix)
		.sort();
}

/** Writes `file` if that changes it: hvigor rebuilds by modification time. */
function writeIfChanged(file: string, content: Buffer | string): void {
	const data = Buffer.from(content as string);
	if (!fs.existsSync(file) || !fs.readFileSync(file).equals(data)) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, data);
	}
}

function sameFile(a: string, b: string): boolean {
	return (
		fs.statSync(a).size === fs.statSync(b).size &&
		fs.readFileSync(a).equals(fs.readFileSync(b))
	);
}

function mirror(from: string, to: string): void {
	const files = listFiles(from);
	for (const file of listFiles(to)) {
		if (!files.includes(file)) {
			fs.rmSync(path.join(to, file));
		}
	}
	for (const file of files) {
		writeIfChanged(path.join(to, file), fs.readFileSync(path.join(from, file)));
	}
}

export class HarmonyOSProjectService extends PlatformProjectServiceBase {
	private static PLATFORM_NAME = "harmonyos";
	private _platformData: IPlatformData | null = null;

	constructor(
		$fs: IFileSystem,
		$projectDataService: IProjectDataService,
		private $options: IOptions,
		private $logger: ILogger,
		private $childProcess: IChildProcess,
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
				: path.join(
						projectData.platformsDir,
						HarmonyOSProjectService.PLATFORM_NAME,
					);
			const packageName = `${projectData.projectName}.hap`;
			this._platformData = {
				frameworkPackageName: this.$projectDataService.getRuntimePackage(
					projectData.projectDir,
					constants.PlatformTypes.harmonyos,
				).name,
				normalizedPlatformName: "HarmonyOS",
				platformNameLowerCase: "harmonyos",
				appDestinationDirectoryPath: path.join(projectRoot, RESFILE),
				platformProjectService: <any>this,
				projectRoot,
				getBuildOutputPath: (options?: any): string =>
					path.join(
						projectRoot,
						constants.BUILD_DIR,
						constants.OUTPUTS_DIR,
						options?.release ? "release" : "debug",
					),
				getValidBuildOutputData: (): IValidBuildOutputData => ({
					packageNames: [packageName],
				}),
				configurationFileName: "",
				frameworkDirectoriesExtensions: [],
				frameworkDirectoriesNames: [],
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

	public async validate(
		projectData: IProjectData,
		_options: IOptions,
	): Promise<IValidatePlatformOutput> {
		if (!findDevEco()) {
			throw new Error(DEVECO_MISSING_MESSAGE);
		}
		this.addDefaultAppResources(projectData);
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
		return this.getPlatformData(projectData).projectRoot;
	}

	public async createProject(
		frameworkDir: string,
		_frameworkVersion: string,
		projectData: IProjectData,
	): Promise<void> {
		const { projectRoot, appDestinationDirectoryPath } =
			this.getPlatformData(projectData);
		fs.cpSync(path.join(frameworkDir, "project"), projectRoot, {
			recursive: true,
		});
		this.$fs.ensureDirectoryExists(
			path.join(appDestinationDirectoryPath, constants.APP_FOLDER_NAME),
		);
	}

	public async interpolateData(_projectData: IProjectData): Promise<void> {}

	public interpolateConfigurationFile(_projectData: IProjectData): void {}

	public afterCreateProject(
		_projectRoot: string,
		_projectData: IProjectData,
	): void {}

	public async prepareProject<T>(
		_projectData: IProjectData,
		_prepareData: T,
	): Promise<void> {}

	public async checkForChanges(
		changesInfo: IProjectChangesInfo,
		prepareData: any,
		projectData: IProjectData,
	): Promise<void> {
		const { projectRoot } = this.getPlatformData(projectData);
		const arch = this.arch(prepareData);
		const staged = path.join(
			projectRoot,
			LIBS,
			ARCHITECTURES[arch].abi,
			RUNTIME_LIBRARY,
		);
		const installed = path.join(
			this.runtimeDir(projectData, arch),
			RUNTIME_LIBRARY,
		);
		if (
			fs.existsSync(path.join(projectRoot, LIBS)) &&
			fs.existsSync(installed) &&
			!(fs.existsSync(staged) && sameFile(staged, installed))
		) {
			changesInfo.nativeChanged = true;
		}
	}

	public isPlatformPrepared(
		projectRoot: string,
		_projectData: IProjectData,
	): boolean {
		return this.$fs.exists(path.join(projectRoot, "entry"));
	}

	public prepareAppResources(projectData: IProjectData): void {
		this.addDefaultAppResources(projectData);
		const { projectRoot } = this.getPlatformData(projectData);
		const resources = this.resourcesDir(projectData);
		const template = path.join(this.frameworkDir(projectData), "project");
		const sources = new Map<string, string>();
		for (const file of listFiles(template)) {
			if (!GENERATED.includes(file) && !file.startsWith(toPosix(RESFILE))) {
				sources.set(file, path.join(template, file));
			}
		}
		for (const file of listFiles(resources)) {
			if (
				!INPUTS.includes(file.split("/")[0]) &&
				!GENERATED.includes(file) &&
				!file.startsWith(`${toPosix(LIBS)}/`)
			) {
				sources.set(file, path.join(resources, file));
			}
		}
		const state = path.join(projectRoot, OVERLAY_STATE);
		const previous: string[] = fs.existsSync(state)
			? JSON.parse(fs.readFileSync(state, "utf8"))
			: [];
		for (const file of previous.filter((f) => !sources.has(f))) {
			fs.rmSync(path.join(projectRoot, file), { force: true });
		}
		for (const [file, source] of sources) {
			writeIfChanged(path.join(projectRoot, file), fs.readFileSync(source));
		}
		writeIfChanged(state, JSON.stringify([...sources.keys()]));
	}

	public async buildProject(
		projectRoot: string,
		projectData: IProjectData,
		buildConfig: any,
	): Promise<void> {
		const release = !!buildConfig?.release;
		const deveco = requireDevEco();
		await this.stageRuntime(projectData, release, this.arch(buildConfig));
		const packages = await this.stagePackages(projectData);
		this.writeProjectFiles(projectData, deveco, packages);
		await this.installPackages(projectRoot, deveco);
		await this.hvigor(projectRoot, deveco, [
			"assembleHap",
			"--mode",
			"module",
			"-p",
			"product=default",
			"-p",
			`buildMode=${release ? "release" : "debug"}`,
		]);

		const output = this.getPlatformData(projectData).getBuildOutputPath({
			release,
		});
		this.collect(
			path.join(projectRoot, "entry/build/default/outputs/default"),
			"hap",
			path.join(output, `${projectData.projectName}.hap`),
		);
		if (release) {
			await this.hvigor(projectRoot, deveco, [
				"assembleApp",
				"--mode",
				"project",
				"-p",
				"product=default",
				"-p",
				"buildMode=release",
			]);
			const app = path.join(output, `${projectData.projectName}.app`);
			this.collect(path.join(projectRoot, "build/outputs/default"), "app", app);
			this.$logger.info(`AppGallery package: ${app}`);
		}
	}

	public sdkTypingsDir(projectData: IProjectData): string {
		return path.join(this.frameworkDir(projectData), "typings");
	}

	public async buildNativeCode(
		projectData: IProjectData,
		stage: string,
		release: boolean,
		typingsDir?: string,
		arch = this.arch(),
	): Promise<void> {
		const units = this.nativeUnits(projectData);
		if (!units.length) {
			return;
		}
		const { projectRoot } = this.getPlatformData(projectData);
		const projectTypings = path.join(
			projectData.projectDir,
			"typings",
			HarmonyOSProjectService.PLATFORM_NAME,
		);
		await new LinuxNativeCodeBuilder(this.$childProcess, this.$logger).build(
			units,
			{
				arch,
				release,
				stage,
				workDir: path.join(projectRoot, constants.BUILD_DIR, "native"),
				generatorDir: this.toolsDir(projectData),
				blacklist: path.join(
					projectRoot,
					constants.MetadataFilteringConstants.BLACKLIST_FILE_NAME,
				),
				typingsDir:
					typingsDir ??
					(this.$fs.exists(projectTypings)
						? projectTypings
						: path.join(projectRoot, constants.BUILD_DIR, "typings")),
				toolchain: this.toolchain(requireDevEco(), ARCHITECTURES[arch]),
			},
		);
		if (!typingsDir && this.$fs.exists(projectTypings)) {
			writeTypingsIndex(projectTypings);
		}
	}

	public async preparePluginNativeCode(
		_pluginData: IPluginData,
		_projectData: IProjectData,
	): Promise<void> {
		//
	}

	public async removePluginNativeCode(
		_pluginData: IPluginData,
		_projectData: IProjectData,
	): Promise<void> {}

	public async beforePrepareAllPlugins(
		_projectData: IProjectData,
		dependencies?: IDependencyData[],
	): Promise<IDependencyData[]> {
		return dependencies ?? [];
	}

	public async handleNativeDependenciesChange(
		_projectData: IProjectData,
		_opts: IRelease,
	): Promise<void> {}

	public async cleanDeviceTempFolder(
		_deviceIdentifier: string,
		_projectData: IProjectData,
	): Promise<void> {}

	public async processConfigurationFilesFromAppResources(
		_projectData: IProjectData,
		_opts: { release: boolean },
	): Promise<void> {}

	public ensureConfigurationFileInAppResources(
		_projectData: IProjectData,
	): void {}

	public async stopServices(_projectRoot: string): Promise<ISpawnResult> {
		return { stderr: "", stdout: "", exitCode: 0 };
	}

	public async cleanProject(_projectRoot: string): Promise<void> {
		//
	}

	private resourcesDir(projectData: IProjectData): string {
		return path.join(projectData.appResourcesDirectoryPath, "HarmonyOS");
	}

	private addDefaultAppResources(projectData: IProjectData): void {
		if (!projectData.appResourcesDirectoryPath) {
			return;
		}
		const resources = this.resourcesDir(projectData);
		const defaults = path.join(
			this.frameworkDir(projectData),
			"App_Resources",
			"HarmonyOS",
		);
		if (!fs.existsSync(resources) && fs.existsSync(defaults)) {
			fs.cpSync(defaults, resources, { recursive: true });
			this.$logger.info(
				`Added the default HarmonyOS resources to ${resources}`,
			);
		}
	}

	private async stageRuntime(
		projectData: IProjectData,
		release: boolean,
		arch: string,
	): Promise<void> {
		const { projectRoot } = this.getPlatformData(projectData);
		// the installed package's, so upgrading it needs no `ns platform clean harmonyos`
		const runtime = this.runtimeDir(projectData, arch);
		const library = path.join(runtime, RUNTIME_LIBRARY);
		if (!fs.existsSync(library)) {
			throw new Error(
				`The HarmonyOS runtime for ${arch} was not found at ${library}. Install the project's packages again.`,
			);
		}
		const build = path.join(projectRoot, constants.BUILD_DIR);
		const stage = path.join(build, "stage");
		fs.rmSync(stage, { recursive: true, force: true });
		await this.buildNativeCode(projectData, stage, release, undefined, arch);

		const libs = path.join(stage, "libs");
		fs.mkdirSync(libs, { recursive: true });
		for (const file of listFiles(path.join(stage, "lib"))) {
			// the system only packages and loads lib*.so; `require("./some.node")` looks for libsome.so
			const name = file.replace(/^(?:lib)?(.+)\.node$/, "lib$1.so");
			if (!/^lib.+\.so$/.test(name)) {
				this.$logger.warn(
					`${file} won't be in the app: HarmonyOS only loads libraries named lib<name>.so.`,
				);
				continue;
			}
			fs.copyFileSync(path.join(stage, "lib", file), path.join(libs, name));
		}
		const { abi } = ARCHITECTURES[arch];
		const ownLibs = path.join(this.resourcesDir(projectData), LIBS, abi);
		if (fs.existsSync(ownLibs)) {
			fs.cpSync(ownLibs, libs, { recursive: true });
		}
		fs.copyFileSync(library, path.join(libs, RUNTIME_LIBRARY));
		for (const other of Object.values(ARCHITECTURES)) {
			if (other.abi !== abi) {
				fs.rmSync(path.join(projectRoot, LIBS, other.abi), {
					recursive: true,
					force: true,
				});
			}
		}
		mirror(libs, path.join(projectRoot, LIBS, abi));

		const metadata = path.join(stage, "metadata.bin");
		const list = (name: string) => path.join(projectRoot, name);
		await new LinuxNativeCodeBuilder(
			this.$childProcess,
			this.$logger,
		).filterMetadata(path.join(runtime, "metadata.bin"), metadata, {
			toolsDir: this.toolsDir(projectData),
			cacheDir: path.join(build, "metadata"),
			whitelist: list(constants.MetadataFilteringConstants.WHITELIST_FILE_NAME),
			blacklist: list(constants.MetadataFilteringConstants.BLACKLIST_FILE_NAME),
		});
		const resfile = path.join(projectRoot, RESFILE);
		writeIfChanged(
			path.join(resfile, "metadata.bin"),
			fs.readFileSync(metadata),
		);
		mirror(path.join(stage, "metadata"), path.join(resfile, "metadata"));
	}

	private async stagePackages(
		projectData: IProjectData,
	): Promise<{ [name: string]: string }> {
		const { projectRoot } = this.getPlatformData(projectData);
		const stage = path.join(projectRoot, constants.BUILD_DIR, "stage", "hars");
		fs.mkdirSync(stage, { recursive: true });
		const dependencies: { [name: string]: string } = {};
		for (const { name: plugin, dir } of this.pluginDirs(projectData)) {
			const manifest = path.join(dir, "oh-package.json5");
			if (fs.existsSync(manifest)) {
				Object.assign(dependencies, this.readJson5(manifest).dependencies);
			}
			for (const file of fs.readdirSync(dir).filter((f) => /\.har$/.test(f))) {
				const har = path.join(dir, file);
				const staged = `${nativeUnitName(plugin)}-${file}`;
				fs.copyFileSync(har, path.join(stage, staged));
				dependencies[await this.harName(har)] = `file:./hars/${staged}`;
			}
		}
		mirror(stage, path.join(projectRoot, "entry", "hars"));
		return dependencies;
	}

	/** The name in the oh-package.json5 of a HAR, which is a .tgz like npm's. */
	private async harName(har: string): Promise<string> {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-har-"));
		try {
			await tar.x({
				file: har,
				cwd: dir,
				filter: (entry) =>
					path.posix.normalize(entry) === "package/oh-package.json5",
			});
			const manifest = path.join(dir, "package", "oh-package.json5");
			const name = fs.existsSync(manifest) && this.readJson5(manifest).name;
			if (!name) {
				throw new Error(`${har} has no oh-package.json5 with a name.`);
			}
			return name;
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	}

	private writeProjectFiles(
		projectData: IProjectData,
		deveco: DevEco,
		packages: { [name: string]: string },
	): void {
		const { projectRoot } = this.getPlatformData(projectData);
		const resources = this.resourcesDir(projectData);
		const template = path.join(this.frameworkDir(projectData), "project");
		const own = (file: string) => {
			const candidate = path.join(resources, file);
			return fs.existsSync(candidate) ? this.readJson5(candidate) : undefined;
		};
		const read = (file: string) =>
			own(file) ?? this.readJson5(path.join(template, file));
		const write = (file: string, content: any) =>
			writeIfChanged(
				path.join(projectRoot, file),
				`${JSON.stringify(content, null, 2)}\n`,
			);

		const app = read(APP_JSON);
		app.app.bundleName = this.bundleName(projectData);
		write(APP_JSON, app);

		for (const { file, name } of STRINGS) {
			const strings = read(file);
			if (!own(file)?.string?.some((s: any) => s.name === name)) {
				strings.string = [
					...strings.string.filter((s: any) => s.name !== name),
					{ name, value: projectData.projectName },
				];
			}
			write(file, strings);
		}

		const { platformVersion, apiVersion } = this.sdkVersion(deveco);
		const profile = read(PROJECT_PROFILE);
		if (!own(PROJECT_PROFILE)) {
			for (const product of profile.app.products) {
				product.targetSdkVersion = `${platformVersion}(${apiVersion})`;
			}
		}
		this.applySigning(projectRoot, own(SIGNING), profile);
		write(PROJECT_PROFILE, profile);

		const modelVersion = own(HVIGOR_CONFIG)?.modelVersion ?? platformVersion;
		write(HVIGOR_CONFIG, { ...read(HVIGOR_CONFIG), modelVersion });
		write(PROJECT_PACKAGE, { ...read(PROJECT_PACKAGE), modelVersion });

		const modulePackage = read(MODULE_PACKAGE);
		modulePackage.dependencies = {
			...packages,
			...modulePackage.dependencies,
			"libnativescript.so": "file:./src/main/cpp/types/libnativescript",
		};
		write(MODULE_PACKAGE, modulePackage);

		const moduleProfile = read(MODULE_PROFILE);
		const sources = listFiles(resources)
			.filter((f) => f.startsWith(ARKTS) && /\.e?ts$/.test(f))
			.filter((f) => !fs.existsSync(path.join(template, f)))
			.map((f) => `./${f.slice("entry/".length)}`);
		const names = Object.keys(modulePackage.dependencies).filter(
			(name) => !name.endsWith(".so"),
		);
		const options = (moduleProfile.buildOption ??= {});
		const runtimeOnly = ((options.arkOptions ??= {}).runtimeOnly ??= {});
		const merge = (key: string, values: string[]) => {
			const all = [...new Set([...(runtimeOnly[key] ?? []), ...values])];
			if (all.length) {
				runtimeOnly[key] = all;
			}
		};
		merge("sources", sources);
		merge("packages", names);
		write(MODULE_PROFILE, moduleProfile);
	}

	private applySigning(projectRoot: string, own: any, profile: any): void {
		const current = path.join(projectRoot, PROJECT_PROFILE);
		const configs = own
			? [own].flat()
			: profile.app.signingConfigs?.length
				? profile.app.signingConfigs
				: fs.existsSync(current)
					? this.readJson5(current).app.signingConfigs
					: [];
		profile.app.signingConfigs = configs ?? [];
		if (configs?.length) {
			for (const product of profile.app.products) {
				if (!configs.some((c: any) => c.name === product.signingConfig)) {
					product.signingConfig = configs[0].name;
				}
			}
		}
	}

	private bundleName(projectData: IProjectData): string {
		const id =
			projectData.projectIdentifiers?.harmonyos || projectData.projectId;
		if (!BUNDLE_NAME.test(id) || id.length < 7 || id.length > 128) {
			throw new Error(
				`"${id}" can't be a HarmonyOS bundle name: it needs 7 to 128 letters, digits and underscores, in parts separated by dots. ` +
					`Set harmonyos.id in nativescript.config.`,
			);
		}
		return id;
	}

	private sdkVersion(deveco: DevEco): {
		platformVersion: string;
		apiVersion: string;
	} {
		const file = path.join(deveco.sdk, "default", "sdk-pkg.json");
		if (!fs.existsSync(file)) {
			throw new Error(
				`There is no HarmonyOS SDK in ${deveco.sdk}. Install it in DevEco Studio.`,
			);
		}
		return this.readJson5(file).data;
	}

	private async installPackages(
		projectRoot: string,
		deveco: DevEco,
	): Promise<void> {
		const hash = crypto.createHash("sha1");
		const inputs = [
			PROJECT_PACKAGE,
			MODULE_PACKAGE,
			...listFiles(path.join(projectRoot, "entry/hars")).map(
				(f) => `entry/hars/${f}`,
			),
		];
		for (const file of inputs) {
			hash
				.update(`${file}\n`)
				.update(fs.readFileSync(path.join(projectRoot, file)));
		}
		const digest = hash.digest("hex");
		const stamp = path.join(projectRoot, "entry/oh_modules/.ns-stamp");
		if (
			fs.existsSync(stamp) &&
			fs.readFileSync(stamp, "utf8") === digest &&
			fs.existsSync(path.join(projectRoot, "oh_modules"))
		) {
			return;
		}
		await this.tool(projectRoot, deveco, deveco.ohpm, ["install", "--all"]);
		writeIfChanged(stamp, digest);
	}

	private hvigor(
		projectRoot: string,
		deveco: DevEco,
		args: string[],
	): Promise<void> {
		this.$logger.info(`Building with hvigor: ${args[0]}`);
		return this.tool(projectRoot, deveco, deveco.hvigorw, [
			...args,
			"--no-daemon",
		]);
	}

	private async tool(
		cwd: string,
		deveco: DevEco,
		command: string,
		args: string[],
	): Promise<void> {
		const bin = process.platform === "win32" ? "" : "bin";
		const env: NodeJS.ProcessEnv = {
			...process.env,
			DEVECO_SDK_HOME: deveco.sdk,
			NODE_HOME: deveco.node,
			PATH: [
				...(deveco.java ? [path.join(deveco.java, "bin")] : []),
				path.join(deveco.node, bin),
				process.env.PATH,
			].join(path.delimiter),
		};
		if (deveco.java) {
			env.JAVA_HOME = deveco.java;
		}
		const isBatch = command.endsWith(".bat");
		const { exitCode, stdout, stderr } =
			await this.$childProcess.spawnFromEvent(
				isBatch ? `"${command}"` : command,
				args,
				"close",
				{ cwd, env, shell: isBatch },
				{ throwError: false },
			);
		this.$logger.trace(stdout);
		if (exitCode !== 0) {
			throw new Error(
				`${path.basename(command)} ${args[0]} failed:\n${`${stdout}\n${stderr}`.trim()}`,
			);
		}
	}

	private collect(dir: string, extension: string, to: string): void {
		const packages = fs
			.readdirSync(dir)
			.filter((f) => f.endsWith(`.${extension}`));
		const found =
			packages.find((f) => f.includes("-signed.")) ??
			packages.find((f) => f.includes("-unsigned."));
		if (!found) {
			throw new Error(`hvigor made no .${extension} in ${dir}.`);
		}
		fs.mkdirSync(path.dirname(to), { recursive: true });
		fs.copyFileSync(path.join(dir, found), to);
		if (found.includes("-unsigned.")) {
			this.$logger.warn(
				`${path.basename(to)} is not signed, so only emulators that allow it can install it. ` +
					`Open platforms/harmonyos in DevEco Studio to set up signing.`,
			);
		}
	}

	private toolchain(
		deveco: DevEco,
		{ abi, triple }: { abi: string; triple: string },
	): NativeToolchain {
		const { native } = deveco;
		const exe = process.platform === "win32" ? ".exe" : "";
		const bin = (name: string) =>
			path.join(native, "llvm", "bin", `${name}${exe}`);
		const tools = path.join(native, "build-tools", "cmake", "bin");
		const include = path.join(native, "sysroot", "usr", "include");
		const target = `--target=${triple}`;
		return {
			cc: bin("clang"),
			cxx: bin("clang++"),
			cmake: path.join(tools, `cmake${exe}`),
			cflags: [target, `--sysroot=${path.join(native, "sysroot")}`],
			generatorFlags: [
				target,
				"-isystem",
				path.join(include, triple),
				"-isystem",
				include,
			],
			// apps have no libc++_shared.so of their own
			ldflags: ["-static-libstdc++"],
			cmakeArgs: [
				"-GNinja",
				`-DCMAKE_MAKE_PROGRAM=${path.join(tools, `ninja${exe}`)}`,
				`-DCMAKE_TOOLCHAIN_FILE=${path.join(native, "build", "cmake", "ohos.toolchain.cmake")}`,
				`-DOHOS_ARCH=${abi}`,
				"-DOHOS_STL=c++_static",
			],
		};
	}

	private pluginDirs(
		projectData: IProjectData,
	): { name: string; dir: string }[] {
		const pluginsService: IPluginsService = injector.resolve("pluginsService");
		return pluginsService
			.getAllProductionPlugins(
				projectData,
				HarmonyOSProjectService.PLATFORM_NAME,
			)
			.map((plugin) => ({
				name: plugin.name,
				dir: path.join(
					plugin.fullPath,
					constants.PLATFORMS_DIR_NAME,
					HarmonyOSProjectService.PLATFORM_NAME,
				),
			}))
			.filter(({ dir }) => fs.existsSync(dir));
	}

	private nativeUnits(projectData: IProjectData): LinuxNativeUnit[] {
		return [
			{ name: "app", dir: this.resourcesDir(projectData) },
			...this.pluginDirs(projectData).map(({ name, dir }) => ({
				name: nativeUnitName(name),
				dir,
			})),
		].filter(({ dir }) => hasNativeCode(dir));
	}

	private arch(buildData?: { arch?: string }): string {
		const arch = buildData?.arch ?? this.$options.arch ?? DEFAULT_ARCH;
		if (!ARCHITECTURES[arch]) {
			throw new Error(
				`Unsupported HarmonyOS architecture '${arch}', expected ${Object.keys(ARCHITECTURES).join(" or ")}.`,
			);
		}
		return arch;
	}

	private runtimeDir(projectData: IProjectData, arch: string): string {
		return path.join(this.frameworkDir(projectData), "runtime", arch);
	}

	private toolsDir(projectData: IProjectData): string {
		return path.join(
			this.frameworkDir(projectData),
			"tools",
			`${process.platform}-${process.arch}`,
		);
	}

	private frameworkDir(projectData: IProjectData): string {
		return path.join(
			projectData.projectDir,
			constants.NODE_MODULES_FOLDER_NAME,
			this.$projectDataService.getRuntimePackage(
				projectData.projectDir,
				constants.PlatformTypes.harmonyos,
			).name,
			"framework",
		);
	}

	private readJson5(file: string): any {
		try {
			return JSON5.parse(fs.readFileSync(file, "utf8"));
		} catch (e) {
			throw new Error(`${file}: ${(e as Error).message}`);
		}
	}
}

injector.register("harmonyOSProjectService", HarmonyOSProjectService);
