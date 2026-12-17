import { assert } from "chai";
import { Yok } from "../../lib/common/yok";
import type { TimelineProfilerService } from "../../lib/services/timeline-profiler-service";

// The service imports the CLI's entry point, which boots the CLI when loaded.
const cliEntryPath = require.resolve("../../lib/nativescript-cli");
require.cache[cliEntryPath] = <any>{
	exports: { originalProcessOn: (): void => undefined },
};
const {
	TimelineProfilerService: TimelineProfilerServiceImpl,
} = require("../../lib/services/timeline-profiler-service");
delete require.cache[cliEntryPath];

const TIMELINE_LINE = "Timeline: Runtime: run (10ms. - 20ms.)";

describe("TimelineProfilerService", () => {
	const createService = (config: (env: any) => any) => {
		const injector = new Yok();
		const envs: any[] = [];
		injector.register("projectConfigService", {
			readConfig: (_projectDir: string, options: any) => {
				envs.push(options.env);
				return config(options.env);
			},
		});
		injector.register("fs", {});
		injector.register("logger", { info: (): void => undefined });
		injector.register("devicesService", {
			getDeviceByIdentifier: (identifier: string) => {
				if (identifier === "gone") {
					throw new Error("not found");
				}
				return {
					deviceInfo: { platform: identifier === "pixel" ? "Android" : "iOS" },
				};
			},
		});
		const service: TimelineProfilerService = injector.resolve(
			TimelineProfilerServiceImpl,
		);
		(<any>service).attachExitHanlder = (): void => undefined;

		return {
			service,
			envs,
			traces: (device: string): number =>
				(<any>service).timelines.get(device)?.timeline.length ?? 0,
		};
	};

	it("evaluates profiling for each device's platform, once", () => {
		const { service, envs, traces } = createService((env) => ({
			runtimeOptions: {
				profiling: env.platform === "ios" ? "timeline" : undefined,
			},
		}));

		service.processLogData(TIMELINE_LINE, "iphone");
		service.processLogData(TIMELINE_LINE, "iphone");
		service.processLogData(TIMELINE_LINE, "pixel");

		assert.equal(traces("iphone"), 2);
		assert.equal(traces("pixel"), 0);
		assert.deepStrictEqual(envs, [
			{ platform: "ios" },
			{ platform: "android" },
		]);
	});

	it("lets the top-level profiling win over runtimeOptions.profiling", () => {
		const { service, traces } = createService(() => ({
			profiling: "counters",
			runtimeOptions: { profiling: "timeline" },
		}));

		service.processLogData(TIMELINE_LINE, "iphone");

		assert.equal(traces("iphone"), 0);
	});

	it("evaluates for no platform when the device is unknown", () => {
		const { service, envs, traces } = createService(() => ({
			profiling: "timeline",
		}));

		service.processLogData(TIMELINE_LINE, "gone");

		assert.equal(traces("gone"), 1);
		assert.deepStrictEqual(envs, [{ platform: undefined }]);
	});
});
