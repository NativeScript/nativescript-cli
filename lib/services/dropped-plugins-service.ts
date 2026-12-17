import * as path from "path";
import type { IOptions } from "../declarations";
import type { IDictionary, IStringDictionary } from "../common/declarations";
import type { IPlatformData } from "../definitions/platform";
import type { IPluginData } from "../definitions/plugins";
import type { IProjectData } from "../definitions/project";
import { inject } from "../common/di";
import { PLATFORMS_DIR_NAME, PLUGINS_BUILD_DATA_FILENAME } from "../constants";
import { FileSystem } from "../contracts/file-system";
import { DroppedPluginsService } from "../contracts/internal/dropped-plugins-service";
import { Logger } from "../contracts/logger";

export class DroppedPluginsServiceImpl implements DroppedPluginsService {
	private fs = inject(FileSystem);
	private logger = inject(Logger);
	private options = inject<IOptions>("options");
	private mobileHelper = inject<Mobile.IMobileHelper>("mobileHelper");

	public async removeDroppedPlugins(
		platformData: IPlatformData,
		projectData: IProjectData,
		currentPlugins: IPluginData[],
	): Promise<void> {
		const platform = platformData.platformNameLowerCase;
		// Gradle builds from a list of the current plugins, so on Android there is
		// nothing to take out of the native project.
		if (
			this.options.hostProjectPath ||
			!this.mobileHelper.isApplePlatform(platform)
		) {
			return;
		}

		const buildDataPath = path.join(
			platformData.projectRoot,
			PLUGINS_BUILD_DATA_FILENAME,
		);
		if (!this.fs.exists(buildDataPath)) {
			return;
		}

		const buildData: IDictionary<IStringDictionary> =
			this.fs.readJson(buildDataPath);
		for (const [name, hashes] of Object.entries(buildData)) {
			const preparedFrom = this.getPlatformsFolder(
				Object.keys(hashes),
				platform,
			);
			const current = currentPlugins.find((plugin) => plugin.name === name);
			if (
				current &&
				(!preparedFrom ||
					path.resolve(current.pluginPlatformsFolderPath(platform)) ===
						preparedFrom)
			) {
				continue;
			}

			if (preparedFrom) {
				this.logger.trace(
					`Removing the native code of ${name} from ${preparedFrom}.`,
				);
				await platformData.platformProjectService.removePluginNativeCode(
					{
						name,
						fullPath: path.dirname(path.dirname(preparedFrom)),
						pluginPlatformsFolderPath: () => preparedFrom,
					} as Partial<IPluginData> as IPluginData,
					projectData,
				);
			}

			// Saved after each plugin, so that a later failure doesn't leave one
			// recorded as prepared when its native code is gone.
			delete buildData[name];
			this.fs.writeJson(buildDataPath, buildData);
		}
	}

	/** The `platforms/<platform>` folder of the package `files` belong to. */
	private getPlatformsFolder(
		files: string[],
		platform: string,
	): string | undefined {
		const marker = `${path.sep}${path.join(
			PLATFORMS_DIR_NAME,
			this.mobileHelper.getPluginPlatformsFolderName(platform),
		)}${path.sep}`;

		return files
			.filter((file) => file.includes(marker))
			.map((file) =>
				path.resolve(
					file.slice(0, file.lastIndexOf(marker) + marker.length - 1),
				),
			)
			.sort((a, b) => a.length - b.length)[0];
	}
}
