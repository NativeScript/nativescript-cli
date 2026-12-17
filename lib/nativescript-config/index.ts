import * as fs from "fs";
import * as path from "path";
import type { NativeScriptConfig } from "./types";

export type * from "./types";

/**
 * What a `nativescript.config` callback is called with: the invocation the
 * config is being read for.
 */
export interface ConfigEnv {
	/**
	 * The `ns` command being run, words separated by spaces: `"run"`,
	 * `"build"`, `"config set"`. Undefined when the config is read outside a
	 * command, such as by a tool calling `loadConfig()` on its own.
	 */
	command?: string;
	/**
	 * The target platform in lower case. Undefined when the invocation doesn't
	 * target a single platform, such as `ns run` with no platform, `ns clean`
	 * or `ns config get` without `--platform`. Only `runtimeOptions` is always
	 * evaluated for a platform: when the CLI prepares one, and in the bundler
	 * process. Other keys can be read with no platform, so they should not
	 * depend on it; the per-platform ones belong under `ios`, `android`, ....
	 */
	platform?: string;
	/** True for release builds (`--release`). */
	release: boolean;
	/** The `--env.*` values. */
	env: Record<string, any>;
	/** Absolute path of the project directory. */
	projectDir: string;
}

export type ConfigFn<T = NativeScriptConfig> = (env: ConfigEnv) => T;
export type ConfigExport<T = NativeScriptConfig> = T | ConfigFn<T>;

/**
 * Holds the serialized {@link ConfigEnv} of the invocation that started this
 * process, so a tool the CLI spawns (a bundler, a hook) reads the config the
 * way the CLI does.
 */
export const CONFIG_ENV_VARIABLE = "NATIVESCRIPT_CONFIG_ENV";

/** Names the config file to read instead of `nativescript.config`. */
export const CONFIG_NAME_VARIABLE = "NATIVESCRIPT_CONFIG_NAME";

export const CONFIG_FILE_NAMES = [
	"nativescript.config.ts",
	"nativescript.config.js",
];

/**
 * Typing helper for `nativescript.config.ts`. Takes the config, or a function
 * returning it for the current invocation.
 *
 * ```ts
 * import { defineConfig, mergeConfig } from 'nativescript';
 * import { someConfig } from 'some-plugin/config';
 *
 * export default defineConfig((env) =>
 *   mergeConfig({ id: 'org.example.app', appPath: 'src' }, someConfig(env)),
 * );
 * ```
 */
export function defineConfig(config: NativeScriptConfig): NativeScriptConfig;
export function defineConfig(config: ConfigFn): ConfigFn;
export function defineConfig(config: ConfigExport): ConfigExport {
	return config;
}

