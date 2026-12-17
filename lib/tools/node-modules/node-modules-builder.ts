import {
	INodeModulesBuilder,
	INodeModulesDependenciesBuilder,
	IPrepareNodeModulesData,
} from "../../definitions/platform";
import { IPluginsService } from "../../definitions/plugins";
import * as _ from "lodash";
import { inject } from "../../common/di";
import { injector } from "../../common/yok";
import { DroppedPluginsService } from "../../contracts/internal/dropped-plugins-service";

export class NodeModulesBuilder implements INodeModulesBuilder {
	private droppedPluginsService = inject(DroppedPluginsService);

	constructor(
		private $logger: ILogger,
		private $nodeModulesDependenciesBuilder: INodeModulesDependenciesBuilder,
		private $pluginsService: IPluginsService
	) {}

	public async prepareNodeModules({
		platformData,
		projectData,
	}: IPrepareNodeModulesData): Promise<void> {
		let dependencies = this.$nodeModulesDependenciesBuilder.getProductionDependencies(
			projectData.projectDir,
			projectData.ignoredDependencies,
			projectData.nsConfig?.nativeDependencies,
		);
		dependencies = await platformData.platformProjectService.beforePrepareAllPlugins(
			projectData,
			dependencies
		);

		const pluginsData = this.$pluginsService.getAllProductionPlugins(
			projectData,
			platformData.platformNameLowerCase,
			dependencies
		);
		await this.droppedPluginsService.removeDroppedPlugins(
			platformData,
			projectData,
			pluginsData,
		);
		if (_.isEmpty(pluginsData)) {
			return;
		}

		for (let i = 0; i < pluginsData.length; i++) {
			const pluginData = pluginsData[i];

			await this.$pluginsService.preparePluginNativeCode({
				pluginData,
				platform: platformData.normalizedPlatformName.toLowerCase(),
				projectData,
			});
			this.$logger.trace(
				`Successfully prepared plugin ${
					pluginData.name
				} for ${platformData.normalizedPlatformName.toLowerCase()}.`
			);
		}
	}
}

injector.register("nodeModulesBuilder", NodeModulesBuilder);
