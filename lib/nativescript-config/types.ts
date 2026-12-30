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
 *   interface RuntimeOptions {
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
	/** @deprecated Use `runtimeOptions.showErrorDisplay`. */
	showErrorDisplay?: boolean;
	/** @deprecated Use `runtimeOptions.uncaughtErrorPolicy`. */
	uncaughtErrorPolicy?: UncaughtErrorPolicy;
	/**
	 * @deprecated Since runtime 9.1 uncaught errors no longer crash the app
	 * by default. Remove it, or use `uncaughtErrorPolicy`.
	 */
	discardUncaughtJsExceptions?: boolean;
	/**
	 * Options the runtimes read at launch. Use a `defineConfig` callback to
	 * vary them by `platform`.
	 */
	runtimeOptions?: RuntimeOptions;
	/** iOS specific configuration. */
	ios?: IOSConfig;
	/** visionOS specific configuration. */
	visionos?: VisionOSConfig;
	/** tvOS specific configuration. */
	tvos?: TvOSConfig;
	/** Android specific configuration. */
	android?: AndroidConfig;
	/**
	 * Enable profiling. Usually `timeline` when profiling. Overrides
	 * `runtimeOptions.profiling`.
	 */
	profiling?: ProfilingMode;
	/** The CSS parser to use. Defaults to `css-tree`. */
	cssParser?: "rework" | "nativescript" | "css-tree";
	/**
	 * The packages whose native code goes into the app, in place of the
	 * `dependencies` in the project's `package.json`. A list, or a function
	 * that receives the names in `dependencies` and returns the list.
	 *
	 * An entry is a package name, resolved from the project directory upwards,
	 * or the path of a package relative to it, such as `../../libs/my-plugin`.
	 * The dependencies of each package are still included, and a package that
	 * can't be found is an error. Nothing is installed, and what the bundler
	 * puts in the app doesn't change.
	 *
	 * The list must include the plugins the app needs at runtime, with
	 * `@nativescript/core` among them.
	 *
	 * ```ts
	 * nativeDependencies: (dependencies) => [...dependencies, '@scope/plugin'],
	 * ```
	 */
	nativeDependencies?: NativeDependencies;
	/**
	 * npm packages whose native dependencies the CLI leaves out of the
	 * build.
	 */
	ignoredNativeDependencies?: string[];
	/** CLI settings for this project. */
	cli?: CLIConfig;
	/**
	 * Hooks to run for this project: its own scripts, and the hooks of plugins.
	 * They run in this order, after the ones in the `hooks` folder.
	 *
	 * ```ts
	 * hooks: [
	 *   { type: 'before-prepare', script: './tools/generate.js' },
	 *   { from: '@scope/plugin' },
	 * ],
	 * ```
	 */
	hooks?: (HookConfig | PluginHooksConfig)[];
	/** @deprecated Use `runtimeOptions.security`. */
	security?: SecurityConfig;
}

export type NativeDependencies =
	| string[]
	| ((packageJsonDependencies: string[]) => string[]);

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

/**
 * Options the runtimes read at launch. The CLI writes them into the app's
 * `package.json` for the platform being built, where that platform's runtime
 * reads each of them, and leaves out the ones only the other runtime reads.
 * Keys the CLI doesn't know go to the top level of that file. The other keys
 * of the config are not written there.
 */
