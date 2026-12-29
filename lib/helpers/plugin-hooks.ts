import * as path from "path";
import { resolvePackagePath } from "@rigor789/resolve-package-path";
import {
	CONFIG_FILE_NAME_DISPLAY,
	HOOKS_DIR_NAME,
	PACKAGE_JSON_FILE_NAME,
	SCOPED_TNS_CORE_MODULES,
} from "../constants";
import type { FileSystem } from "../contracts/file-system";
import type {
	HookConfig,
	NativeScriptConfig,
	PluginHooksConfig,
} from "../nativescript-config/types";

/** A hook a plugin publishes in the `nativescript.hooks` of its package.json. */
export interface PluginHook {
	type: string;
	script: string;
	/** Unset when the plugin doesn't have the script. */
	fullPath?: string;
	/** Unset when the script itself decides, as one in `hooks/` does. */
	inProcess?: boolean;
}

export interface PluginWithHooks {
	name: string;
	directory: string;
	hooks: PluginHook[];
}

/** What a `{ from }` entry of the config's `hooks` selects. */
export interface SelectedPluginHooks {
	/** Unset when the package isn't installed. */
	plugin?: PluginWithHooks;
	hooks: PluginHook[];
	/** The entry's `types` the plugin has no hook for. */
	unknownTypes: string[];
}

export type PluginHookSelection = Map<PluginHooksConfig, SelectedPluginHooks>;

/**
 * - `enabled`: an entry of the config's `hooks` selects it.
 * - `disabled`: an entry for its plugin leaves it out.
 * - `hooks-folder`: it has no entry, and runs from the file the plugin's
 *   install script wrote to `hooks/`.
 * - `undecided`: it has no entry, and doesn't run.
 */
export type PluginHookStatus =
	"enabled" | "disabled" | "hooks-folder" | "undecided";

export interface PluginHookState {
	plugin: PluginWithHooks;
	hook: PluginHook;
	status: PluginHookStatus;
}

type ConfigHook = HookConfig | PluginHooksConfig;

export type HooksSettings = Pick<NativeScriptConfig, "hooks" | "cli">;

export function isPluginHooksEntry(
	entry: ConfigHook,
): entry is PluginHooksConfig {
	return !!entry && "from" in entry;
}

export function isSameHookType(type: string, other: string): boolean {
	return type.toLowerCase() === other.toLowerCase();
}

function normalizeScript(script: string): string {
	return path.posix.normalize(script.replace(/\\/g, "/"));
}

function resolveScript(
	fs: FileSystem,
	directory: string,
	script: string,
): string | undefined {
	const scriptPath = path.join(directory, script);
	return [
		scriptPath,
		...[".js", ".cjs", ".mjs"].map((extension) => scriptPath + extension),
		path.join(scriptPath, "index.js"),
	].find((file) => fs.exists(file) && fs.getFsStats(file).isFile());
}

/** The package in `directory`, with no hooks when it publishes none. */
export function readPluginHooks(
	fs: FileSystem,
	directory: string,
): PluginWithHooks {
	const packageJson = fs.readJson(path.join(directory, PACKAGE_JSON_FILE_NAME));
	const published: any[] = Array.isArray(packageJson?.nativescript?.hooks)
		? packageJson.nativescript.hooks
		: [];

	return {
		name: packageJson?.name ?? path.basename(directory),
		directory,
		hooks: published
			.filter(
				(hook) =>
					typeof hook?.type === "string" && typeof hook?.script === "string",
			)
			.map(({ type, script, inject }): PluginHook => {
				const fullPath = resolveScript(fs, directory, script);
				const extension = path.extname(fullPath ?? script).toLowerCase();
				return {
					type,
					script,
					fullPath,
					// `inject` is how a plugin says its script exports the hook.
					inProcess:
						extension === ".mjs"
							? true
							: [".js", ".cjs"].includes(extension)
								? !!inject
								: undefined,
				};
			}),
	};
}

/** @param from A package name, or a path relative to `projectDir`. */
export function resolvePackage(
	fs: FileSystem,
	projectDir: string,
	from: string,
): string | undefined {
	const directory =
		from.startsWith(".") || path.isAbsolute(from)
			? path.resolve(projectDir, from)
			: resolvePackagePath(from, { paths: [projectDir] });
	return directory && fs.exists(path.join(directory, PACKAGE_JSON_FILE_NAME))
		? directory
		: undefined;
}

/**
 * The `from` that finds `plugin` from the project: its name, or its path when
 * the name finds nothing or another copy, as with a package used by path or a
 * dependency of a dependency.
 */
