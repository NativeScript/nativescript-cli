import { assert } from "chai";
import * as path from "path";
import { Yok } from "../../lib/common/yok";
import { MobileHelper } from "../../lib/common/mobile/mobile-helper";
import { DevicePlatformsConstants } from "../../lib/common/mobile/device-platforms-constants";
import { PLUGINS_BUILD_DATA_FILENAME } from "../../lib/constants";
import { DroppedPluginsServiceImpl } from "../../lib/services/dropped-plugins-service";
import { ErrorsStub, LoggerStub, TempServiceStub } from "../stubs";

describe("droppedPluginsService", () => {
	const projectRoot = path.resolve("/app/platforms/ios");
	const inPlugin = (plugin: string, file = "") =>
		path.join(path.resolve("/app/node_modules"), plugin, "platforms/ios", file);
	const plugin = (name: string, dir = name): any => ({
		name,
		pluginPlatformsFolderPath: () => inPlugin(dir),
	});

	const remove = async (
		buildData: any,
		currentPlugins: any[],
		{ platform = "ios", hostProjectPath = "" } = {},
	) => {
		const removed: Record<string, string> = {};
		const testInjector = new Yok();
		const files: Record<string, any> = {
			[path.join(projectRoot, PLUGINS_BUILD_DATA_FILENAME)]: buildData,
		};
		testInjector.register("fs", {
			exists: (file: string) => file in files,
			readJson: (file: string) => JSON.parse(JSON.stringify(files[file])),
			writeJson: (file: string, data: any) => {
				files[file] = JSON.parse(JSON.stringify(data));
			},
		});
		testInjector.register("logger", LoggerStub);
		testInjector.register("errors", ErrorsStub);
		testInjector.register("tempService", TempServiceStub);
		testInjector.register("options", { hostProjectPath });
		testInjector.register("mobileHelper", MobileHelper);
		testInjector.register("devicePlatformsConstants", DevicePlatformsConstants);

		await testInjector
			.resolve(DroppedPluginsServiceImpl)
			.removeDroppedPlugins(
				<any>{
					projectRoot,
					platformNameLowerCase: platform,
					platformProjectService: {
						removePluginNativeCode: async (data: any) => {
							removed[data.name] = data.pluginPlatformsFolderPath(platform);
						},
					},
				},
				<any>{},
				currentPlugins,
			);

		return { removed, buildData: Object.values(files)[0] };
	};

	const buildData = {
		kept: { [inPlugin("kept", "Podfile")]: "1" },
		dropped: {
			[inPlugin("dropped", "src/platforms/ios/a.m")]: "1",
			[inPlugin("dropped", "src/b.m")]: "2",
		},
	};

	it("removes the native code of the plugins the app no longer uses", async () => {
		const result = await remove(buildData, [plugin("kept")]);

		assert.deepStrictEqual(result.removed, { dropped: inPlugin("dropped") });
		assert.deepStrictEqual(result.buildData, { kept: buildData.kept });
	});

	it("removes a plugin that now comes from another directory", async () => {
		const result = await remove(buildData, [
			plugin("kept", "elsewhere/kept"),
			plugin("dropped"),
		]);

		assert.deepStrictEqual(result.removed, { kept: inPlugin("kept") });
		assert.deepStrictEqual(result.buildData, { dropped: buildData.dropped });
	});

	it("forgets a dropped plugin that had no native files", async () => {
		const result = await remove({ empty: {} }, []);

		assert.deepStrictEqual(result, { removed: {}, buildData: {} });
	});

	it("leaves Android and host projects alone", async () => {
		for (const options of [
			{ platform: "android" },
			{ hostProjectPath: "/host" },
		]) {
			const result = await remove(buildData, [], options);

			assert.deepStrictEqual(result, { removed: {}, buildData });
		}
	});
});
