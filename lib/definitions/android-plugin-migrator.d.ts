import { IAndroidToolsInfoData } from "../declarations";
import { IProjectDir } from "../common/declarations";
import { AndroidPluginBuildLocation } from "./project";

interface IPluginBuildOptions extends IAndroidBuildOptions {
	projectDir?: string;
	/**
	 * File name (without extension) of the built aar and of its temp build dir.
	 * Defaults to the plugin's short name.
	 */
	aarName?: string;
	/**
	 * When `"platforms"`, `aarOutputDir` is a CLI-owned copy of the plugin's
	 * platforms/android. Absent means `"node_modules"`.
	 */
	pluginBuildLocation?: AndroidPluginBuildLocation;
	/**
	 * The project's nativescript-gradle.json, passed to the plugin's Gradle build when it exists.
	 */
	gradleFactsFile?: string;
}

interface IAndroidBuildOptions {
	platformsAndroidDirPath: string;
	pluginName: string;
	aarOutputDir: string;
	tempPluginDirPath: string;
	gradlePath?: string;
	gradleArgs?: string;
}

interface IAndroidPluginBuildService {
	buildAar(options: IPluginBuildOptions): Promise<boolean>;
	migrateIncludeGradle(options: IPluginBuildOptions): boolean;
	/**
	 * Whether `buildAar` builds an aar from this platforms/android directory,
	 * i.e. it has an AndroidManifest.xml or Android source directories.
	 */
	hasAarSources(platformsAndroidDirPath: string): boolean;
	/**
	 * Whether the plugin has sources to build but `aarOutputDir` lacks its aar
	 * or still holds one the CLI built under another of its candidate names.
	 */
	hasOutdatedAar(options: IPluginBuildOptions): boolean;
	/**
	 * Aars in `dir` (default: `aarOutputDir`) that the CLI built for this plugin
	 * under another of its candidate aar names. Only meaningful for a plugin
	 * with aar sources; aars the package ships are not included.
	 */
	getStaleAars(options: IPluginBuildOptions, dir?: string): IStaleAar[];
	/**
	 * Aars in `platformsAndroidDirPath` under a name the CLI builds or removes
	 * for this plugin that differ from this project's last build of it, i.e.
	 * the package ships them. Only meaningful for a plugin with aar sources.
	 */
	getShippedBuildOutputAars(options: IPluginBuildOptions): string[];
}

interface IStaleAar {
	aarPath: string;
	/**
	 * The CLI's earlier build output the aar must match to be deleted. Absent
	 * when the aar is deleted whatever its content.
	 */
	previousOutputPath?: string;
}

interface IAndroidPluginMirror {
	pluginName: string;
	/**
	 * The installed npm package.
	 */
	packageDir: string;
	mirrorDir: string;
	/**
	 * Paths relative to the package's platforms/android that are not copied.
	 */
	excludedNativeFiles?: string[];
}

interface IAndroidPluginMirrorService {
	/**
	 * Brings `<mirrorsRoot>/<dir>` in line with each plugin's package.json and
	 * platforms/android, and removes mirrors of plugins not in `mirrors`.
	 * @returns The names of the plugins whose mirror changed.
	 */
	syncMirrors(mirrorsRoot: string, mirrors: IAndroidPluginMirror[]): string[];
}

/**
 * Describes data required for building plugin for Android.
 * The data can be consumed in the buildAndroidPlugin hook.
 */
interface IBuildAndroidPluginData extends Partial<IProjectDir> {
	/**
	 * Directory where the plugin will be build.
	 * Usually this is the `<project dir>/platforms/tempPlugin/<plugin name>` dir.
	 */
	pluginDir: string;

	/**
	 * The name of the plugin.
	 */
	pluginName: string;

	/**
	 * Information about tools that will be used to build the plugin, for example compile SDK version, build tools version, etc.
	 */
	androidToolsInfo?: IAndroidToolsInfoData;

	/**
	 * Optional custom Gradle path.
	 */
	gradlePath?: string;

	/**
	 * Optional custom Gradle arguments.
	 */
	gradleArgs?: string;

	/**
	 * The project's `android.pluginBuildLocation`. Absent means `"node_modules"`.
	 */
	pluginBuildLocation?: AndroidPluginBuildLocation;

	/**
	 * Absolute path of the project's nativescript-gradle.json, when it exists.
	 */
	gradleFactsFile?: string;
}
