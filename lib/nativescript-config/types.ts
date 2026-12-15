/**
 * The shape of `nativescript.config.(ts|js)`.
 *
 * Every type here is an interface so plugins and runtimes can declare the keys
 * they read:
 *
 * ```ts
 * declare module 'nativescript' {
 *   interface NativeScriptConfig {
 *     myPlugin?: { apiKey?: string };
 *   }
 *   interface AndroidConfig {
 *     myRuntimeFlag?: boolean;
 *   }
 * }
 * ```
 */
export interface NativeScriptConfig {
	/**
	 * App's bundle id. Used for both iOS and Android unless a platform sets
	 * its own.
	 */
	id?: string;
	/** App's main entry file. Overrides the value set in package.json. */
	main?: string;
	/** Path to the app source directory, often `src` or `app`. */
	appPath?: string;
	/** Path to App_Resources, at the root or inside the app directory. */
	appResourcesPath?: string;
	/**
	 * Where the native projects are generated, relative to the project root.
	 * Defaults to `platforms`.
	 */
	buildPath?: string;
	shared?: boolean;
	previewAppSchema?: string;
	/** Podfile whose pods replace those plugins declare. */
	overridePods?: string;
	/**
	 * Name of the generated native project (`platforms/<platform>/<name>`).
	 * Defaults to the basename of the project directory.
	 */
	projectName?: string;
	/** For embedding into existing platform host projects. */
	embed?: EmbedConfig;
	/** @deprecated Use `bundlerConfigPath`. */
	webpackConfigPath?: string;
	/**
	 * Bundler config path, such as `vite.config.ts` or `webpack.config.js`.
	 * Defaults to `webpack.config.js`.
	 */
	bundlerConfigPath?: string;
	/** Bundler to use. Defaults to `webpack`. */
	bundler?: BundlerType;
	/** Log script loading at runtime. */
	logScriptLoading?: boolean;
	/** Show a visual error display when an uncaught JS exception occurs. */
	showErrorDisplay?: boolean;
	/**
	 * What the runtime does with uncaught JS errors and unhandled promise
	 * rejections no listener handled. Defaults to `'report'`: the app keeps
	 * running. Requires runtime 9.1+, and is read from the top level only.
	 */
	uncaughtErrorPolicy?: UncaughtErrorPolicy;
	/**
	 * @deprecated Since runtime 9.1 uncaught errors no longer crash the app
	 * by default. Remove it, or use `uncaughtErrorPolicy`.
	 */
	discardUncaughtJsExceptions?: boolean;
	/** iOS specific configuration, including iOS runtime flags. */
	ios?: IOSConfig;
	/** visionOS specific configuration. */
	visionos?: VisionOSConfig;
	/** tvOS specific configuration. */
	tvos?: TvOSConfig;
	/** Android specific configuration, including Android runtime flags. */
	android?: AndroidConfig;
	/** Enable profiling. Usually `timeline` when profiling. */
	profiling?: ProfilingMode;
	/** The CSS parser to use. Defaults to `css-tree`. */
	cssParser?: "rework" | "nativescript" | "css-tree";
	/**
	 * npm packages whose native dependencies the CLI leaves out of the
	 * build.
	 */
	ignoredNativeDependencies?: string[];
	/** CLI settings for this project. */
	cli?: CLIConfig;
	/** Hooks to run for this project. */
	hooks?: HookConfig[];
	/** Security settings. */
	security?: SecurityConfig;
}

export type BundlerType = "webpack" | "rspack" | "vite";

export type ProfilingMode = "counters" | "timeline" | "lifecycle";

/**
 * - `'report'`: log the error, fire `Application.uncaughtErrorEvent` and keep
 *   the app running.
 * - `'throw'`: after reporting, rethrow the error natively. The app
 *   terminates only if nothing catches it.
 */
export type UncaughtErrorPolicy = "report" | "throw";

export interface PlatformConfig {
	/** The platform's bundle id. */
	id?: string;
	/** @deprecated See {@link NativeScriptConfig.discardUncaughtJsExceptions}. */
	discardUncaughtJsExceptions?: boolean;
	/**
	 * npm package name of the runtime for this platform, for example
	 * `@nativescript/ios-hermes`.
	 */
	runtimePackageName?: string;
}

export interface IOSSPMPackageBase {
	name: string;
	libs: string[];
	/**
	 * Other targets (widgets, for example) the package is also linked to.
	 */
	targets?: string[];
	/**
	 * The subset of `libs` built as dynamic libraries
	 * (`.library(type: .dynamic)`), which must also be copied into the app
	 * bundle. A dynamic product that is linked but not embedded builds, then
	 * fails in dyld at launch on a device. A library without a type links
	 * statically and is not listed.
	 */
	embed?: string[];
}

