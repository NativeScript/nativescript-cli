import { Contract } from "../../common/di/contract";
import type { IPlatformData } from "../../definitions/platform";
import type { IPluginData } from "../../definitions/plugins";
import type { IProjectData } from "../../definitions/project";

/**
 * Takes the native code of plugins the app no longer uses out of a native
 * project that was prepared with them.
 */
@Contract()
export abstract class DroppedPluginsService {
	/**
	 * @param currentPlugins The plugins the app uses now. One whose native code
	 * was last prepared from another directory is removed too, so that it can be
	 * prepared again from the current one.
	 */
	abstract removeDroppedPlugins(
		platformData: IPlatformData,
		projectData: IProjectData,
		currentPlugins: IPluginData[],
	): Promise<void>;
}
