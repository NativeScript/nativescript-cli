import { inject } from "../../common/di";
import { CommandContext } from "../../common/define-command";
import { NodeModulesDependenciesBuilder } from "../../contracts/internal/node-modules-dependencies-builder";
import { FileSystem } from "../../contracts/file-system";
import { Logger } from "../../contracts/logger";
import { ProjectData } from "../../contracts/project-data";
import { IPluginsService } from "../../definitions/plugins";
import {
	checkLockedHook,
	getHooksLockPath,
	LOCK_FILE_NAME,
	LockedPlugin,
	readHooksLock,
} from "../../helpers/hooks-lock";
import {
	findPluginsWithHooks,
	getMissingPlugins,
	getMissingPluginsMessage,
	getPluginHookStates,
	PluginHookState,
	PluginWithHooks,
	readPluginHooks,
	selectPluginHooks,
} from "../../helpers/plugin-hooks";

/**
 * The hooks of the plugins the config's `hooks` lists, of the ones the app uses,
 * and of the ones a package.json above it lists. Installs nothing.
 */
export function findPluginHookStates(): PluginHookState[] {
	const fs = inject(FileSystem);
	const { projectDir, ignoredDependencies, nsConfig } = inject(ProjectData);
	const packaged = inject(
		NodeModulesDependenciesBuilder,
	).getProductionDependencies(
		projectDir,
		ignoredDependencies,
		nsConfig?.nativeDependencies,
	);

	const listed = [
		...selectPluginHooks(fs, projectDir, nsConfig?.hooks).values(),
	]
		.map(({ plugin }) => plugin)
		.filter(Boolean);

	return getPluginHookStates(
		fs,
		projectDir,
		findPluginsWithHooks(fs, projectDir, [...listed, ...packaged], {
			upwards: true,
		}),
		nsConfig,
	);
}

export interface ProjectPluginHooks {
	/** The hooks the config's `hooks` enables. */
	enabled: PluginWithHooks[];
	/**
	 * The plugins in the project's `dependencies` that have no entry there, and
	 * so can run from the `hooks` folder. Empty when the project doesn't use it.
	 */
	automatic: PluginWithHooks[];
}

export async function getProjectPluginHooks(
	context: CommandContext<any>,
): Promise<ProjectPluginHooks> {
	const fs = inject(FileSystem);
	const projectData = inject(ProjectData);
	const pluginsService = inject<IPluginsService>("pluginsService");
	const { projectDir, nsConfig } = projectData;

	const installed =
		nsConfig?.cli?.autoHooks === false
			? []
			: await pluginsService.getAllInstalledPlugins(projectData);

	const selection = selectPluginHooks(fs, projectDir, nsConfig?.hooks);
	const missing = getMissingPlugins(selection);
	if (missing.length) {
		context.fail(getMissingPluginsMessage(missing), { help: false });
	}

	const selected = [...selection.values()];
	return {
		enabled: selected
			.map(({ plugin, hooks }) => ({ ...plugin, hooks }))
			.filter(({ hooks }) => hooks.length),
		automatic: installed
			.map(({ fullPath }) => readPluginHooks(fs, fullPath))
			.filter(
				({ name, hooks }) =>
					hooks.length && !selected.some(({ plugin }) => plugin.name === name),
			),
	};
}

/** Fails the command when a hook of `plugins` isn't the one in the lock file. */
export function verifyHooksLock(
	context: CommandContext<any>,
	plugins: PluginWithHooks[],
	projectDir: string,
): void {
	const fs = context.injector.get(FileSystem);
	const logger = context.injector.get(Logger);

	let lock: LockedPlugin[];
	try {
		lock = readHooksLock(fs, projectDir);
	} catch (err) {
		context.fail(`❌ ${err.message}`, { help: false });
	}
	if (!lock) {
		context.fail(
			`❌ There is no ${LOCK_FILE_NAME} at ${getHooksLockPath(projectDir)}. Run \`ns hooks lock\` to create it.`,
			{ help: false },
		);
	}

	let isValid = true;
	for (const plugin of plugins) {
		for (const hook of plugin.hooks) {
			const where = `'${hook.script}' (${hook.type} in ${plugin.name})`;
			let problem: string;
			if (!hook.fullPath) {
				problem = `Cannot find the script ${where}`;
			} else {
				const state = checkLockedHook(fs, lock, plugin.name, hook);
				problem =
					state === "changed"
						? `Hash mismatch for ${where}`
						: state === "unlisted"
							? `Missing ${where} in ${LOCK_FILE_NAME}`
							: undefined;
			}

			if (problem) {
				logger.error(`❌ ${problem}`);
				isValid = false;
			}
		}
	}

	if (!isValid) {
		context.fail("❌ One or more hooks failed verification.", { help: false });
	}
	logger.info("✅ All hooks verified successfully. No issues found.");
}