export function getPluginReference(
	fs: FileSystem,
	projectDir: string,
	{ name, directory }: PluginWithHooks,
): string {
	const resolved = resolvePackage(fs, projectDir, name);
	if (resolved && fs.realpath(resolved) === fs.realpath(directory)) {
		return name;
	}

	const relative = path.relative(projectDir, directory).replace(/\\/g, "/");
	return relative.startsWith(".") || path.isAbsolute(relative)
		? relative
		: `./${relative}`;
}

function validateEntry({ from, types }: PluginHooksConfig): void {
	if (typeof from !== "string" || !from) {
		throw new Error(
			`\`from\` in the hooks of the ${CONFIG_FILE_NAME_DISPLAY} must be a package name or path.`,
		);
	}
	if (
		types !== undefined &&
		(!Array.isArray(types) || types.some((type) => typeof type !== "string"))
	) {
		throw new Error(
			`\`types\` of ${from} in the hooks of the ${CONFIG_FILE_NAME_DISPLAY} must be a list of hook names.`,
		);
	}
}

/**
 * Resolves the `{ from }` entries of the config's `hooks`. Configs merged with
 * `mergeConfig` can hold several for one plugin: the last one counts, and the
 * others are left out of the result.
 */
export function selectPluginHooks(
	fs: FileSystem,
	projectDir: string,
	configHooks: ConfigHook[] = [],
): PluginHookSelection {
	const lastEntries = new Map<
		string,
		[PluginHooksConfig, SelectedPluginHooks]
	>();

	for (const entry of configHooks.filter(isPluginHooksEntry)) {
		validateEntry(entry);
		const { from, types } = entry;
		const directory = resolvePackage(fs, projectDir, from);
		const plugin = directory && readPluginHooks(fs, directory);
		const published = plugin ? plugin.hooks : [];

		lastEntries.set(plugin ? plugin.name : from, [
			entry,
			{
				plugin: plugin || undefined,
				hooks: published.filter(
					(hook) =>
						!types || types.some((type) => isSameHookType(type, hook.type)),
				),
				unknownTypes: plugin
					? (types ?? []).filter(
							(type) =>
								!published.some((hook) => isSameHookType(type, hook.type)),
						)
					: [],
			},
		]);
	}

	return new Map(lastEntries.values());
}

