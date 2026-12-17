import { assert } from "chai";
import { scanPluginsCommandDefinition } from "../../lib/commands/plugin/scan-plugins";
import { stripColors } from "../../lib/color";
import { createCommandFromDefinition } from "../../lib/common/services/command-definition-adapter";
import { Yok } from "../../lib/common/yok";
import {
	PluginScanService,
	ScannedPlugin,
} from "../../lib/contracts/internal/plugin-scan-service";
import { ErrorsStub, LoggerStub } from "../stubs";

describe("plugin scan command", () => {
	const core: ScannedPlugin = {
		name: "core",
		version: "9.0.0",
		directory: "/core",
		native: { platforms: ["android", "ios"], included: true },
	};
	const camera: ScannedPlugin = {
		name: "camera",
		directory: "/camera",
		requiredBy: "helper",
		native: {
			platforms: ["ios"],
			included: false,
			reason: "not in dependencies",
		},
		bundlerConfig: { bundlers: ["webpack"], included: true },
	};

	const create = (plugins: ScannedPlugin[], options: any = {}) => {
		const testInjector = new Yok();
		testInjector.register("logger", LoggerStub);
		testInjector.register("errors", ErrorsStub);
		testInjector.register("options", options);
		testInjector.register("projectData", {
			initializeProjectData: (): void => undefined,
		});
		testInjector.register({
			provide: PluginScanService,
			useValue: { scan: () => plugins },
		});
		const command = createCommandFromDefinition(
			scanPluginsCommandDefinition,
			<any>testInjector,
		);
		return { command, logger: testInjector.resolve("logger") };
	};
	const run = async (plugins: ScannedPlugin[], options?: any) => {
		const { command, logger } = create(plugins, options);
		await command.execute([]);
		return stripColors(logger.output);
	};

	it("lists what isn't included first, with the reason", async () => {
		const output = await run([core, camera]);

		assert.match(
			output,
			/Not included in the app \(1\)[^]*camera[^]*native: not in dependencies \(dependency of helper\)[^]*Included in the app \(1\)[^]*core/,
		);
		assert.include(output, "nativeDependencies: (dependencies) =>");
		assert.notInclude(output, "useDependencyConfigs");
	});

	it("gives no advice when everything is included", async () => {
		const output = await run([core]);

		assert.include(output, "Included in the app (1)");
		assert.notMatch(output, /Not included|nativeDependencies/);
	});

	it("keeps configs for another bundler out of both lists", async () => {
		const output = await run([
			core,
			{ name: "other", directory: "/o", bundlerConfig: { bundlers: ["vite"] } },
		]);

		assert.include(output, "Included in the app (1)");
		assert.notInclude(output, "Not included");
		assert.include(output, "a bundler the app doesn't use: other");
	});

	it("takes no arguments", async () => {
		const { command } = create([core]);
		assert.isTrue(await command.canExecute([]));
		await assert.isRejected(
			Promise.resolve(command.canExecute(["camera"])),
			/parameters/,
		);
	});

	it("says so when there is nothing to list", async () => {
		assert.include(await run([]), "No installed package has");
	});

	it("prints only JSON with --json", async () => {
		assert.deepEqual(JSON.parse(await run([core, camera], { json: true })), [
			core,
			camera,
		]);
	});
});
