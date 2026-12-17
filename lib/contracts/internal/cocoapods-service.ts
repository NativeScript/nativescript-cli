import { LegacyContract } from "../../common/di/contract";
import type { IRelease, ISpawnResult } from "../../common/declarations";
import type { IPlatformData } from "../../definitions/platform";
import type { IPluginData } from "../../definitions/plugins";
import type { IProjectData } from "../../definitions/project";

/**
 * Manages the Podfile of the native iOS project and the pods installed from it.
 */
@LegacyContract({ name: "cocoapodsService" })
export abstract class CocoaPodsService {
	/**
	 * Get the header needed for the beginning of every Podfile
	 * @param targetName The name of the target (usually the same as the project's name).
	 * @returns The header which needs to be placed at the beginning of a Podfile.
	 */
	abstract getPodfileHeader(targetName: string): string;
	/**
	 * Get the footer needed for the end of every Podfile
	 * @returns The footer which needs to be placed at the end of a Podfile.
	 */
	abstract getPodfileFooter(): string;

	/**
	 * Merges the Podfile's content from App_Resources in the project's Podfile.
	 * @param projectData Information about the project.
	 * @param platformData Information about the platform.
	 */
	abstract applyPodfileFromAppResources(
		projectData: IProjectData,
		platformData: IPlatformData,
	): Promise<void>;

	abstract applyPodfileArchExclusions(
		projectData: IProjectData,
		platformData: IPlatformData,
	): Promise<void>;

	abstract applyPodfileBuildSettings(
		projectData: IProjectData,
		platformData: IPlatformData,
		buildSettings: Record<string, string> | null,
	): Promise<void>;

	abstract applyPodfileFromExtensions(
		projectData: IProjectData,
		platformData: IPlatformData,
	): Promise<void>;

	/**
	 * Prepares the Podfile content of a plugin and merges it in the project's Podfile.
	 * @param moduleName The module which the Podfile is from.
	 * @param podfilePath The path to the podfile.
	 * @param projectData Information about the project.
	 * @param platformData Information about the platform.
	 */
	abstract applyPodfileToProject(
		moduleName: string,
		podfilePath: string,
		projectData: IProjectData,
		platformData: IPlatformData,
	): Promise<void>;

	/**
	 * Gives the path to the plugin's Podfile.
	 * @param pluginData Information about the plugin.
	 * @returns Path to plugin's Podfile
	 */
	abstract getPluginPodfilePath(pluginData: IPluginData): string;

	/**
	 * Removes plugins Podfile content from the project.
	 * @param moduleName The name of the module.
	 * @param podfilePath The path to the module's Podfile.
	 * @param projectData Information about the project.
	 * @param nativeProjectPath Path to the native Xcode project.
	 */
	abstract removePodfileFromProject(
		moduleName: string,
		podfilePath: string,
		projectData: IProjectData,
		nativeProjectPath: string,
	): void;

	/**
	 * Gives the path to project's Podfile.
	 * @param nativeProjectPath Path to the native Xcode project.
	 * @returns Path to project's Podfile.
	 */
	abstract getProjectPodfilePath(nativeProjectPath: string): string;

	/**
	 * Executes `pod install` or `sanboxpod install` in the passed project.
	 * @param projectRoot The root directory of the native iOS project.
	 * @param xcodeProjPath The full path to the .xcodeproj file.
	 * @returns Information about the spawned process.
	 */
	abstract executePodInstall(
		projectRoot: string,
		xcodeProjPath: string,
	): Promise<ISpawnResult>;

	/**
	 * Takes CocoaPods out of the native project once nothing in it has a
	 * Podfile anymore. Does nothing while the project has a Podfile, or if pods
	 * were never installed in it.
	 */
	abstract removeUnusedPods(projectRoot: string, xcodeProjPath: string): Promise<void>;

	/**
	 * Merges pod's xcconfig file into project's xcconfig file
	 * @param projectData
	 * @param platformData
	 * @param opts
	 */
	abstract mergePodXcconfigFile(
		projectData: IProjectData,
		platformData: IPlatformData,
		opts: IRelease,
	): Promise<void>;
}
