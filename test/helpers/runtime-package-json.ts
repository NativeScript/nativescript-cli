import { assert } from "chai";
import { getRuntimePackageJson } from "../../lib/helpers/runtime-package-json";

describe("getRuntimePackageJson", () => {
	const runtimeOptions = {
		wrapperLifetime: { mode: "canary", scope: "all" },
		jit: false,
		showErrorDisplay: true,
		v8Flags: "--expose_gc --foo",
		enforceImportAttributes: true,
		myRuntimeFlag: 1,
	};

	it("places each runtime option where the iOS runtime reads it", () => {
		const { data, legacyOptions } = getRuntimePackageJson(
			{ runtimeOptions },
			"ios",
		);

		assert.deepStrictEqual(data, {
			wrapperLifetime: { mode: "canary", scope: "all" },
			showErrorDisplay: true,
			myRuntimeFlag: 1,
			ios: { jit: false },
		});
		assert.deepStrictEqual(legacyOptions, []);
	});

	it("places each runtime option where the Android runtime reads it", () => {
		const { data } = getRuntimePackageJson({ runtimeOptions }, "android");

		assert.deepStrictEqual(data, {
			wrapperLifetime: { mode: "canary", scope: "all" },
			enforceImportAttributes: true,
			myRuntimeFlag: 1,
			android: { v8Flags: "--expose_gc --foo" },
		});
	});

	it("uses the iOS runtime's section for visionOS and tvOS", () => {
		for (const platform of ["visionos", "tvos"]) {
			const { data } = getRuntimePackageJson(
				{
					runtimeOptions: { jit: false },
					ios: { legacyFlag: true },
					visionos: { runtimePackageName: "a" },
					tvos: { runtimePackageName: "b" },
				},
				platform,
			);

			assert.deepStrictEqual(data, { ios: { legacyFlag: true, jit: false } });
		}
	});

	it("writes the app id of the platform", () => {
		const config = { id: "org.example", android: { id: "org.example.droid" } };

		assert.deepStrictEqual(getRuntimePackageJson(config, "android").data, {
			id: "org.example.droid",
		});
		assert.deepStrictEqual(getRuntimePackageJson(config, "ios").data, {
			id: "org.example",
		});
	});

	it("leaves out the keys only the CLI reads", () => {
		const { data } = getRuntimePackageJson(
			{
				appPath: "src",
				bundler: "vite",
				cli: { packageManager: "npm" },
				hooks: [{ type: "before-prepare", script: "a.js" }],
				embed: { hostProjectPath: "../host" },
				ignoredNativeDependencies: ["a"],
				nativeDependencies: ["b"],
				ios: {
					runtimePackageName: "@nativescript/ios",
					SPMPackages: [],
					NativeSource: [],
				},
				android: { pluginBuildLocation: "platforms" },
			},
			"ios",
		);

		assert.deepStrictEqual(data, {});
	});

	it("still copies options set outside runtimeOptions and lists the runtime ones", () => {
		const { data, legacyOptions } = getRuntimePackageJson(
			{
				security: { allowRemoteModules: true },
				cssParser: "rework",
				myPlugin: { key: "a" },
				android: {
					v8Flags: "--legacy",
					markingMode: "none",
					suppressCallJSMethodExceptions: true,
				},
				runtimeOptions: { v8Flags: "--new" },
			},
			"android",
		);

		assert.deepStrictEqual(data, {
			security: { allowRemoteModules: true },
			cssParser: "rework",
			myPlugin: { key: "a" },
			android: {
				v8Flags: "--new",
				markingMode: "none",
				suppressCallJSMethodExceptions: true,
			},
		});
		assert.deepStrictEqual(legacyOptions, ["security", "android.v8Flags"]);
	});

	it("lets the top-level profiling win over runtimeOptions.profiling", () => {
		assert.strictEqual(
			getRuntimePackageJson(
				{ profiling: "timeline", runtimeOptions: { profiling: "counters" } },
				"android",
			).data.profiling,
			"timeline",
		);
		assert.strictEqual(
			getRuntimePackageJson(
				{ runtimeOptions: { profiling: "counters" } },
				"ios",
			).data.profiling,
			"counters",
		);
	});

	it("lifts the platform's discardUncaughtJsExceptions to the top level", () => {
		const { data } = getRuntimePackageJson(
			{ android: { discardUncaughtJsExceptions: true } },
			"android",
		);

		assert.deepStrictEqual(data, { discardUncaughtJsExceptions: true });
	});
});
