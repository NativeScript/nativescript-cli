import { IMigrateController } from "../definitions/migrate";
import {
	booleanOption,
	Command,
	CommandOptionsSchema,
	stringOption,
} from "../common/define-command";
import { inject } from "../common/di";
import { ProjectData } from "../contracts/project-data";
import { CONFIG_FILE_NAME_DISPLAY } from "../constants";
import { provideProject } from "./command-base";

export const SHOULD_MIGRATE_PROJECT_MESSAGE =
	'This project is not compatible with the current NativeScript version and cannot be updated. Use "ns migrate" to make your project compatible.';
export const PROJECT_UP_TO_DATE_MESSAGE = "This project is up to date.";

const updateCommandOptions = {
	markingMode: booleanOption(),
	frameworkPath: stringOption(),
	defineConfig: booleanOption(),
} satisfies CommandOptionsSchema;

export class UpdateCommand extends Command({
	name: "update",
	description:
		"Updates the project with the latest versions of its NativeScript dependencies.",
	options: updateCommandOptions,
	params: "any",
	providers: [provideProject()],
}) {
	private $devicePlatformsConstants = inject<Mobile.IDevicePlatformsConstants>(
		"devicePlatformsConstants",
	);
	private $updateController = inject<IUpdateController>("updateController");
	private $migrateController = inject<IMigrateController>("migrateController");
	private $logger = inject<ILogger>("logger");
	private $projectData = inject(ProjectData);
	private $markingModeService =
		inject<IMarkingModeService>("markingModeService");

	public async canExecute(): Promise<boolean> {
		const shouldMigrate = await this.$migrateController.shouldMigrate({
			projectDir: this.$projectData.projectDir,
			platforms: [
				this.$devicePlatformsConstants.Android,
				this.$devicePlatformsConstants.iOS,
			],
			loose: true,
		});

		if (shouldMigrate) {
			this.context.fail(SHOULD_MIGRATE_PROJECT_MESSAGE, { help: false });
		}

		return this.args.length < 2 && this.$projectData.projectDir !== "";
	}

	public async run(): Promise<void> {
		if (this.options.markingMode) {
			// ns update --markingMode
			await this.$markingModeService.handleMarkingModeFullDeprecation({
				projectDir: this.$projectData.projectDir,
				forceSwitch: true,
			});
			return;
		}

		if (
			!(await this.$updateController.shouldUpdate({
				projectDir: this.$projectData.projectDir,
				version: this.args[0],
			}))
		) {
			if (
				await this.$updateController.updateConfig(
					this.$projectData.projectDir,
					this.options.defineConfig,
				)
			) {
				this.$logger.info(
					`${CONFIG_FILE_NAME_DISPLAY} now uses defineConfig from the CLI.`,
				);
			}
			this.$logger.printMarkdown(`__${PROJECT_UP_TO_DATE_MESSAGE}__`);
			return;
		}

		await this.$updateController.update({
			projectDir: this.$projectData.projectDir,
			version: this.args[0],
			frameworkPath: this.options.frameworkPath,
			defineConfig: this.options.defineConfig,
		});
	}
}
