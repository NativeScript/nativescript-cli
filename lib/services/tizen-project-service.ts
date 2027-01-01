import * as path from "path";
import * as fs from "fs";
import * as crypto from "crypto";
import * as yazl from "yazl";
import { pipeline } from "stream/promises";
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
	LinuxNativeCodeBuilder,
	LinuxNativeUnit,
	nativeUnitName,
} from "./linux-native-code";
import { devKey } from "../common/mobile/tizen/tizen-dev-channel";
import {
	TIZEN_STUDIO_MISSING_MESSAGE,
	activeCertificateProfile,
	findTizenStudio,
	requireTizenStudio,
} from "../common/mobile/tizen/tizen-studio";

const MANIFEST = "tizen-manifest.xml";
const RUNTIME_LIBRARY = path.join("lib", "libnativescript.so");
/** TVs run 32-bit ARM code. Headers are read without the TV's own, only with C's types (stdint.h ...). */
const GENERATOR_FLAGS = [
	"--target=armv7-unknown-linux-gnueabi",
	"-march=armv7-a",
	"-mfloat-abi=softfp",
	"-ffreestanding",
];
const PACKAGE_ID = /^[\w-]+(\.[\w-]+)+$/;

function escapeXml(text: string): string {
	return text.replace(
		/[&<>"']/g,
		(c) =>
			({
				"&": "&amp;",
				"<": "&lt;",
				">": "&gt;",
				'"': "&quot;",
				"'": "&apos;",
			})[c],
	);
}

function listFiles(dir: string): string[] {
	return (fs.readdirSync(dir, { recursive: true }) as string[])
		.filter((f) => fs.statSync(path.join(dir, f)).isFile())
		.filter((f) => path.basename(f) !== ".DS_Store")
		.sort();
}

/** Packages apps as .tpk files: the runtime's prebuilt .NET app with the JavaScript in res/app. */
export class TizenProjectService extends PlatformProjectServiceBase {
	private static PLATFORM_NAME = "tizen";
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
						TizenProjectService.PLATFORM_NAME,
					);
			this._platformData = {
				frameworkPackageName: this.$projectDataService.getRuntimePackage(
					projectData.projectDir,
					constants.PlatformTypes.tizen,
				).name,
				normalizedPlatformName: "Tizen",
				platformNameLowerCase: "tizen",
				appDestinationDirectoryPath: path.join(projectRoot, "res"),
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
					packageNames: [`${projectData.projectName}.tpk`],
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
		if (!findTizenStudio()) {
			throw new Error(TIZEN_STUDIO_MISSING_MESSAGE);
		}
		this.prepareAppResources(projectData);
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
		_frameworkDir: string,
		_frameworkVersion: string,
		projectData: IProjectData,
	): Promise<void> {
		this.$fs.ensureDirectoryExists(
			path.join(
				this.getPlatformData(projectData).appDestinationDirectoryPath,
				constants.APP_FOLDER_NAME,
			),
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

	/** Detects that the runtime in node_modules changed since the last build. */
	public async checkForChanges(
		changesInfo: IProjectChangesInfo,
		_prepareData: any,
		projectData: IProjectData,
	): Promise<void> {
		const packaged = path.join(this.stageDir(projectData), RUNTIME_LIBRARY);
		const installed = path.join(
			this.frameworkProject(projectData),
			RUNTIME_LIBRARY,
		);
		if (
			fs.existsSync(packaged) &&
			fs.existsSync(installed) &&
			!fs.readFileSync(packaged).equals(fs.readFileSync(installed))
		) {
			changesInfo.nativeChanged = true;
		}
	}

	public isPlatformPrepared(
		projectRoot: string,
		_projectData: IProjectData,
	): boolean {
		return this.$fs.exists(path.join(projectRoot, "res"));
	}

	public prepareAppResources(projectData: IProjectData): void {
		if (!projectData.appResourcesDirectoryPath) {
			return;
		}
		const resources = this.resourcesDir(projectData);
		const template = this.frameworkProject(projectData);
		if (!fs.existsSync(resources) && fs.existsSync(template)) {
			for (const file of [MANIFEST, "shared"]) {
				fs.cpSync(path.join(template, file), path.join(resources, file), {
					recursive: true,
				});
			}
			this.$logger.info(`Added the default Tizen resources to ${resources}`);
		}
	}

	public async buildProject(
		projectRoot: string,
		projectData: IProjectData,
		buildConfig: any,
	): Promise<void> {
		const release = !!buildConfig?.release;
		const stage = this.stageDir(projectData);
		const template = this.frameworkProject(projectData);
		if (!fs.existsSync(path.join(template, RUNTIME_LIBRARY))) {
			throw new Error(
				`The Tizen runtime was not found in ${template}. Install the project's packages again.`,
			);
		}
		fs.rmSync(stage, { recursive: true, force: true });
		const units = [
			...this.plugins(projectData),
			{ name: "app", dir: this.resourcesDir(projectData) },
		].filter(({ dir }) => fs.existsSync(dir));
		const source = units
			.flatMap(({ dir }) => [
				path.join(dir, "src"),
				path.join(dir, "CMakeLists.txt"),
			])
			.find((file) => fs.existsSync(file));
		if (source) {
			throw new Error(
				`${source}: native code isn't compiled for TVs. Put the built library in lib and its headers in include.`,
			);
		}
		for (const part of [template, ...units.map(({ dir }) => dir)]) {
			fs.cpSync(part, stage, {
				recursive: true,
				filter: (src) => src !== path.join(part, "include"),
			});
		}
		// what the runtime needs to call the C libraries
		await new LinuxNativeCodeBuilder(this.$childProcess, this.$logger).build(
			units.filter(({ dir }) => fs.existsSync(path.join(dir, "include"))),
			{
				arch: "",
				release,
				stage,
				metadataDir: path.join(stage, "res", "metadata"),
				workDir: path.join(projectRoot, constants.BUILD_DIR, "native"),
				generatorDir: path.join(
					path.dirname(template),
					"tools",
					`${process.platform}-${process.arch}`,
				),
				typingsDir: path.join(projectRoot, constants.BUILD_DIR, "typings"),
				toolchain: { generatorFlags: GENERATOR_FLAGS },
			},
		);
		this.writeManifest(projectData, stage);
		const app = path.join("res", constants.APP_FOLDER_NAME);
		fs.cpSync(path.join(projectRoot, app), path.join(stage, app), {
			recursive: true,
		});
		if (!release) {
			// lets this computer change the installed app, see tizen-dev-channel
			fs.writeFileSync(
				path.join(stage, "res", "dev"),
				`${devKey()} ${crypto.randomUUID()}`,
			);
		}

		const output = path.join(
			this.getPlatformData(projectData).getBuildOutputPath({ release }),
			`${projectData.projectName}.tpk`,
		);
		fs.mkdirSync(path.dirname(output), { recursive: true });
		await this.zip(stage, output, release);
		await this.sign(projectData, output);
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

	private writeManifest(projectData: IProjectData, stage: string): void {
		const id = projectData.projectIdentifiers?.tizen || projectData.projectId;
		if (!PACKAGE_ID.test(id)) {
			throw new Error(
				`"${id}" can't be a Tizen package id: it needs letters, digits, underscores and dashes, in parts separated by dots. ` +
					`Set tizen.id in nativescript.config.`,
			);
		}
		const file = path.join(stage, MANIFEST);
		fs.writeFileSync(
			file,
			fs
				.readFileSync(file, "utf8")
				.replace(/__PACKAGE__/g, id)
				.replace(/__NAME__/g, () => escapeXml(projectData.projectName)),
		);
	}

	private async zip(
		dir: string,
		output: string,
		release: boolean,
	): Promise<void> {
		const zip = new yazl.ZipFile();
		for (const file of listFiles(dir)) {
			zip.addFile(path.join(dir, file), file.split(path.sep).join("/"), {
				compressionLevel: release ? 9 : 1,
			});
		}
		zip.end();
		await pipeline(zip.outputStream, fs.createWriteStream(output));
	}

	private async sign(projectData: IProjectData, file: string): Promise<void> {
		const studio = requireTizenStudio();
		const profile =
			projectData.nsConfig?.tizen?.certificateProfile ||
			activeCertificateProfile(studio);
		if (!profile) {
			throw new Error(
				"TVs only install signed apps. Make a Samsung certificate that has the TV's DUID in Tizen Studio's Certificate Manager.",
			);
		}
		this.$logger.info(`Signing with the certificate profile "${profile}"`);
		const isBatch = studio.tizen.endsWith(".bat");
		const quote = (arg: string) => (isBatch ? `"${arg}"` : arg);
		const { exitCode, stdout, stderr } =
			await this.$childProcess.spawnFromEvent(
				quote(studio.tizen),
				["package", "-t", "tpk", "-s", quote(profile), "--", quote(file)],
				"close",
				{ shell: isBatch },
				{ throwError: false },
			);
		const output = `${stdout}\n${stderr}`.trim();
		this.$logger.trace(output);
		if (exitCode !== 0 || /\berror\b|not found|failed/i.test(output)) {
			throw new Error(`Signing ${path.basename(file)} failed:\n${output}`);
		}
	}

	private stageDir(projectData: IProjectData): string {
		return path.join(
			this.getPlatformData(projectData).projectRoot,
			constants.BUILD_DIR,
			"package",
		);
	}

	private resourcesDir(projectData: IProjectData): string {
		return path.join(projectData.appResourcesDirectoryPath, "Tizen");
	}

	private plugins(projectData: IProjectData): LinuxNativeUnit[] {
		return injector
			.resolve<IPluginsService>("pluginsService")
			.getAllProductionPlugins(projectData, TizenProjectService.PLATFORM_NAME)
			.map((plugin) => ({
				name: nativeUnitName(plugin.name),
				dir: path.join(
					plugin.fullPath,
					constants.PLATFORMS_DIR_NAME,
					TizenProjectService.PLATFORM_NAME,
				),
			}));
	}

	private frameworkProject(projectData: IProjectData): string {
		return path.join(
			projectData.projectDir,
			constants.NODE_MODULES_FOLDER_NAME,
			this.$projectDataService.getRuntimePackage(
				projectData.projectDir,
				constants.PlatformTypes.tizen,
			).name,
			"framework",
			"project",
		);
	}
}

injector.register("tizenProjectService", TizenProjectService);
