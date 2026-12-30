import { CommandContext, defineCommand } from "../../common/define-command";
import { inject } from "../../common/di";
import { isInteractive } from "../../common/helpers";
import { CONFIG_FILE_NAME_DISPLAY } from "../../constants";
import { FileSystem } from "../../contracts/file-system";
import { Logger } from "../../contracts/logger";
import { ProjectData } from "../../contracts/project-data";
import { Prompter } from "../../contracts/prompter";
import { IProjectConfigService } from "../../definitions/project";
import {
	getPluginReference,
	isSameHookType,
	PluginHook,
	PluginWithHooks,
	readPluginHooks,
	resolvePackage,
	selectPluginHooks,
} from "../../helpers/plugin-hooks";
import type { PluginHooksConfig } from "../../nativescript-config/types";
import { provideProject } from "../command-base";
import { findPluginHookStates } from "./common";

interface HooksToAdd {
	from: string;
	plugin: PluginWithHooks;
	hooks: PluginHook[];
}

function getEntry({
	from,
	plugin,
	hooks,
}: HooksToAdd): Pick<PluginHooksConfig, "from" | "types"> {
	return hooks.length === plugin.hooks.length
		? { from }
		: { from, types: [...new Set(hooks.map(({ type }) => type))] };
}

function getNamedPlugins(context: CommandContext): HooksToAdd[] {
	const fs = inject(FileSystem);
	const { projectDir, nsConfig } = inject(ProjectData);
	const selected = [
		...selectPluginHooks(fs, projectDir, nsConfig?.hooks).values(),
	];

	return [...new Set(context.args)].map((from) => {
		const directory = resolvePackage(fs, projectDir, from);
		if (!directory) {
			context.fail(`${from} is not installed.`, { help: false });
		}

		const plugin = readPluginHooks(fs, directory);
		if (!plugin.hooks.length) {
			context.fail(`${from} has no hooks.`, { help: false });
		}
		if (selected.some((other) => other.plugin?.name === plugin.name)) {
			context.fail(
				`${plugin.name} is already in hooks in the ${CONFIG_FILE_NAME_DISPLAY}. Change its types there.`,
				{ help: false },
			);
		}

		return { from, plugin, hooks: plugin.hooks };
	});
}

async function promptForPlugins(
	context: CommandContext,
): Promise<HooksToAdd[]> {
	const fs = inject(FileSystem);
	const logger = inject(Logger);
	const prompter = inject(Prompter);
	const { projectDir } = inject(ProjectData);

	// An entry selects hooks by type, so scripts of the same type go together.
	const candidates: { plugin: PluginWithHooks; hooks: PluginHook[] }[] = [];
	for (const { plugin, hook, status } of findPluginHookStates()) {
		if (status !== "undecided" && status !== "hooks-folder") {
			continue;
		}
		const sameType = candidates.find(
			(candidate) =>
				candidate.plugin === plugin &&
				isSameHookType(candidate.hooks[0].type, hook.type),
		);
		if (sameType) {
			sameType.hooks.push(hook);
		} else {
			candidates.push({ plugin, hooks: [hook] });
		}
	}
	if (!candidates.length) {
		logger.info("There are no more plugin hooks to add.");
		return [];
	}
	if (!isInteractive()) {
		context.fail("Name the plugins to add the hooks of.");
	}

	const chosen = (await prompter.promptForChoice(
		"Choose the hooks to run",
		candidates.map(({ plugin, hooks }, index) => ({
			title: `${plugin.name}: ${hooks[0].type} (${hooks.map(({ script }) => script).join(", ")})`,
			value: `${index}`,
		})),
		true,
	)) as unknown as string[];

	const plugins = new Map<string, HooksToAdd>();
	for (const index of chosen) {
		const { plugin, hooks } = candidates[Number(index)];
		const others = plugins.get(plugin.name)?.hooks ?? [];
		plugins.set(plugin.name, {
			from: getPluginReference(fs, projectDir, plugin),
			plugin,
			hooks: [...others, ...hooks],
		});
	}
	return [...plugins.values()];
}

export const hooksAddCommandDefinition = defineCommand({
	name: "hooks|add",
	description: "Adds the hooks of plugins to the ones the project runs.",
	params: "any",
	providers: [provideProject()],
	async run(context): Promise<void> {
		const logger = inject(Logger);
		const projectConfigService = inject<IProjectConfigService>(
			"projectConfigService",
		);

		const plugins = context.args.length
			? getNamedPlugins(context)
			: await promptForPlugins(context);
		if (!plugins.length) {
			return;
		}

		const entries = plugins.map(getEntry);
		if (!(await projectConfigService.addToArray("hooks", entries))) {
			const lines = entries.map((entry) => `  ${JSON.stringify(entry)},`);
			context.fail(
				`The ${CONFIG_FILE_NAME_DISPLAY} can't be edited automatically. Add this to its hooks:\n${lines.join("\n")}`,
				{ help: false },
			);
		}

		logger.info(`Added to hooks in the ${CONFIG_FILE_NAME_DISPLAY}:`);
		for (const { plugin, hooks } of plugins) {
			for (const { type, script, fullPath } of hooks) {
				logger.info(`  ${plugin.name}: ${type} (${fullPath ?? script})`);
			}
		}
	},
});