export interface RuntimeOptions {
	/**
	 * Enable profiling. Usually `timeline` when profiling. The top-level
	 * `profiling` overrides it.
	 */
	profiling?: ProfilingMode;
	/**
	 * What the runtime does with uncaught JS errors and unhandled promise
	 * rejections no listener handled. Defaults to `'report'`: the app keeps
	 * running. Requires runtime 9.1+.
	 */
	uncaughtErrorPolicy?: UncaughtErrorPolicy;
	/** Remote module loading. */
	security?: SecurityConfig;
	/** How long JS wrappers of native objects live. */
	wrapperLifetime?: WrapperLifetimeConfig;
	/** Start with the HTTP module cache enabled. Defaults to true. */
	moduleHttpCache?: boolean;
	/**
	 * Give modules `app:///<path>` origins, and set `import.meta.url`,
	 * `import.meta.filename` and `import.meta.dirname` from the module's real
	 * path. Defaults to false: modules keep `file://` origins.
	 */
	appSchemeOrigins?: boolean;
	/**
	 * Leave `sourceMappingURL` comments as they are instead of rewriting them
	 * for DevTools.
	 */
	disableSourceMapURLRewrite?: boolean;

	/** iOS: show a visual error display when an uncaught JS exception occurs. */
	showErrorDisplay?: boolean;
	/**
	 * iOS: set to false to force the V8 interpreter (Mac Catalyst). The JIT
	 * needs the `com.apple.security.cs.allow-jit` entitlement.
	 */
	jit?: boolean;
	/**
	 * iOS: raise the V8 heap limit as the app nears it, while the process has
	 * memory to spare. Enabled by default.
	 */
	heapGrowth?: boolean | HeapGrowthConfig;

	/**
	 * Android: reject imports whose attributes don't match the module instead
	 * of warning. Defaults to false.
	 */
	enforceImportAttributes?: boolean;
	/** Android: V8 flags. Must include `--expose_gc`, which the runtime uses. */
	v8Flags?: string;
	/** Android: enable the V8 code cache. */
	codeCache?: boolean;
	/** Android: directory for profiler output files. */
	profilerOutputDir?: string;
	/**
	 * Android: interval in ms at which to trigger a GC. `0` (default) disables
	 * it.
	 */
	gcThrottleTime?: number;
	/** Android: interval in ms of the `freeMemoryRatio` check. */
	memoryCheckInterval?: number;
	/**
	 * Android: fraction of memory (0.0 to 1.0) in use that forces a GC. `0`
	 * (default) disables it.
	 */
	freeMemoryRatio?: number;
	/** Android: notify the app of time zone changes. Defaults to false. */
	handleTimeZoneChanges?: boolean;
	/** Android: maximum size of a single logged string. Defaults to 1024. */
	maxLogcatObjectSize?: number;
	/** Android: log in release builds. Defaults to false. */
	forceLog?: boolean;
	/** Android: for advanced debugging. */
	enableLineBreakpoints?: boolean;
	/** Android: enable the multithreaded JavaScript engine. Defaults to false. */
	enableMultithreadedJavascript?: boolean;
	/**
	 * Android: implement an interface with no class in the APK through a
	 * `java.lang.reflect.Proxy` instead of generating a dex for it. Defaults
	 * to false.
	 */
	interfaceProxies?: boolean;
	/**
	 * Android: in debuggable apps, warn for each class the runtime generates
	 * because the APK has no usable prebuilt one. Defaults to false.
	 */
	warnRuntimeGeneratedClasses?: boolean;
	/** Android: limits on concurrent HTTP module fetches. */
	moduleFetchConcurrency?: ModuleFetchConcurrency;
}

/**
 * - `'resurrecting'` (default): a wrapper whose object native code still
 *   retains is resurrected when JS drops it, keeping its JS properties.
 * - `'canary'`: no resurrection. A wrapper dies with its JS references; the
 *   JS properties of wrappers in `scope` live on until the native object is
 *   deallocated and come back on the next wrapper for it.
 * - `'rooted'` (iOS only; Android falls back to `'resurrecting'`): no
 *   resurrection. A wrapper in `scope` is a strong root while native code
 *   retains its object, and weak otherwise.
 */
export type WrapperLifetimeMode = "resurrecting" | "canary" | "rooted";

/**
 * Which wrappers a mode other than `'resurrecting'` applies to:
 * `'extended'` (default) for instances of JS-extended native classes,
 * `'all'` for every wrapper.
 */
