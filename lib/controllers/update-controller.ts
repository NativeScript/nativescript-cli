import * as path from "path";
import * as semver from "semver";
import * as constants from "../constants";
import { UpdateControllerBase } from "./update-controller-base";
import {
	IProjectDataService,
	IProjectData,
	IProjectCleanupService,
	IProjectBackupService,
	IBackup,
	IProjectConfigService,
} from "../definitions/project";
import { IPlatformsDataService } from "../definitions/platform";
import {
	IPlatformCommandHelper,
	IPackageInstallationManager,
	IPackageManager,
} from "../declarations";
import { IFileSystem, IErrors } from "../common/declarations";
import { isInteractive } from "../common/helpers";
import { injector } from "../common/yok";
import { inject } from "../common/di";
import {
	CLI_PACKAGE_NAME,
	getCliDependencyVersion,
} from "../helpers/cli-dependency";
import { PackageVersion } from "../constants";
import { IDependency } from "../definitions/migrate";
import { IPluginsService } from "../definitions/plugins";
import { color } from "../color";
import {
	ITerminalSpinner,
	ITerminalSpinnerService,
} from "../definitions/terminal-spinner-service";

export class UpdateController
	extends UpdateControllerBase
	implements IUpdateController
{
	static readonly updatableDependencies: IDependency[] = [
		// dependencies
		{
			packageName: "@nativescript/core",
		},

		// devDependencies
		{
			packageName: "@nativescript/webpack",
			isDev: true,
		},
		{
			packageName: "@nativescript/types",
			isDev: true,
		},

		// runtimes
		{
			packageName: "@nativescript/ios",
			isDev: true,
		},
		{
			packageName: "@nativescript/android",
			isDev: true,
		},
	];

	/**
	 * The CLI itself. Unlike the packages above it is added when the project
	 * lacks it: a config importing `defineConfig` from it needs it installed.
	 */
	static readonly cliDependency: IDependency = {
		packageName: CLI_PACKAGE_NAME,
		isDev: true,
	};

	static readonly backupFolderName: string = ".migration_backup";
	static readonly pathsToBackup: string[] = [
		constants.LIB_DIR_NAME,
		constants.HOOKS_DIR_NAME,
		constants.WEBPACK_CONFIG_NAME,
		constants.PACKAGE_JSON_FILE_NAME,
		constants.PACKAGE_LOCK_JSON_FILE_NAME,
		constants.CONFIG_NS_FILE_NAME,
		constants.CONFIG_FILE_NAME_TS,
		constants.CONFIG_FILE_NAME_JS,
	];

	private spinner: ITerminalSpinner;
	private $projectConfigService = inject<IProjectConfigService>(
		"projectConfigService",
	);
	private $staticConfig = inject<Config.IStaticConfig>("staticConfig");
	private $prompter = inject<IPrompter>("prompter");

	constructor(
		protected $fs: IFileSystem,
		protected $platformsDataService: IPlatformsDataService,
		protected $platformCommandHelper: IPlatformCommandHelper,
		protected $packageInstallationManager: IPackageInstallationManager,
		protected $packageManager: IPackageManager,
		protected $pluginsService: IPluginsService,
		protected $pacoteService: IPacoteService,
		private $logger: ILogger,
		private $errors: IErrors,
		private $projectDataService: IProjectDataService,
		private $projectBackupService: IProjectBackupService,
		private $projectCleanupService: IProjectCleanupService,
		private $terminalSpinnerService: ITerminalSpinnerService,
	) {
		super(
			$fs,
			$platformCommandHelper,
			$platformsDataService,
			$packageInstallationManager,
			$packageManager,
			$pacoteService,
		);
	}

	public async update(updateOptions: IUpdateOptions): Promise<void> {
		this.spinner = this.$terminalSpinnerService.createSpinner();
		const projectData = this.$projectDataService.getProjectData(
			updateOptions.projectDir,
		);
		updateOptions.version = updateOptions.version || PackageVersion.LATEST;

		// back up project files and folders
		this.spinner.info("Backing up project files before update");

		await this.backupProject();

		this.spinner.succeed("Project files have been backed up");

		// clean up project files
		this.spinner.info("Cleaning up project files before update");

		await this.cleanUpProject(projectData);

		this.spinner.succeed("Project files have been cleaned up");

		// update dependencies
		this.spinner.info("Updating project dependencies");

		await this.updateDependencies(projectData, updateOptions.version);
		await this.updateCliDependency(projectData, updateOptions.version);

		this.spinner.succeed("Project dependencies have been updated");

		this.spinner.info("Installing project dependencies");

		try {
			await this.$packageManager.install(
				projectData.projectDir,
				projectData.projectDir,
				{
					disableNpmInstall: false,
					frameworkPath: updateOptions.frameworkPath,
					ignoreScripts: false,
				},
			);
		} catch (error) {
			this.spinner.fail("Installing project dependencies failed");
			this.$errors.fail(
				`Installing the updated dependencies failed: ${error.message}\n` +
					`The files the update changed were backed up to ${UpdateController.backupFolderName}.`,
			);
		}

		this.spinner.succeed("Project dependencies have been installed");

		if (
			await this.updateConfig(
				projectData.projectDir,
				updateOptions.defineConfig,
			)
		) {
			this.spinner.succeed(
				`${constants.CONFIG_FILE_NAME_DISPLAY} now uses defineConfig from the CLI`,
			);
		}

		this.spinner.succeed("Update complete.");

		this.$logger.info("");
		this.$logger.printMarkdown(
			"Project has been successfully updated. The next step is to run `ns run <platform>` to ensure everything is working properly." +
				"\n\nPlease note that you may need additional changes to complete the update.",
		);
	}

	public async updateConfig(
		projectDir: string,
		defineConfig?: boolean,
	): Promise<boolean> {
		if (
			defineConfig === false ||
			!this.$projectConfigService.canWrapConfigInDefineConfig(projectDir)
		) {
			return false;
		}

		if (!this.installedCliSupportsDefineConfig(projectDir)) {
			if (defineConfig) {
				this.$logger.warn(
					`${constants.CONFIG_FILE_NAME_DISPLAY} was not changed: the ${CLI_PACKAGE_NAME} version installed in the project is older than the one running.`,
				);
			}
			return false;
		}

		return (
			(defineConfig ?? (await this.confirmDefineConfig())) &&
			this.$projectConfigService.wrapConfigInDefineConfig(projectDir)
		);
	}

	private async confirmDefineConfig(): Promise<boolean> {
		const benefit = `${constants.CONFIG_FILE_NAME_DISPLAY} can use defineConfig, which lets it depend on the command, platform and build.`;
		const requirement =
			"NativeScript CLI versions before 9.2 cannot read it, so everyone working on the project, and its CI, needs 9.2 or later.";

		if (!isInteractive()) {
			this.$logger.info(
				`${benefit} ${requirement} To switch, run 'ns update --define-config'.`,
			);
			return false;
		}

		return this.$prompter.confirm(
			`${benefit} ${requirement} Switch now?`,
			() => false,
		);
	}

	public async shouldUpdate(updateOptions: IUpdateOptions): Promise<boolean> {
		const projectData = this.$projectDataService.getProjectData(
			updateOptions.projectDir,
		);
		updateOptions.version = updateOptions.version || PackageVersion.LATEST;

		for (const dependency of UpdateController.updatableDependencies) {
			this.$logger.trace(
				`Checking if ${dependency.packageName} needs to be updated...`,
			);
			const desiredVersion = await this.getVersionFromTagOrVersion(
				dependency.packageName,
				updateOptions.version,
			);

			if (typeof desiredVersion === "boolean") {
				this.$logger.trace(
					`Package ${dependency.packageName} does not have version/tag ${updateOptions.version}. Skipping.`,
				);

				continue;
			}

			const shouldUpdate = await this.shouldUpdateDependency(
				projectData,
				dependency,
				desiredVersion,
			);

			if (shouldUpdate) {
				this.$logger.trace(
					`shouldUpdate is true because '${dependency.packageName} needs to be updated.'`,
				);
				return true;
			}
		}

		return this.shouldUpdateCliDependency(projectData, updateOptions.version);
	}

	private async shouldUpdateCliDependency(
		projectData: IProjectData,
		versionOrTag: string,
	): Promise<boolean> {
		const dependency = UpdateController.cliDependency;
		if (!this.hasDependency(dependency, projectData)) {
			this.$logger.trace(
				`shouldUpdate is true because '${dependency.packageName}' is not a dependency of the project.`,
			);
			return true;
		}

		const cliVersion = await this.getCliVersion(versionOrTag);
		return (
			!!cliVersion &&
			this.shouldUpdateDependency(projectData, dependency, cliVersion.version)
		);
	}

	/**
	 * CLI versions do not follow core's, so a version or range given to
	 * `ns update` resolves the CLI from `latest`; a tag is followed.
	 */
	private getCliVersion(versionOrTag: string) {
		const isVersion =
			!!semver.valid(versionOrTag) || !!semver.validRange(versionOrTag);
		return getCliDependencyVersion({
			tag: isVersion ? PackageVersion.LATEST : versionOrTag,
			runningVersion: this.$staticConfig.version,
			packageManager: this.$packageManager,
			pacoteService: this.$pacoteService,
			logger: this.$logger,
		});
	}

	private async updateCliDependency(
		projectData: IProjectData,
		versionOrTag: string,
	): Promise<void> {
		const dependency = UpdateController.cliDependency;
		const cliVersion = await this.getCliVersion(versionOrTag);

		if (!cliVersion) {
			this.$logger.info(
				`  - ${color.yellow(
					dependency.packageName,
				)} does not have version/tag ${color.green(versionOrTag)}. ` +
					color.yellow("Skipping."),
			);
			return;
		}

		if (
			this.hasDependency(dependency, projectData) &&
			!(await this.shouldUpdateDependency(
				projectData,
				dependency,
				cliVersion.version,
			))
		) {
			return;
		}

		this.$pluginsService.addToPackageJson(
			dependency.packageName,
			cliVersion.spec,
			dependency.isDev,
			projectData.projectDir,
		);

		this.$logger.info(
			`  - ${color.yellow(
				dependency.packageName,
			)} has been set to ${color.green(cliVersion.spec)}`,
		);
	}

	private async updateDependencies(
		projectData: IProjectData,
		version: string,
	): Promise<void> {
		for (const dependency of UpdateController.updatableDependencies) {
			await this.updateDependency(projectData, dependency, version);
		}
	}

	private async updateDependency(
		projectData: IProjectData,
		dependency: IDependency,
		version: string,
	): Promise<void> {
		if (!this.hasDependency(dependency, projectData)) {
			return;
		}

		const desiredVersion = await this.getVersionFromTagOrVersion(
			dependency.packageName,
			version,
		);

		if (typeof desiredVersion === "boolean") {
			this.$logger.info(
				`  - ${color.yellow(
					dependency.packageName,
				)} does not have version/tag ${color.green(version)}. ` +
					color.yellow("Skipping."),
			);

			return;
		}

		const shouldUpdate = await this.shouldUpdateDependency(
			projectData,
			dependency,
			desiredVersion,
		);

		if (!shouldUpdate) {
			return;
		}

		const updatedVersion = this.toUpdatedVersion(desiredVersion, version);

		this.$pluginsService.addToPackageJson(
			dependency.packageName,
			updatedVersion,
			dependency.isDev,
			projectData.projectDir,
		);

		this.$logger.info(
			`  - ${color.yellow(
				dependency.packageName,
			)} has been updated to ${color.green(updatedVersion)}`,
		);
	}

	/**
	 * Prefixes a release resolved from a tag with `~`; a version the user
	 * asked for, or a prerelease, is kept exact:
	 * 8.0.0 -> ~8.0.0, 8.0.8-next-XXX -> 8.0.8-next-XXX
	 */
	private toUpdatedVersion(desiredVersion: string, requested: string): string {
		if (desiredVersion === requested) {
			return desiredVersion;
		}

		if (semver.coerce(desiredVersion).version === desiredVersion) {
			return `~${desiredVersion}`;
		}

		return desiredVersion;
	}

	private async shouldUpdateDependency(
		projectData: IProjectData,
		dependency: IDependency,
		desiredVersion: string,
	): Promise<boolean> {
		const installedVersion =
			await this.$packageInstallationManager.getInstalledDependencyVersion(
				dependency.packageName,
				projectData.projectDir,
			);

		if (!installedVersion) {
			return false;
		}

		return installedVersion != desiredVersion;
	}

	private async getVersionFromTagOrVersion(
		packageName: string,
		versionOrTag: string,
	): Promise<string | boolean> {
		if (semver.valid(versionOrTag) || semver.validRange(versionOrTag)) {
			return versionOrTag;
		}

		const version = await this.$packageManager.getTagVersion(
			packageName,
			versionOrTag,
		);

		if (!version) {
			return false;
		}

		return version;
	}

	private async backupProject(): Promise<IBackup> {
		const backup = this.$projectBackupService.getBackup("migration");
		backup.addPaths([...UpdateController.pathsToBackup]);

		try {
			return backup.create();
		} catch (error) {
			this.spinner.fail(`Project backup failed.`);
			backup.remove();
			this.$errors.fail(`Project backup failed. Error is: ${error.message}`);
		}
	}

	private async cleanUpProject(projectData: IProjectData): Promise<void> {
		const runningFromProject = this.isRunningFromProject(projectData);
		if (runningFromProject) {
			this.$logger.trace(
				"The running CLI is installed in the project; keeping node_modules.",
			);
		}

		await this.$projectCleanupService.clean([
			constants.HOOKS_DIR_NAME,
			projectData.getBuildRelativeDirectoryPath(),
			...(runningFromProject ? [] : [constants.NODE_MODULES_FOLDER_NAME]),
			constants.PACKAGE_LOCK_JSON_FILE_NAME,
		]);
	}

	/**
	 * A config importing defineConfig only loads with a CLI that has it, so
	 * the project's copy must be at least this one.
	 */
	private installedCliSupportsDefineConfig(projectDir: string): boolean {
		try {
			const { version } = this.$fs.readJson(
				path.join(
					projectDir,
					constants.NODE_MODULES_FOLDER_NAME,
					CLI_PACKAGE_NAME,
					constants.PACKAGE_JSON_FILE_NAME,
				),
			);
			const runningVersion = this.$staticConfig.version;
			return (
				!!semver.valid(version) &&
				!!semver.valid(runningVersion) &&
				semver.gte(version, runningVersion)
			);
		} catch (error) {
			this.$logger.trace(
				"Could not read the installed CLI version; leaving the config as is.",
				error,
			);
			return false;
		}
	}

	/**
	 * Whether this CLI is the project's own install. Its code and dependencies
	 * then live in the project's node_modules, and much of it is loaded lazily,
	 * so deleting that folder would break the rest of the update.
	 */
	private isRunningFromProject(projectData: IProjectData): boolean {
		const nodeModules = path.join(
			projectData.projectDir,
			constants.NODE_MODULES_FOLDER_NAME,
		);
		if (!this.$fs.exists(nodeModules)) {
			return false;
		}

		const cliRoot = this.$fs.realpath(path.resolve(__dirname, "..", ".."));
		const relative = path.relative(this.$fs.realpath(nodeModules), cliRoot);
		return (
			!!relative && !relative.startsWith("..") && !path.isAbsolute(relative)
		);
	}
}

injector.register("updateController", UpdateController);