const GENERATED_FILES = [
	/^(?:module\.exports\s*=\s*)?require\((["'])(?<module>[^"']+)\1\);?$/,
	/^import (?<name>\w+) from (["'])(?<module>[^"']+)\2;?\s*export default \k<name>;?$/,
];

/**
 * The plugin script a file in `hooks/` runs, when the file is one that
 * `@nativescript/hook` writes from a plugin's install script.
 */
export function parseGeneratedHook(
	source: string,
): { packageName: string; script: string } | undefined {
	for (const pattern of GENERATED_FILES) {
		const specifier = source?.trim().match(pattern)?.groups.module;
		const [, packageName, script] =
			specifier?.match(/^((?:@[^/]+\/)?[^./@][^/]*)\/(.+)$/) ?? [];
		if (packageName) {
			return { packageName, script: normalizeScript(script) };
		}
	}

	return undefined;
}

/** Whether an entry of the config's `hooks` decides on a generated file. */
export function hasEntryFor(
	selection: PluginHookSelection,
	generated: { packageName: string; script: string },
): boolean {
	return [...selection].some(([{ from }, { plugin }]) =>
		plugin
			? plugin.name === generated.packageName &&
				plugin.hooks.some(
					({ script }) => normalizeScript(script) === generated.script,
				)
			: from === generated.packageName,
	);
}

function hasGeneratedHook(
	fs: FileSystem,
	projectDir: string,
	plugin: PluginWithHooks,
	hook: PluginHook,
): boolean {
	const directory = path.join(projectDir, HOOKS_DIR_NAME, hook.type);
	if (!fs.exists(directory) || !fs.getFsStats(directory).isDirectory()) {
		return false;
	}

	return fs
		.readDirectory(directory)
		.map((file) => path.join(directory, file))
		.filter((file) => fs.getFsStats(file).isFile())
		.map((file) => parseGeneratedHook(fs.readText(file)))
		.some(
			(generated) =>
				generated?.packageName === plugin.name &&
				generated.script === normalizeScript(hook.script),
		);
}

/** What happens with each hook of `plugins`. */
export function getPluginHookStates(
	fs: FileSystem,
	projectDir: string,
	plugins: PluginWithHooks[],
	config: HooksSettings = {},
): PluginHookState[] {
	const selection = [
		...selectPluginHooks(fs, projectDir, config.hooks).values(),
	];
	const usesHooksFolder = config.cli?.autoHooks !== false;

	const getStatus = (
		plugin: PluginWithHooks,
		hook: PluginHook,
	): PluginHookStatus => {
		const selected = selection.find(
			(candidate) => candidate.plugin?.name === plugin.name,
		);
		if (selected) {
			return selected.hooks.some(({ type }) => isSameHookType(type, hook.type))
				? "enabled"
				: "disabled";
		}

		return usesHooksFolder && hasGeneratedHook(fs, projectDir, plugin, hook)
			? "hooks-folder"
			: "undecided";
	};

	return plugins.flatMap((plugin) =>
		plugin.hooks.map((hook) => ({
			plugin,
			hook,
			status: getStatus(plugin, hook),
		})),
	);
}

/**
 * The plugins with hooks among `packaged`, the packages whose native code goes
 * into the app, and the ones the app's package.json lists. With `upwards`, also
 * the ones listed by each package.json above it, such as a monorepo's root.
 */
export function findPluginsWithHooks(
	fs: FileSystem,
	projectDir: string,
	packaged: { directory: string }[],
	options: { upwards?: boolean } = {},
): PluginWithHooks[] {
	const directories = new Set(packaged.map(({ directory }) => directory));
	const addListed = (from: string): void => {
		const packageJsonPath = path.join(from, PACKAGE_JSON_FILE_NAME);
		if (fs.exists(packageJsonPath)) {
			const { dependencies, devDependencies } = fs.readJson(packageJsonPath);
			for (const name of Object.keys({ ...dependencies, ...devDependencies })) {
				const directory = resolvePackage(fs, from, name);
				if (directory) {
					directories.add(directory);
				}
			}
		}

		const parent = path.dirname(from);
		if (options.upwards && parent !== from) {
			addListed(parent);
		}
	};
	addListed(projectDir);

	const plugins = new Map<string, PluginWithHooks>();
	for (const directory of directories) {
		const plugin = readPluginHooks(fs, directory);
		if (plugin.hooks.length && !plugins.has(plugin.name)) {
			plugins.set(plugin.name, plugin);
		}
	}
	return [...plugins.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The `{ from }` entries of packages that aren't installed. */
export function getMissingPlugins(selection: PluginHookSelection): string[] {
	return [...selection]
		.filter(([, { plugin }]) => !plugin)
		.map(([{ from }]) => from);
}

export function getMissingPluginsMessage(missing: string[]): string {
	return `Could not find ${missing.join(", ")}, listed in hooks in the ${CONFIG_FILE_NAME_DISPLAY}. Install what is missing or take it off the list.`;
}

/** What the user should know about the plugin hooks before a build. */
export function getPluginHookWarnings(
	fs: FileSystem,
	projectDir: string,
	packaged: { directory: string }[],
	config: HooksSettings = {},
): string[] {
	const warnings: string[] = [];
	for (const [{ from, types }, { plugin, unknownTypes }] of selectPluginHooks(
		fs,
		projectDir,
		config.hooks,
	)) {
		const listed = `listed in hooks in the ${CONFIG_FILE_NAME_DISPLAY}`;
		if (plugin && !plugin.hooks.length && (!types || types.length)) {
			warnings.push(`${from}, ${listed}, has no hooks.`);
		} else if (unknownTypes.length) {
			const published = plugin.hooks.map(({ type }) => type).join(", ");
			warnings.push(
				`${from} has no ${unknownTypes.join(" or ")} hook, ${listed}. It has: ${published}.`,
			);
		}
	}

	const undecided = new Map<string, string[]>();
	for (const { plugin, hook, status } of getPluginHookStates(
		fs,
		projectDir,
		findPluginsWithHooks(fs, projectDir, packaged),
		config,
	)) {
		// Core's hook only rejects versions of the CLI and webpack that are too old
		// to get here.
		const isRedundant =
			plugin.name === SCOPED_TNS_CORE_MODULES &&
			hook.type === "before-checkForChanges";
		if (status === "undecided" && !isRedundant) {
			const from = getPluginReference(fs, projectDir, plugin);
			undecided.set(from, [...(undecided.get(from) ?? []), hook.type]);
		}
	}
	if (undecided.size) {
		const plugins = [...undecided].map(
			([from, types]) => `  ${from}: ${types.join(", ")}`,
		);
		warnings.push(
			`These plugins have hooks that don't run:\n${plugins.join("\n")}\nRun \`ns hooks add\` to choose the ones to run. To leave out a plugin's, add { from: '<plugin>', types: [] } to hooks in the ${CONFIG_FILE_NAME_DISPLAY}.`,
		);
	}

	return warnings;
}
