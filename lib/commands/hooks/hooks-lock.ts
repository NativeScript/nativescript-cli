import { defineCommand } from "../../common/define-command";
import { inject } from "../../common/di";
import { FileSystem } from "../../contracts/file-system";
import { Logger } from "../../contracts/logger";
import { ProjectData } from "../../contracts/project-data";
import {
	getHookHash,
	getHooksLockPath,
	LOCK_FILE_NAME,
	LockedPlugin,
} from "../../helpers/hooks-lock";
import { PluginWithHooks } from "../../helpers/plugin-hooks";
import { provideProject } from "../command-base";
import { getProjectPluginHooks, verifyHooksLock } from "./common";

function getLock(
	fs: FileSystem,
	logger: Logger,
	plugins: PluginWithHooks[],
): LockedPlugin[] {
	return plugins.map(({ name, hooks }) => ({
		name,
		hooks: hooks
			.filter(({ script, fullPath }) => {
				if (!fullPath) {
					logger.warn(
						`Warning: Failed to read script '${script}' for plugin '${name}'. Skipping this hook.`,
					);
				}
				return !!fullPath;
			})
			.map(({ type, script, fullPath }) => ({
				type,
				script,
				hash: getHookHash(fs, fullPath),
			})),
	}));
}

export const hooksLockCommandDefinition = defineCommand({
	name: "hooks|lock",
	description:
		"Records a hash of every plugin hook the project runs in its lock file.",
	params: "any",
	providers: [provideProject()],
	async run(context): Promise<void> {
		const fs = inject(FileSystem);
		const logger = inject(Logger);
		const { projectDir } = inject(ProjectData);

		const { enabled, automatic } = await getProjectPluginHooks(context);
		const plugins = [...enabled, ...automatic];
		if (!plugins.length) {
			logger.info("No plugins with hooks found.");
			return;
		}

		const lockPath = getHooksLockPath(projectDir);
		try {
			fs.writeFile(
				lockPath,
				JSON.stringify(getLock(fs, logger, plugins), null, 2),
				"utf8",
			);
		} catch (err) {
			context.fail(`❌ Failed to write ${LOCK_FILE_NAME}: ${err}`, {
				help: false,
			});
		}
		logger.info(`✅ ${LOCK_FILE_NAME} written to: ${lockPath}`);
	},
});

export const hooksVerifyCommandDefinition = defineCommand({
	name: "hooks|verify",
	description:
		"Checks every plugin hook the project runs against the hashes in its lock file.",
	params: "any",
	providers: [provideProject()],
	async run(context): Promise<void> {
		const logger = inject(Logger);
		const { projectDir } = inject(ProjectData);

		const { enabled, automatic } = await getProjectPluginHooks(context);
		const plugins = [...enabled, ...automatic];
		if (!plugins.length) {
			logger.info("No plugins with hooks found.");
			return;
		}

		verifyHooksLock(context, plugins, projectDir);
	},
});
