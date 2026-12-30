import { color } from "../../color";
import { CommandContext, defineCommand } from "../../common/define-command";
import { inject } from "../../common/di";
import { createTable } from "../../common/helpers";
import { CONFIG_FILE_NAME_DISPLAY, HOOKS_DIR_NAME } from "../../constants";
import { FileSystem } from "../../contracts/file-system";
import { Logger } from "../../contracts/logger";
import { ProjectData } from "../../contracts/project-data";
import { readHooksLock } from "../../helpers/hooks-lock";
import {
	getMissingPlugins,
	getMissingPluginsMessage,
	PluginHookStatus,
	selectPluginHooks,
} from "../../helpers/plugin-hooks";
import { provideProject } from "../command-base";
import {
	findPluginHookStates,
	getProjectPluginHooks,
	verifyHooksLock,
} from "./common";
import nsHooks = require("@nativescript/hook");

const STATUS_TEXT: Record<PluginHookStatus, string> = {
	enabled: "enabled",
	disabled: "disabled",
	"hooks-folder": `runs from ${HOOKS_DIR_NAME}/`,
	undecided: "doesn't run",
};

function listHooks(): void {
	const logger = inject(Logger);
	const fs = inject(FileSystem);
	const { projectDir, nsConfig } = inject(ProjectData);

	const missing = getMissingPlugins(
		selectPluginHooks(fs, projectDir, nsConfig?.hooks),
	);
	if (missing.length) {
		logger.warn(getMissingPluginsMessage(missing));
	}

	const states = findPluginHookStates();
	if (!states.length) {
		logger.info("No plugins with hooks found.");
		return;
	}

	logger.info("Hooks:");
	logger.info(
		createTable(
			["Plugin", "HookName", "HookPath", "Status"],
			states.map(({ plugin, hook, status }) => [
				plugin.name,
				hook.type,
				hook.script,
				STATUS_TEXT[status],
			]),
		).toString(),
	);
	if (states.some(({ status }) => status === "undecided")) {
		logger.info(
			`Run ${color.cyan("ns hooks add")} to choose the hooks to run. A plugin declared above the project, such as at the root of a monorepo, may belong to another app.`,
		);
	}
}

/** `@nativescript/hook` looks for the app there before the plugin's parents. */
function withInstallDirectory(projectDir: string, action: () => void): void {
	const previous = process.env.INIT_CWD;
	process.env.INIT_CWD = projectDir;
	try {
		action();
	} finally {
		if (previous === undefined) {
			delete process.env.INIT_CWD;
		} else {
			process.env.INIT_CWD = previous;
		}
	}
}

async function installHooks(context: CommandContext): Promise<void> {
	const fs = inject(FileSystem);
	const logger = inject(Logger);
	const { projectDir, nsConfig } = inject(ProjectData);

	if (nsConfig?.cli?.autoHooks === false) {
		logger.warn(
			`Nothing to install: cli.autoHooks is false in the ${CONFIG_FILE_NAME_DISPLAY}, so the files in ${HOOKS_DIR_NAME}/ don't run. Use \`ns hooks add\` to choose the hooks to run.`,
		);
		return;
	}

	const { enabled, automatic } = await getProjectPluginHooks(context);
	if (readHooksLock(fs, projectDir)) {
		verifyHooksLock(context, [...enabled, ...automatic], projectDir);
	}
	if (!automatic.length) {
		logger.info("No hooks to install.");
		return;
	}

	withInstallDirectory(projectDir, () => {
		for (const { directory } of automatic) {
			nsHooks(directory).postinstall();
		}
	});
	logger.info(
		`Installed the hooks of ${automatic.map(({ name }) => name).join(", ")}.`,
	);
}

function canExecuteHooksCommand(context: CommandContext): boolean {
	if (context.args.length > 0 && context.args[0] !== "list") {
		context.fail(
			`Invalid argument ${context.args[0]}. Supported argument is "list".`,
		);
	}
	return true;
}

export const hooksInstallCommandDefinition = defineCommand({
	name: "hooks|install",
	description: "Runs the postinstall hook of every installed plugin.",
	params: "any",
	providers: [provideProject()],
	canExecute: canExecuteHooksCommand,
	async run(context): Promise<void> {
		if (context.args[0] === "list") {
			listHooks();
		} else {
			await installHooks(context);
		}
	},
});

export const hooksListCommandDefinition = defineCommand({
	name: "hooks|*list",
	description: "Lists the hooks of the plugins, and whether they run.",
	params: "any",
	providers: [provideProject()],
	// The name accepts "list" as its only argument, and lists either way.
	canExecute: canExecuteHooksCommand,
	run(): void {
		listHooks();
	},
});