export type WrapperLifetimeScope = "extended" | "all";

export interface WrapperLifetimeConfig {
	mode?: WrapperLifetimeMode;
	scope?: WrapperLifetimeScope;
	/**
	 * iOS: warn when a resurrected wrapper lost JS state. Defaults to true in
	 * debug builds.
	 */
	warnings?: boolean;
	/**
	 * iOS: in debug builds, when `mode` isn't `'resurrecting'`, assigning a
	 * native instance method's name on a native object throws instead of
	 * creating an own property native code never calls. Set to true to allow
	 * it.
	 */
	allowShadowingNativeMembers?: boolean;
	/** iOS: enable the LeakProbe triggers. Defaults to true in debug builds. */
	leakProbe?: boolean;
}

export interface HeapGrowthConfig {
	/**
	 * Share of the process's memory budget kept free for native memory when
	 * raising the heap limit, at least 0 and below 1. Defaults to 0.25.
	 */
	reserveFraction?: number;
	/** Upper bound in MB for a raised old generation limit. `0`: none. */
	maxOldGenerationSizeMb?: number;
}

export interface ModuleFetchConcurrency {
	/** Concurrent fetches from the dev server on loopback. Up to 64. */
	loopback?: number;
	/** Concurrent fetches from remote hosts. Up to 64. */
	remote?: number;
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
	/** @deprecated Use `runtimeOptions.v8Flags`. */
	v8Flags?: string;
	/** @deprecated Use `runtimeOptions.codeCache`. */
	codeCache?: boolean;
	/** @deprecated */
	heapSnapshotScript?: string;
	/** @deprecated */
	"snapshot.blob"?: string;
	/** @deprecated Use `runtimeOptions.profilerOutputDir`. */
	profilerOutputDir?: string;
	/** @deprecated Use `runtimeOptions.gcThrottleTime`. */
	gcThrottleTime?: number;
	profiling?: string;
	/**
	 * @deprecated Android runtime 9.1.2+ only supports `"none"`, the default
	 * since 7.0.0-rc.5, and warns for any other value.
	 */
	markingMode?: string;
	/** @deprecated Use `runtimeOptions.handleTimeZoneChanges`. */
	handleTimeZoneChanges?: boolean;
	/** @deprecated Use `runtimeOptions.maxLogcatObjectSize`. */
	maxLogcatObjectSize?: number;
	/** @deprecated Use `runtimeOptions.forceLog`. */
	forceLog?: boolean;
	/** @deprecated Use `runtimeOptions.memoryCheckInterval`. */
	memoryCheckInterval?: number;
	/** @deprecated Use `runtimeOptions.freeMemoryRatio`. */
	freeMemoryRatio?: number;
	suppressCallJSMethodExceptions?: boolean;
	/** @deprecated Use `runtimeOptions.enableLineBreakpoints`. */
	enableLineBreakpoints?: boolean;
	/** @deprecated Use `runtimeOptions.enableMultithreadedJavascript`. */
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
	/**
	 * Run the files in the project's `hooks` folder, where the install scripts
	 * of plugins put theirs. Defaults to true. With false, only the hooks listed
	 * in the config's `hooks` run.
	 */
	autoHooks?: boolean;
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

/**
 * Runs the hooks a plugin publishes in the `nativescript.hooks` of its
 * `package.json`. It decides for the whole plugin: files the plugin's install
 * script put in the `hooks` folder don't run on their own. With several entries
 * for one plugin, such as after `mergeConfig`, the last one counts.
 */
export interface PluginHooksConfig {
	/**
	 * The plugin: a package name, resolved from the project directory upwards,
	 * or the path of a package relative to it.
	 */
	from: string;
	/**
	 * The hooks to run, such as `['before-prepare']`. Defaults to all of them.
	 * An empty list runs none.
	 */
	types?: HookType[];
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
