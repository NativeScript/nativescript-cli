import { Contract } from "../../common/di/contract";
import type { IAndroidPluginMirror } from "../../definitions/android-plugin-migrator";

/**
 * Keeps CLI-owned copies of plugins' Android files.
 */
@Contract()
export abstract class AndroidPluginMirrorService {
	/**
	 * Brings `<mirrorsRoot>/<dir>` in line with each plugin's package.json and
	 * platforms/android, and removes mirrors of plugins not in `mirrors`.
	 * @param onChanged Adapts a mirror whose files changed. If it throws, the
	 * next sync starts that mirror over.
	 * @returns The names of the plugins whose mirror changed.
	 */
	abstract syncMirrors(
		mirrorsRoot: string,
		mirrors: IAndroidPluginMirror[],
		onChanged?: (mirror: IAndroidPluginMirror) => void,
	): string[];
}
