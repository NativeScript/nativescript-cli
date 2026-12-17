import { Contract } from "../../common/di/contract";
import type { IProjectData } from "../../definitions/project";

export interface ScanStatus {
	included: boolean;
	/** Why it isn't included. */
	reason?: string;
}

export interface ScannedPlugin {
	name: string;
	version?: string;
	directory: string;
	/**
	 * The package that brings it in, when no package.json from the project
	 * directory upwards lists it.
	 */
	requiredBy?: string;
	/** Set when the package has native code. */
	native?: ScanStatus & { platforms: string[] };
	/**
	 * Set when the package ships a config for a bundler. `included` is missing
	 * when none of them is for the bundler the app uses. Otherwise it follows the
	 * bundler's default, as what webpack.config.js or vite.config.ts select
	 * instead isn't known here.
	 */
	bundlerConfig?: Partial<ScanStatus> & { bundlers: string[] };
}

/**
 * Finds the installed packages that need the app's config to select them, and
 * whether it does.
 */
@Contract()
export abstract class PluginScanService {
	/**
	 * Covers every package in the `node_modules` from the project directory
	 * upwards, including ones nothing lists. Installs nothing, and runs no code
	 * of the packages.
	 */
	abstract scan(projectData: IProjectData): ScannedPlugin[];
}
