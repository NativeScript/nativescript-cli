import { assert } from "chai";
import { Yok } from "../../lib/common/yok";
import { MarkingModeService } from "../../lib/services/marking-mode-service";

describe("MarkingModeService", () => {
	const warnFor = async (config: (env: any) => any): Promise<string[]> => {
		const injector = new Yok();
		const warnings: string[] = [];
		injector.register("logger", {
			warn: (message: string) => warnings.push(message),
		});
		injector.register("projectConfigService", {
			readConfig: (_projectDir: string, options: any) => config(options.env),
		});
		injector.register("projectHelper", { projectDir: "/project" });
		injector.register("projectDataService", {
			getRuntimePackage: () => ({ version: "6.5.0" }),
		});
		const service: MarkingModeService = injector.resolve(MarkingModeService);

		await service.handleMarkingModeFullDeprecation({ projectDir: "/project" });

		return warnings;
	};

	it("reads runtimeOptions.markingMode for Android", async () => {
		const warnings = await warnFor((env) => ({
			runtimeOptions: {
				markingMode: env.platform === "android" ? "none" : undefined,
			},
		}));

		assert.lengthOf(warnings, 0);
	});

	it("falls back to android.markingMode", async () => {
		assert.lengthOf(
			await warnFor(() => ({ android: { markingMode: "none" } })),
			0,
		);
		assert.lengthOf(
			await warnFor(() => ({ android: { markingMode: "full" } })),
			1,
		);
	});
});
