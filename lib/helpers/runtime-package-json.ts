import { PlatformTypes } from "../constants";

/** Config keys only the CLI and the bundlers read. */
const CLI_ONLY_KEYS = new Set([
	"main",
	"appPath",
	"appResourcesPath",
	"buildPath",
	"shared",
	"previewAppSchema",
	"overridePods",
	"projectName",
	"embed",
	"webpackConfigPath",
	"webpackPackageName",
	"bundlerConfigPath",
	"bundler",
	"nativeDependencies",
	"ignoredNativeDependencies",
	"cli",
	"hooks",
	"runtimeOptions",
]);

export const PLATFORM_KEYS = new Set(["ios", "android", "visionos", "tvos"]);

const CLI_ONLY_PLATFORM_KEYS = new Set([
	"id",
	"runtimePackageName",
	"SPMPackages",
	"NativeSource",
	"pluginBuildLocation",
	"discardUncaughtJsExceptions",
]);

type Runtime = "ios" | "android";

/**
 * Where each runtime reads a known runtime option in the app's package.json:
 * the top level, or its own section (`ios` or `android`). A runtime missing
 * from an entry doesn't read that option.
 */
const RUNTIME_OPTION_PLACES: Record<
	string,
	Partial<Record<Runtime, "top" | "section">>
> = {
	profiling: { ios: "top", android: "top" },
	uncaughtErrorPolicy: { ios: "top", android: "top" },
	security: { ios: "top", android: "top" },
	wrapperLifetime: { ios: "top", android: "top" },
	moduleHttpCache: { ios: "top", android: "top" },
	appSchemeOrigins: { ios: "top", android: "top" },
	disableSourceMapURLRewrite: { ios: "section", android: "section" },
	showErrorDisplay: { ios: "top" },
	jit: { ios: "section" },
	heapGrowth: { ios: "section" },
	enforceImportAttributes: { android: "top" },
	v8Flags: { android: "section" },
	codeCache: { android: "section" },
	profilerOutputDir: { android: "section" },
	gcThrottleTime: { android: "section" },
	memoryCheckInterval: { android: "section" },
	freeMemoryRatio: { android: "section" },
	handleTimeZoneChanges: { android: "section" },
	maxLogcatObjectSize: { android: "section" },
	forceLog: { android: "section" },
	enableLineBreakpoints: { android: "section" },
	enableMultithreadedJavascript: { android: "section" },
	interfaceProxies: { android: "section" },
	warnRuntimeGeneratedClasses: { android: "section" },
	moduleFetchConcurrency: { android: "section" },
};

/** Whether only the runtimes read a config key, wherever the config sets it. */
export function isRuntimeOption(key: string): boolean {
	return Object.prototype.hasOwnProperty.call(RUNTIME_OPTION_PLACES, key);
}

/** Runtime options configs set at the top level before `runtimeOptions`. */
const LEGACY_TOP_LEVEL_OPTIONS = new Set([
	"uncaughtErrorPolicy",
	"security",
	"wrapperLifetime",
	"moduleHttpCache",
	"appSchemeOrigins",
	"disableSourceMapURLRewrite",
	"showErrorDisplay",
	"enforceImportAttributes",
]);

export interface RuntimePackageJson {
	/** The app's package.json, without `name`, `main` and the runtime version. */
	data: Record<string, any>;
	/**
	 * Runtime options the config sets outside `runtimeOptions`, such as
	 * `android.v8Flags`.
	 */
	legacyOptions: string[];
}

/**
 * The app's package.json for `platform`: `runtimeOptions` placed where that
 * platform's runtime reads each option, and the platform's app id. Keys outside `runtimeOptions` are
 * still copied, except the ones only the CLI reads; `runtimeOptions` wins
 * over them, and the top-level `profiling` wins over both.
 */
export function getRuntimePackageJson(
	config: Record<string, any>,
	platform: string,
): RuntimePackageJson {
	const runtime: Runtime =
		platform === PlatformTypes.android ? "android" : "ios";
	const legacySection = config[runtime] ?? {};

	const data: Record<string, any> = {};
	// The Android runtime's build.gradle takes the app's namespace from here.
	const id = config[platform]?.id ?? config.id;
	if (id !== undefined) {
		data.id = id;
	}
	const section: Record<string, any> = {};
	const legacyOptions: string[] = [];

	for (const [key, value] of Object.entries(config)) {
		if (key === "id" || CLI_ONLY_KEYS.has(key) || PLATFORM_KEYS.has(key)) {
			continue;
		}
		data[key] = value;
		if (LEGACY_TOP_LEVEL_OPTIONS.has(key)) {
			legacyOptions.push(key);
		}
	}

	for (const [key, value] of Object.entries(legacySection)) {
		if (CLI_ONLY_PLATFORM_KEYS.has(key)) {
			continue;
		}
		section[key] = value;
		if (RUNTIME_OPTION_PLACES[key]?.[runtime] === "section") {
			legacyOptions.push(`${runtime}.${key}`);
		}
	}

	if (legacySection.discardUncaughtJsExceptions) {
		data.discardUncaughtJsExceptions =
			legacySection.discardUncaughtJsExceptions;
	}

	for (const [key, value] of Object.entries(config.runtimeOptions ?? {})) {
		const places = RUNTIME_OPTION_PLACES[key];
		const place = places ? places[runtime] : "top";
		if (place === "section") {
			section[key] = value;
		} else if (place === "top") {
			data[key] = value;
		}
	}

	if (config.profiling !== undefined) {
		data.profiling = config.profiling;
	}

	if (Object.keys(section).length) {
		data[runtime] = section;
	}

	return { data, legacyOptions };
}