export interface IOSRemoteSPMPackage extends IOSSPMPackageBase {
	repositoryURL: string;
	version: string;
}

export interface IOSLocalSPMPackage extends IOSSPMPackageBase {
	path: string;
}

export type IOSSPMPackage = IOSRemoteSPMPackage | IOSLocalSPMPackage;

export interface IOSConfig extends PlatformConfig {
	/** Swift packages to include in the iOS build. */
	SPMPackages?: IOSSPMPackage[];
	/** Native source code to include, from anywhere. */
	NativeSource?: Array<{
		/** The Xcode group the files are added to. */
		name: string;
		/**
		 * Path to the native source code. Globs are supported, including
		 * directories outside the project.
		 */
		path: string;
	}>;
}

export interface VisionOSConfig extends IOSConfig {}

export interface TvOSConfig extends IOSConfig {}

export type AndroidPluginBuildLocation = "node_modules" | "platforms";

export interface AndroidConfig extends PlatformConfig {
	/** V8 flags. Must include `--expose_gc`, which the runtime uses. */
	v8Flags?: string;
	/** Enable the V8 code cache. */
	codeCache?: boolean;
	/** @deprecated */
	heapSnapshotScript?: string;
	/** @deprecated */
	"snapshot.blob"?: string;
	/** Directory for profiler output files. */
	profilerOutputDir?: string;
	/** Interval in ms at which to trigger a GC. `0` (default) disables it. */
	gcThrottleTime?: number;
	profiling?: string;
	/** `"none"` (default) or `"full"` (deprecated). */
	markingMode?: string;
	/** Notify the app of time zone changes. Defaults to false. */
	handleTimeZoneChanges?: boolean;
	/** Maximum size of a single logged string. Defaults to 1024. */
	maxLogcatObjectSize?: number;
	/** Log in release builds. Defaults to false. */
	forceLog?: boolean;
	/** Interval in ms of the `freeMemoryRatio` check. */
	memoryCheckInterval?: number;
	/**
	 * Fraction of memory (0.0 to 1.0) in use that forces a GC. `0` (default)
	 * disables it.
	 */
	freeMemoryRatio?: number;
	suppressCallJSMethodExceptions?: boolean;
	/** For advanced debugging. */
	enableLineBreakpoints?: boolean;
	/** Enable the multithreaded JavaScript engine. Defaults to false. */
	enableMultithreadedJavascript?: boolean;
	/**
	 * Where the CLI builds plugins' native Android code.
	 *
	 * - `"node_modules"` (default): each plugin's aar is built into its own
	 *   `platforms/android` folder inside node_modules.
	 * - `"platforms"`: node_modules is left untouched; each plugin is copied
	 *   to `platforms/android/.ns-plugins/` and built there.
	 */
	pluginBuildLocation?: AndroidPluginBuildLocation;
}

export interface CLIConfig {
	/**
	 * Package manager for this project. Defaults to the one set for the CLI,
	 * or `npm`.
	 */
	packageManager?: "npm" | "yarn" | "yarn2" | "pnpm" | "bun";
	/** Replaces the paths `ns clean` removes. */
	pathsToClean?: string[];
	/** Paths `ns clean` removes in addition to the default ones. */
	additionalPathsToClean?: string[];
}

export interface HookConfig {
	/**
	 * When the hook runs: `before-<event>` or `after-<event>`, for example
	 * `before-prepare`, `after-buildAndroid` or `before-resolveCommand`.
	 */
	type: HookType;
	/** Path to the hook script. */
	script: string;
}

export type HookEvent =
	| "buildAndroidPlugin"
	| "buildAndroid"
	| "buildIOS"
	| "checkEnvironment"
	| "checkForChanges"
	| "install"
	| "prepare"
	| "prepareNativeApp"
	| "resolveCommand"
	| "watch"
	| "watchPatterns";

/**
 * A known hook, or any other `before-<event>`/`after-<event>` name. The
 * `string & {}` keeps editors suggesting the known ones.
 */
export type HookType =
	`before-${HookEvent}` | `after-${HookEvent}` | (string & {});

export interface EmbedPlatformConfig {
	/** Relative path to the platform host project directory. */
	hostProjectPath?: string;
	/** (Android only) Custom module name. */
	hostProjectModuleName?: string;
}

export interface EmbedConfig extends EmbedPlatformConfig {
	ios?: EmbedPlatformConfig;
	android?: EmbedPlatformConfig;
}

export interface SecurityConfig {
	/**
	 * Allow `import("https://...")` in production. Defaults to false, in which
	 * case such imports throw.
	 */
	allowRemoteModules?: boolean;
	/**
	 * URL prefixes remote modules may load from, when `allowRemoteModules`
	 * is set. Empty allows any HTTPS URL.
	 */
	remoteModuleAllowlist?: string[];
}