function isPlainObject(value: unknown): value is Record<string, any> {
	if (value === null || typeof value !== "object") {
		return false;
	}
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/**
 * Deep-merges two configs into a new object. Objects merge key by key, arrays
 * are concatenated, any other value in `overrides` replaces the one in
 * `defaults`, and `null` or `undefined` in `overrides` is ignored.
 */
export function mergeConfig<
	A extends Record<string, any> = NativeScriptConfig,
	B extends Record<string, any> = A,
>(defaults: A, overrides: B): A & B {
	if (typeof defaults === "function" || typeof overrides === "function") {
		throw new Error(
			"mergeConfig takes config objects, not callbacks. Call the callback with the env first.",
		);
	}

	const merged: Record<string, any> = { ...defaults };
	for (const key of Object.keys(overrides ?? {})) {
		const value = overrides[key];
		if (value === null || value === undefined) {
			continue;
		}

		const existing = merged[key];
		if (Array.isArray(existing) || Array.isArray(value)) {
			merged[key] = [
				...(Array.isArray(existing)
					? existing
					: existing == null
						? []
						: [existing]),
				...(Array.isArray(value) ? value : [value]),
			];
		} else if (isPlainObject(existing) && isPlainObject(value)) {
			merged[key] = mergeConfig(existing, value);
		} else {
			merged[key] = value;
		}
	}

	return merged as A & B;
}

/**
 * Turns what a config file exports into the config for `env`.
 */
export function resolveConfigExport(
	exported: ConfigExport | undefined,
	env: ConfigEnv,
): NativeScriptConfig | undefined {
	if (typeof exported !== "function") {
		return exported;
	}

	const config = withOwnModule(() => exported(env));
	// readConfig is synchronous everywhere in the CLI, so a promise could only
	// be passed along unresolved.
	if (config && typeof (config as any).then === "function") {
		throw new Error(
			"The nativescript.config callback returned a promise; it must return the config synchronously.",
		);
	}

	return config;
}

/**
 * The {@link ConfigEnv} handed down by the invocation that started this
 * process, if any.
 */
export function getInheritedConfigEnv(): Partial<ConfigEnv> | undefined {
	const serialized = process.env[CONFIG_ENV_VARIABLE];
	if (!serialized) {
		return undefined;
	}

	try {
		return JSON.parse(serialized);
	} catch {
		return undefined;
	}
}

/**
 * The config the CLI reads for `projectDir`. Must pick the same file as
 * `ProjectConfigService.detectProjectConfigs`: `NATIVESCRIPT_CONFIG_NAME`
 * names another one, `"false"` stands for the default, and a `.ts` file wins
 * over a `.js` one whichever names they have.
 */
export function findConfigFile(projectDir: string): string | undefined {
	const configName = process.env[CONFIG_NAME_VARIABLE];
	const names =
		configName && configName !== "false"
			? [".ts", ".js"].flatMap((extension) => [
					configName.endsWith(extension)
						? configName
						: `${configName}${extension}`,
					`nativescript.config${extension}`,
				])
			: CONFIG_FILE_NAMES;

	return names
		.map((name) => path.resolve(projectDir, name))
		.find((file) => fs.existsSync(file));
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const Module: any = require("module");

/**
 * Runs `action` with every `require("nativescript")` answered by this module:
 * a config, or a package it uses, must not load, and boot, a second copy of
 * the CLI.
 */
function withOwnModule<T>(action: () => T): T {
	const originalLoad = Module._load;
	const self = module.exports;
	Module._load = function (request: string, ...rest: any[]) {
		if (request === "nativescript") {
			return self;
		}
		return originalLoad.call(this, request, ...rest);
	};

	try {
		return action();
	} finally {
		Module._load = originalLoad;
	}
}

/**
 * Evaluates a `nativescript.config.(ts|js)` file and returns what it exports,
 * without resolving a callback.
 *
 * Bare imports resolve from the config's own directory, so configs shipped
 * by the project's packages are found.
 */
export function evaluateConfigFile(
	filePath: string,
	source: string = fs.readFileSync(filePath, "utf8"),
): ConfigExport | undefined {
	let code = source;
	if (filePath.endsWith(".ts")) {
		const ts: typeof import("typescript") = require("typescript");
		code = ts.transpileModule(source, {
			compilerOptions: {
				module: ts.ModuleKind.CommonJS,
				esModuleInterop: true,
			},
			fileName: filePath,
		}).outputText;
	}

	const configModule = new Module(filePath, module);
	configModule.filename = filePath;
	configModule.paths = [
		...Module._nodeModulePaths(path.dirname(filePath)),
		...module.paths,
	];

	withOwnModule(() => configModule._compile(code, filePath));

	const exported = configModule.exports;
	return exported && exported.__esModule && "default" in exported
		? exported.default
		: (exported?.default ?? exported);
}

export interface LoadConfigOptions {
	/** Defaults to the current directory. */
	projectDir?: string;
	/** A config file to read instead of the project's `nativescript.config`. */
	configFile?: string;
	/**
	 * What to call a config callback with. Unset fields come from the `ns`
	 * invocation that started this process, when there is one.
	 */
	env?: Partial<ConfigEnv>;
}

/**
 * Reads a project's `nativescript.config` the way the CLI does. Tools that
 * need the config load it through here rather than evaluating the file
 * themselves, because the file may export a callback.
 */
export function loadConfig(
	options: LoadConfigOptions = {},
): NativeScriptConfig | undefined {
	const projectDir = path.resolve(options.projectDir ?? process.cwd());
	const configFile = options.configFile
		? path.resolve(projectDir, options.configFile)
		: findConfigFile(projectDir);

	if (!configFile || !fs.existsSync(configFile)) {
		return undefined;
	}

	const env: ConfigEnv = {
		release: false,
		env: {},
		...getInheritedConfigEnv(),
		...options.env,
		projectDir,
	};

	return resolveConfigExport(evaluateConfigFile(configFile), env);
}
