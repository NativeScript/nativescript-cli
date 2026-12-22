import { EOL } from "os";
import { IFileSystem } from "../common/declarations";
import {
	booleanOption,
	CommandContext,
	CommandOptionsInput,
	CommandOptionsSchema,
	defineCommand,
	stringOption,
} from "../common/define-command";
import { CliOptions } from "../common/contracts/cli-options";
import { PlatformTypes } from "../constants";
import {
	INodePackageManager,
	IOptions,
	IPlatformCommandHelper,
} from "../declarations";
import { IPlatformsDataService } from "../definitions/platform";
import { IPluginsService } from "../definitions/plugins";
import { IProjectDataService } from "../definitions/project";
import { ProjectData } from "../contracts/project-data";
import { provideProject } from "./command-base";

const installCommandOptions = [
	CliOptions,
	{
		frameworkPath: stringOption(),
		disableNpmInstall: booleanOption(),
		ignoreScripts: booleanOption(),
	} satisfies CommandOptionsSchema,
] satisfies CommandOptionsInput;

async function installProjectDependencies(
	context: CommandContext<typeof installCommandOptions>,
): Promise<void> {
	const $options = context.injector.get<IOptions>("options");
	const $mobileHelper =
		context.injector.get<Mobile.IMobileHelper>("mobileHelper");
	const $platformsDataService = context.injector.get<IPlatformsDataService>(
		"platformsDataService",
	);
	const $platformCommandHelper = context.injector.get<IPlatformCommandHelper>(
		"platformCommandHelper",
	);
	const $projectData = context.injector.get(ProjectData);
	const $projectDataService =
		context.injector.get<IProjectDataService>("projectDataService");
	const $pluginsService =
		context.injector.get<IPluginsService>("pluginsService");
	const $logger = context.injector.get<ILogger>("logger");

	let error: string = "";

	await $pluginsService.ensureAllDependenciesAreInstalled($projectData);

	for (const platform of $mobileHelper.platformNames) {
		// iOS, visionOS and tvOS share one project service, which reads the
		// platform from the override; the first lookup would otherwise pin it.
		const previousPlatformOverride = $options.platformOverride;
		if ($mobileHelper.isApplePlatform(platform)) {
			$options.platformOverride = platform;
		}
		try {
			const platformData = $platformsDataService.getPlatformData(
				platform,
				$projectData,
			);
			const frameworkPackageData = $projectDataService.getRuntimePackage(
				$projectData.projectDir,
				<PlatformTypes>platformData.platformNameLowerCase,
			);
			if (frameworkPackageData && frameworkPackageData.version) {
				try {
					const platformProjectService = platformData.platformProjectService;
					await platformProjectService.validate($projectData, $options);

					await $platformCommandHelper.addPlatforms(
						[`${platform}@${frameworkPackageData.version}`],
						$projectData,
						context.options.frameworkPath,
					);
				} catch (err) {
					error = `${error}${EOL}${err}`;
				}
			}
		} finally {
			$options.platformOverride = previousPlatformOverride;
		}
	}

	if (error) {
		$logger.error(error);
	}
}

async function installModule(
	context: CommandContext<typeof installCommandOptions>,
	moduleName: string,
): Promise<void> {
	const $projectData = context.injector.get(ProjectData);
	const $fs = context.injector.get<IFileSystem>("fs");
	const $packageManager =
		context.injector.get<INodePackageManager>("packageManager");

	const projectDir = $projectData.projectDir;

	const devPrefix = "nativescript-dev-";
	if (!$fs.exists(moduleName) && moduleName.indexOf(devPrefix) !== 0) {
		moduleName = devPrefix + moduleName;
	}

	await $packageManager.install(moduleName, projectDir, {
		"save-dev": true,
		disableNpmInstall: context.options.disableNpmInstall,
		frameworkPath: context.options.frameworkPath,
		ignoreScripts: context.options.ignoreScripts,
		path: context.options.path,
	});
}

export const installCommandDefinition = defineCommand({
	name: "install",
	description:
		"Installs all platforms and dependencies described in the project, or a single plugin.",
	options: installCommandOptions,
	params: [{ name: "moduleName" }],
	providers: [provideProject()],
	enableHooks: false,
	run(context): Promise<void> {
		return context.args[0]
			? installModule(context, context.args[0])
			: installProjectDependencies(context);
	},
});
