import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { provide } from "../../lib/common/di";
import { FileSystem } from "../../lib/common/file-system";
import { Yok } from "../../lib/common/yok";
import { NodeModulesDependenciesBuilder } from "../../lib/contracts/internal/node-modules-dependencies-builder";
import { PluginScanService } from "../../lib/contracts/internal/plugin-scan-service";
import { PluginScanServiceImpl } from "../../lib/services/plugin-scan-service";
import { NodeModulesDependenciesBuilderImpl } from "../../lib/tools/node-modules/node-modules-dependencies-builder";
import { ErrorsStub, LoggerStub } from "../stubs";

describe("pluginScanService", () => {
	let workspaceDir: string;

	const write = (file: string, contents: string) => {
		const filePath = path.join(workspaceDir, file);
		fs.mkdirSync(path.dirname(filePath), { recursive: true });
		fs.writeFileSync(filePath, contents);
	};
	const writePackage = (dir: string, contents: any, files: string[] = []) => {
		write(path.join(dir, "package.json"), JSON.stringify(contents));
		for (const file of files) {
			write(path.join(dir, file), "");
		}
	};
	const writePlugin = (
		dir: string,
		name: string,
		files: string[],
		contents: any = {},
	) =>
		writePackage(
			dir,
			{ name, version: "1.0.0", nativescript: {}, ...contents },
			files,
		);

	const scan = (projectData: any = {}) => {
		const testInjector = new Yok();
		testInjector.register("fs", FileSystem);
		testInjector.register("errors", ErrorsStub);
		testInjector.register("logger", LoggerStub);
		testInjector.register(
			provide(
				NodeModulesDependenciesBuilder,
				NodeModulesDependenciesBuilderImpl,
			),
		);
		const service: PluginScanService = testInjector.resolve(
			PluginScanServiceImpl,
		);
		const plugins = service.scan({
			projectDir: path.join(workspaceDir, "apps/mobile"),
			nsConfig: {},
			...projectData,
		});
		return Object.fromEntries(
			plugins.map(({ directory, ...plugin }) => [
				path.relative(workspaceDir, directory).split(path.sep).join("/"),
				plugin,
			]),
		);
	};

	beforeEach(() => {
		workspaceDir = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "ns-plugin-scan-")),
		);
		writePackage("", { devDependencies: { "root-plugin": "1" } });
		writePackage("apps/mobile", { dependencies: { core: "1" } });
		writePlugin("node_modules/core", "core", [
			"platforms/android/core.aar",
			"platforms/ios/Podfile",
		]);
		writePlugin("node_modules/root-plugin", "root-plugin", [
			"platforms/android/a.aar",
			"nativescript.webpack.js",
		]);
	});

	afterEach(() => {
		fs.rmSync(workspaceDir, { recursive: true, force: true });
	});

	it("tells what the app includes from what it doesn't", () => {
		assert.deepStrictEqual(scan(), {
			"node_modules/core": {
				name: "core",
				version: "1.0.0",
				requiredBy: undefined,
				native: { platforms: ["android", "ios"], included: true },
			},
			"node_modules/root-plugin": {
				name: "root-plugin",
				version: "1.0.0",
				requiredBy: undefined,
				native: {
					platforms: ["android"],
					included: false,
					reason: "not in dependencies",
				},
				bundlerConfig: {
					bundlers: ["webpack"],
					included: false,
					reason: "not in the app's package.json",
				},
			},
		});
	});

	it("follows nativeDependencies and ignoredNativeDependencies", () => {
		const selected = scan({
			nsConfig: { nativeDependencies: ["root-plugin"] },
		});
		assert.isTrue(selected["node_modules/root-plugin"].native.included);
		assert.isFalse(selected["node_modules/root-plugin"].bundlerConfig.included);
		assert.equal(
			selected["node_modules/core"].native.reason,
			"not in nativeDependencies",
		);

		assert.equal(
			scan({ ignoredDependencies: ["core"] })["node_modules/core"].native
				.reason,
			"in ignoredNativeDependencies",
		);
	});

	it("applies the bundler config of a devDependency, but not its native code", () => {
		writePackage("apps/mobile", { devDependencies: { "root-plugin": "1" } });

		const plugin = scan()["node_modules/root-plugin"];
		assert.isTrue(plugin.bundlerConfig.included);
		assert.equal(plugin.native.reason, "only in devDependencies");
	});

	it("names the package that brings in one nothing lists", () => {
		writePackage("node_modules/helper", {
			name: "helper",
			dependencies: { nested: "1" },
		});
		writePackage("apps/mobile", { dependencies: { helper: "1" } });
		writePlugin("node_modules/nested", "nested", [
			"platforms/ios/a.swift",
			"nativescript.vite.mjs",
		]);

		const { requiredBy, native, bundlerConfig } = scan()["node_modules/nested"];
		assert.equal(requiredBy, "helper");
		assert.isTrue(native.included);
		assert.deepStrictEqual(bundlerConfig, { bundlers: ["vite"] });
	});

	it("judges bundler configs by the bundler the app uses", () => {
		writePackage("node_modules/vite-only", { name: "vite-only" }, [
			"nativescript.vite.mjs",
		]);
		const getIncluded = (bundler: string) => {
			const plugins = scan({ bundler });
			return ["root-plugin", "vite-only"].map(
				(name) => plugins[`node_modules/${name}`].bundlerConfig.included,
			);
		};

		assert.deepStrictEqual(getIncluded("webpack"), [false, undefined]);
		assert.deepStrictEqual(getIncluded("rspack"), [false, undefined]);
		assert.deepStrictEqual(getIncluded("vite"), [undefined, false]);
	});

	it("names the version the app uses when there are several", () => {
		writePlugin(
			"apps/mobile/node_modules/core",
			"core",
			["platforms/android/core.aar"],
			{ version: "2.0.0" },
		);

		const plugins = scan();
		assert.isTrue(plugins["apps/mobile/node_modules/core"].native.included);
		assert.equal(
			plugins["node_modules/core"].native.reason,
			"the app uses 2.0.0 instead",
		);
	});

	it("finds installed packages that no package.json leads to", () => {
		writePlugin("node_modules/@scope/unlisted", "@scope/unlisted", [
			"platforms/ios/a.swift",
		]);

		assert.property(scan(), "node_modules/@scope/unlisted");
	});

	it("finds packages pnpm doesn't link at the top", () => {
		const store = "node_modules/.pnpm";
		writePackage(`${store}/helper@1/node_modules/helper`, {
			name: "helper",
			dependencies: { nested: "1" },
		});
		writePlugin(`${store}/nested@1/node_modules/nested`, "nested", [
			"platforms/ios/a.swift",
		]);
		const link = (target: string, file: string) =>
			fs.symlinkSync(
				path.join(workspaceDir, store, target),
				path.join(workspaceDir, file),
				"junction",
			);
		link(
			"nested@1/node_modules/nested",
			`${store}/helper@1/node_modules/nested`,
		);
		link("helper@1/node_modules/helper", "node_modules/helper");
		writePackage("apps/mobile", { dependencies: { helper: "1" } });

		assert.equal(
			scan()[`${store}/nested@1/node_modules/nested`].requiredBy,
			"helper",
		);
	});

	it("finds a plugin whose only native code is Swift packages", () => {
		writePlugin("node_modules/swift", "swift", []);
		write(
			"node_modules/swift/nativescript.config.ts",
			"export default { ios: { SPMPackages: [] } }",
		);

		assert.deepStrictEqual(scan()["node_modules/swift"].native.platforms, [
			"ios",
		]);
	});

	it("leaves out the app itself, and packages that aren't NativeScript plugins", () => {
		writePlugin("apps/mobile", "mobile", ["platforms/android/build.gradle"]);
		fs.symlinkSync(
			path.join(workspaceDir, "apps/mobile"),
			path.join(workspaceDir, "node_modules/mobile"),
			"junction",
		);
		writePackage("node_modules/other", { name: "other" }, [
			"platforms/android/a.aar",
		]);
		write("node_modules/broken/package.json", "{");

		assert.sameMembers(Object.keys(scan()), [
			"node_modules/core",
			"node_modules/root-plugin",
		]);
	});
});
