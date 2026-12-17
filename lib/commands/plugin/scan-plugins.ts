import { color } from "../../color";
import { booleanOption, defineCommand } from "../../common/define-command";
import { inject } from "../../common/di";
import { createTable } from "../../common/helpers";
import {
	PluginScanService,
	ScannedPlugin,
} from "../../contracts/internal/plugin-scan-service";
import { Logger } from "../../contracts/logger";
import { ProjectData } from "../../contracts/project-data";
import { provideProject } from "../command-base";

function isMissing({ native, bundlerConfig }: ScannedPlugin): boolean {
	return native?.included === false || bundlerConfig?.included === false;
}

function isIncluded(plugin: ScannedPlugin): boolean {
	return (
		!isMissing(plugin) &&
		!!(plugin.native?.included || plugin.bundlerConfig?.included)
	);
}

function getCells(plugin: ScannedPlugin): string[] {
	return [
		plugin.name,
		plugin.version ?? "",
		plugin.native?.platforms.join(", ") ?? "-",
		plugin.bundlerConfig?.bundlers.join(", ") ?? "-",
	];
}

function getReason({
	native,
	bundlerConfig,
	requiredBy,
}: ScannedPlugin): string {
	const reasons = [
		native?.reason && { what: "native", reason: native.reason },
		bundlerConfig?.reason && {
			what: "bundler",
			reason: bundlerConfig.reason,
		},
	].filter(Boolean);
	const text =
		native && bundlerConfig
			? reasons.map(({ what, reason }) => `${what}: ${reason}`).join("; ")
			: reasons[0].reason;

	return requiredBy ? `${text} (dependency of ${requiredBy})` : text;
}

export const scanPluginsCommandDefinition = defineCommand({
	name: "plugin|scan",
	description:
		"Finds the installed packages with native code or a bundler config, and shows whether the app includes them.",
	params: "none",
	options: {
		json: booleanOption({ description: "Print the result as JSON." }),
	},
	providers: [provideProject()],
	run(context): void {
		const logger = inject(Logger);
		const projectData = inject(ProjectData);
		const plugins = inject(PluginScanService).scan(projectData);

		if (context.options.json) {
			logger.info(JSON.stringify(plugins, null, 2));
			return;
		}
		if (!plugins.length) {
			logger.info("No installed package has native code or a bundler config.");
			return;
		}

		const headers = ["Package", "Version", "Native code", "Bundler config"];
		const missing = plugins.filter(isMissing);
		const included = plugins.filter(isIncluded);
		const unrelated = plugins.filter(
			(plugin) => !isMissing(plugin) && !isIncluded(plugin),
		);

		if (missing.length) {
			logger.info(color.bold(`\nNot included in the app (${missing.length})`));
			logger.info(
				createTable(
					[...headers, "Why"],
					missing.map((plugin) => [...getCells(plugin), getReason(plugin)]),
				).toString(),
			);
		}
		if (included.length) {
			logger.info(color.bold(`\nIncluded in the app (${included.length})`));
			logger.info(createTable(headers, included.map(getCells)).toString());
		}
		if (unrelated.length) {
			logger.info(
				`\nOnly have a config for a bundler the app doesn't use: ${unrelated.map(({ name }) => name).join(", ")}`,
			);
		}

		if (missing.some(({ native }) => native?.included === false)) {
			logger.info(
				"\nOnly the packages your app uses need to be included. To include a package's native code, add it to dependencies in package.json, or to nativeDependencies in the nativescript.config:\n" +
					color.cyan(
						"  nativeDependencies: (dependencies) => [...dependencies, '<package>'],",
					),
			);
		}
		if (
			missing.some(({ bundlerConfig }) => bundlerConfig?.included === false)
		) {
			logger.info(
				"\nBy default, bundler configs apply for the packages in the app's package.json. What webpack.config.js (useDependencyConfigs) or vite.config.ts (dependencyConfigs) select instead isn't shown here.",
			);
		}
	},
});
