import { assert } from "chai";
import * as path from "path";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "fs";
import { tmpdir } from "os";
import { createHash } from "crypto";
import Ajv2020, { ValidateFunction } from "ajv/dist/2020";
import { Yok } from "../../lib/common/yok";
import { FileSystem } from "../../lib/common/file-system";
import { AndroidProjectService } from "../../lib/services/android-project-service";
import { provide } from "../../lib/common/di";
import { AndroidPluginMirrorService } from "../../lib/contracts/internal/android-plugin-mirror-service";
import { AndroidPluginMirrorServiceImpl } from "../../lib/services/android/android-plugin-mirror-service";
import { AndroidPluginBuildService } from "../../lib/services/android-plugin-build-service";
import { NativeFileHashesMemo } from "../../lib/contracts/internal/native-file-hashes-memo";
import { NativeFileHashesMemoImpl } from "../../lib/services/native-file-hashes-memo";
import { IFileSystem } from "../../lib/common/declarations";
import { IDependencyData } from "../../lib/declarations";
import { IPluginData } from "../../lib/definitions/plugins";
import { IProjectData } from "../../lib/definitions/project";
import {
	IAndroidPluginBuildService,
	IPluginBuildOptions,
} from "../../lib/definitions/android-plugin-migrator";
import { INativeScriptGradleFacts } from "../../lib/definitions/gradle-facts";
import { toFactsPath } from "../../lib/services/android/gradle-facts";
import * as stubs from "../stubs";

const schemaPath = path.resolve(
	__dirname,
	"../../../gradle-api/schema/nativescript-gradle.schema.json",
);

interface IFixturePlugin {
	name: string;
	dependencies?: string[];
	nativeFiles?: { [relativePath: string]: string };
	native?: boolean;
}

describe("android plugin layout and Gradle facts", () => {
	let fs: IFileSystem;
	let service: AndroidProjectService;
	let projectDir: string;
	let platformDir: string;
	let dependencies: IDependencyData[];
	let buildAarCalls: IPluginBuildOptions[];
	let migrateIncludeGradleCalls: IPluginBuildOptions[];
	let outdatedAar: boolean;
	let buildAarError: Error;
	let migrateIncludeGradleError: Error;
	let memo: NativeFileHashesMemo;
	let logger: stubs.LoggerStub;

	const validateFacts = (() => {
		let validate: ValidateFunction;
		return (facts: unknown) => {
			if (!validate) {
				const ajv = new Ajv2020({ allErrors: true });
				validate = ajv.compile(JSON.parse(readFileSync(schemaPath, "utf8")));
			}
			const valid = validate(facts);
			assert.isTrue(valid, JSON.stringify(validate.errors, null, 2));
		};
	})();

	function createProjectData(pluginBuildLocation?: unknown): IProjectData {
		return <IProjectData>(<unknown>{
			projectDir,
			platformsDir: path.join(projectDir, "platforms"),
			nsConfig:
				pluginBuildLocation === undefined
					? {}
					: { android: { pluginBuildLocation } },
			ignoredDependencies: [],
			getAppDirectoryPath: () => path.join(projectDir, "src"),
			getAppResourcesDirectoryPath: () =>
				path.join(projectDir, "App_Resources"),
		});
	}

	function addPlugin(plugin: IFixturePlugin): IDependencyData {
		const directory = path.join(projectDir, "node_modules", plugin.name);
		const nativescript =
			plugin.native === false ? {} : { platforms: { android: "8.0.0" } };
		fs.writeJson(path.join(directory, "package.json"), {
			name: plugin.name,
			version: "1.0.0",
			nativescript,
		});
		for (const [file, content] of Object.entries(plugin.nativeFiles ?? {})) {
			fs.writeFile(
				path.join(directory, "platforms", "android", ...file.split("/")),
				content,
			);
		}

		const dependency = <IDependencyData>{
			name: plugin.name,
			directory,
			depth: 0,
			version: "1.0.0",
			nativescript,
			dependencies: plugin.dependencies ?? [],
		};
		dependencies.push(dependency);
		return dependency;
	}

	function pluginData(name: string): IPluginData {
		const directory = path.join(projectDir, "node_modules", name);
		return <IPluginData>(<unknown>{
			name,
			fullPath: directory,
			pluginPlatformsFolderPath: (platform: string) =>
				path.join(directory, "platforms", platform),
		});
	}

	function writeTempBuild(name: string, builtFor: string, content: string) {
		const tempProjectDir = path.join(
			projectDir,
			"platforms",
			"tempPlugin",
			name,
		);
		fs.writeFile(
			path.join(tempProjectDir, "build.gradle"),
			`project.ext.PLUGIN_NAME = "${builtFor}"\n`,
		);
		fs.writeFile(
			path.join(
				tempProjectDir,
				"build",
				"outputs",
				"aar",
				`${name}-release.aar`,
			),
			content,
		);
	}

	const readFacts = (): INativeScriptGradleFacts =>
		fs.readJson(path.join(platformDir, "nativescript-gradle.json"));
	const readDependenciesJson = () =>
		fs.readText(path.join(platformDir, "dependencies.json"));
	const dependenciesJsonSha256 = () =>
		createHash("sha256")
			.update(readFileSync(path.join(platformDir, "dependencies.json")))
			.digest("hex");

	beforeEach(() => {
		projectDir = realpathSync(
			mkdtempSync(path.join(tmpdir(), "gradle-facts-")),
		);
		platformDir = path.join(projectDir, "platforms", "android");
		dependencies = [];
		buildAarCalls = [];
		migrateIncludeGradleCalls = [];
		outdatedAar = false;
		buildAarError = null;
		migrateIncludeGradleError = null;

		const injector = new Yok();
		injector.register("injector", injector);
		injector.register("fs", FileSystem);
		injector.register("logger", stubs.LoggerStub);
		injector.register("errors", stubs.ErrorsStub);
		injector.register("options", {});
		injector.register("staticConfig", { version: "9.9.9" });
		injector.register("projectDataService", {
			getRuntimePackage: () => ({
				name: "@nativescript/android",
				version: "9.0.0",
			}),
		});
		injector.register("nodeModulesDependenciesBuilder", {
			getProductionDependencies: () => dependencies,
		});
		injector.register("androidPluginBuildService", {
			buildAar: async (options: IPluginBuildOptions) => {
				buildAarCalls.push(options);
				if (buildAarError) {
					throw buildAarError;
				}
				return false;
			},
			migrateIncludeGradle: (options: IPluginBuildOptions) => {
				migrateIncludeGradleCalls.push(options);
				if (migrateIncludeGradleError) {
					throw migrateIncludeGradleError;
				}
				return false;
			},
			hasOutdatedAar: () => outdatedAar,
			hasAarSources: (platformsAndroidDirPath: string) =>
				(<IAndroidPluginBuildService>(
					injector.resolve("realAndroidPluginBuildService")
				)).hasAarSources(platformsAndroidDirPath),
			getStaleAars: (options: IPluginBuildOptions, dir?: string) =>
				(<IAndroidPluginBuildService>(
					injector.resolve("realAndroidPluginBuildService")
				)).getStaleAars(options, dir),
			getShippedBuildOutputAars: (options: IPluginBuildOptions) =>
				(<IAndroidPluginBuildService>(
					injector.resolve("realAndroidPluginBuildService")
				)).getShippedBuildOutputAars(options),
		});
		injector.register(
			"realAndroidPluginBuildService",
			AndroidPluginBuildService,
		);
		injector.register([
			provide(NativeFileHashesMemo, NativeFileHashesMemoImpl),
			provide(AndroidPluginMirrorService, AndroidPluginMirrorServiceImpl),
		]);
		for (const unused of [
			"childProcess",
			"hostInfo",
			"packageManager",
			"projectData",
			"hooksService",
			"watchIgnoreListService",
			"androidToolsInfo",
			"devicePlatformsConstants",
			"platformEnvironmentRequirements",
			"androidResourcesMigrationService",
			"filesHashService",
			"gradleCommandService",
			"gradleBuildService",
			"analyticsService",
		]) {
			injector.register(unused, {});
		}
		injector.register("androidProjectService", AndroidProjectService);

		fs = injector.resolve("fs");
		memo = injector.get(NativeFileHashesMemo);
		logger = injector.resolve("logger");
		service = injector.resolve("androidProjectService");
	});

	afterEach(() => {
		rmSync(projectDir, { recursive: true, force: true });
	});

	function addFixturePlugins() {
		addPlugin({
			name: "@nativescript/core",
			nativeFiles: { "include.gradle": "android {}" },
		});
		addPlugin({
			name: "@foo/plugin-x",
			dependencies: ["@nativescript/core", "lodash"],
			nativeFiles: {
				"AndroidManifest.xml": "<manifest/>",
				"libs/x.jar": "jar",
			},
		});
		addPlugin({
			name: "@bar/plugin-x",
			nativeFiles: { "res/values/strings.xml": "<resources/>" },
		});
		addPlugin({ name: "lodash", native: false });
	}

	describe("default mode", () => {
		it("writes the same dependencies.json as before", async () => {
			addPlugin({
				name: "nativescript-plugin",
				dependencies: ["@nativescript/core", "lodash"],
				nativeFiles: { "AndroidManifest.xml": "<manifest/>" },
			});
			addPlugin({
				name: "@nativescript/core",
				nativeFiles: { "include.gradle": "android {}" },
			});
			addPlugin({ name: "lodash", native: false });

			await service.beforePrepareAllPlugins(createProjectData(), dependencies);

			const relative = (name: string) =>
				path.relative(platformDir, path.join(projectDir, "node_modules", name));
			assert.equal(
				readDependenciesJson(),
				JSON.stringify(
					[
						{
							name: "@nativescript/core",
							directory: relative("@nativescript/core"),
							dependencies: [],
						},
						{
							name: "nativescript-plugin",
							directory: relative("nativescript-plugin"),
							dependencies: ["@nativescript/core"],
						},
					],
					null,
					4,
				),
			);
			assert.isFalse(fs.exists(path.join(platformDir, ".ns-plugins")));
		});

		it("writes facts that point at the packages and match the schema", async () => {
			addFixturePlugins();

			await service.beforePrepareAllPlugins(createProjectData(), dependencies);

			const facts = readFacts();
			validateFacts(facts);
			assert.deepStrictEqual(Object.keys(facts), [
				"schemaVersion",
				"minReaderSchemaVersion",
				"cli",
				"runtime",
				"capabilities",
				"dependenciesJson",
				"project",
				"plugins",
			]);
			assert.deepStrictEqual(facts, {
				schemaVersion: 1,
				minReaderSchemaVersion: 1,
				cli: { version: "9.9.9" },
				runtime: { name: "@nativescript/android", version: "9.0.0" },
				capabilities: [],
				dependenciesJson: { sha256: dependenciesJsonSha256() },
				project: {
					root: "../..",
					appDir: "../../src",
					appResourcesDir: "../../App_Resources",
				},
				plugins: [
					{
						name: "@nativescript/core",
						packageDir: "../../node_modules/@nativescript/core",
						nativeDir:
							"../../node_modules/@nativescript/core/platforms/android",
						aarName: "core",
						aar: "../../node_modules/@nativescript/core/platforms/android/core.aar",
						dependencies: [],
						options: {},
					},
					{
						name: "@foo/plugin-x",
						packageDir: "../../node_modules/@foo/plugin-x",
						nativeDir: "../../node_modules/@foo/plugin-x/platforms/android",
						aarName: "foo_plugin_x",
						aar: "../../node_modules/@foo/plugin-x/platforms/android/foo_plugin_x.aar",
						dependencies: ["@nativescript/core"],
						options: {},
					},
					{
						name: "@bar/plugin-x",
						packageDir: "../../node_modules/@bar/plugin-x",
						nativeDir: "../../node_modules/@bar/plugin-x/platforms/android",
						aarName: "bar_plugin_x",
						aar: "../../node_modules/@bar/plugin-x/platforms/android/bar_plugin_x.aar",
						dependencies: [],
						options: {},
					},
				],
			});
			assert.deepStrictEqual(
				JSON.parse(readDependenciesJson()).map((dep: any) => dep.name),
				facts.plugins.map((plugin) => plugin.name),
			);
		});

		it("does not rewrite unchanged facts", async () => {
			addFixturePlugins();
			const factsPath = path.join(platformDir, "nativescript-gradle.json");

			await service.beforePrepareAllPlugins(createProjectData(), dependencies);
			fs.utimes(factsPath, new Date(1_000_000), new Date(1_000_000));
			await service.beforePrepareAllPlugins(createProjectData(), dependencies);

			assert.equal(statSync(factsPath).mtime.getTime(), 1_000_000);
		});

		it("builds each plugin into its own package under its unique aar name", async () => {
			addFixturePlugins();
			const projectData = createProjectData();
			await service.beforePrepareAllPlugins(projectData, dependencies);

			await service.preparePluginNativeCode(
				pluginData("@foo/plugin-x"),
				projectData,
			);

			const nativeDir = path.join(
				projectDir,
				"node_modules",
				"@foo",
				"plugin-x",
				"platforms",
				"android",
			);
			assert.deepStrictEqual(buildAarCalls, [
				{
					gradlePath: undefined,
					gradleArgs: undefined,
					projectDir,
					pluginName: "@foo/plugin-x",
					platformsAndroidDirPath: nativeDir,
					aarOutputDir: nativeDir,
					tempPluginDirPath: path.join(projectDir, "platforms", "tempPlugin"),
					gradleFactsFile: path.join(platformDir, "nativescript-gradle.json"),
					aarName: "foo_plugin_x",
				},
			]);
			assert.equal(
				migrateIncludeGradleCalls[0].platformsAndroidDirPath,
				nativeDir,
			);
		});

		it("works out the aar names when plugins are prepared on their own", async () => {
			addFixturePlugins();

			await service.preparePluginNativeCode(
				pluginData("@bar/plugin-x"),
				createProjectData(),
			);

			assert.equal(buildAarCalls[0].aarName, "bar_plugin_x");
		});

		it("asks for a reprepare when the plugin's aar is outdated", async () => {
			addFixturePlugins();
			const projectData = createProjectData();
			await service.beforePrepareAllPlugins(projectData, dependencies);

			assert.isFalse(
				service.shouldRepreparePlugin(pluginData("@foo/plugin-x"), projectData),
			);
			outdatedAar = true;
			assert.isTrue(
				service.shouldRepreparePlugin(pluginData("@foo/plugin-x"), projectData),
			);
		});

		it("fails when two plugins cannot get distinct aar names", async () => {
			const manifest = { "AndroidManifest.xml": "<manifest/>" };
			addPlugin({ name: "@foo/plugin-x", nativeFiles: manifest });
			addPlugin({ name: "@foo/plugin_x", nativeFiles: manifest });

			await assert.isRejected(
				service.beforePrepareAllPlugins(createProjectData(), dependencies),
				/"@foo\/plugin-x" and "@foo\/plugin_x"/,
			);
		});

		it("gives a plugin without sources to build its short name, which clashes with nothing", async () => {
			addPlugin({
				name: "@foo/plugin-x",
				nativeFiles: { "AndroidManifest.xml": "<manifest/>" },
			});
			addPlugin({
				name: "@bar/plugin-x",
				nativeFiles: { "plugin_x.aar": "shipped" },
			});
			const projectData = createProjectData();

			await service.beforePrepareAllPlugins(projectData, dependencies);
			await service.preparePluginNativeCode(
				pluginData("@foo/plugin-x"),
				projectData,
			);

			const facts = readFacts();
			validateFacts(facts);
			assert.deepStrictEqual(
				Object.fromEntries(
					facts.plugins.map((plugin) => [plugin.name, plugin.aarName]),
				),
				{ "@foo/plugin-x": "plugin_x", "@bar/plugin-x": "plugin_x" },
			);
			assert.equal(buildAarCalls[0].aarName, "plugin_x");
		});

		it("prepares @nativescript/core and its native dependencies first without changing dependencies.json", async () => {
			const manifest = { "AndroidManifest.xml": "<manifest/>" };
			addPlugin({ name: "peer-plugin", nativeFiles: manifest });
			addPlugin({
				name: "other-plugin",
				dependencies: ["peer-plugin"],
				nativeFiles: manifest,
			});
			addPlugin({
				name: "@nativescript/core",
				dependencies: ["core-native-dep"],
				nativeFiles: { "include.gradle": "android {}" },
			});
			addPlugin({ name: "core-native-dep", nativeFiles: manifest });
			addPlugin({ name: "lodash", native: false });

			const prepareOrder = await service.beforePrepareAllPlugins(
				createProjectData(),
				dependencies,
			);

			assert.deepStrictEqual(
				prepareOrder.map((dep) => dep.name),
				[
					"lodash",
					"core-native-dep",
					"@nativescript/core",
					"peer-plugin",
					"other-plugin",
				],
			);
			assert.deepStrictEqual(
				JSON.parse(readDependenciesJson()).map((dep: any) => dep.name),
				[
					"peer-plugin",
					"other-plugin",
					"core-native-dep",
					"@nativescript/core",
				],
			);
		});

		it("forgets file hashes remembered by an earlier prepare", async () => {
			addFixturePlugins();
			const file = path.join(
				projectDir,
				"node_modules",
				"@nativescript/core",
				"platforms",
				"android",
				"include.gradle",
			);
			memo.remember(file, "stale");

			await service.beforePrepareAllPlugins(createProjectData(), dependencies);

			assert.isUndefined(memo.take(file));
		});
	});

	describe('pluginBuildLocation: "platforms"', () => {
		it("points dependencies.json and the facts at CLI-owned copies", async () => {
			addFixturePlugins();

			await service.beforePrepareAllPlugins(
				createProjectData("platforms"),
				dependencies,
			);

			assert.deepStrictEqual(JSON.parse(readDependenciesJson()), [
				{
					name: "@nativescript/core",
					directory: path.join(".ns-plugins", "core"),
					dependencies: [],
				},
				{
					name: "@foo/plugin-x",
					directory: path.join(".ns-plugins", "foo_plugin_x"),
					dependencies: ["@nativescript/core"],
				},
				{
					name: "@bar/plugin-x",
					directory: path.join(".ns-plugins", "bar_plugin_x"),
					dependencies: [],
				},
			]);

			const facts = readFacts();
			validateFacts(facts);
			assert.equal(facts.dependenciesJson.sha256, dependenciesJsonSha256());
			assert.deepStrictEqual(facts.plugins[1], {
				name: "@foo/plugin-x",
				packageDir: "../../node_modules/@foo/plugin-x",
				nativeDir: ".ns-plugins/foo_plugin_x/platforms/android",
				aarName: "foo_plugin_x",
				aar: ".ns-plugins/foo_plugin_x/platforms/android/foo_plugin_x.aar",
				dependencies: ["@nativescript/core"],
				options: {},
			});

			const mirrorDir = path.join(platformDir, ".ns-plugins", "foo_plugin_x");
			assert.equal(
				fs.readJson(path.join(mirrorDir, "package.json")).name,
				"@foo/plugin-x",
			);
			assert.equal(
				fs.readText(
					path.join(mirrorDir, "platforms", "android", "libs", "x.jar"),
				),
				"jar",
			);
		});

		it("builds from the package into the copy", async () => {
			addFixturePlugins();
			const projectData = createProjectData("platforms");
			await service.beforePrepareAllPlugins(projectData, dependencies);

			await service.preparePluginNativeCode(
				pluginData("@foo/plugin-x"),
				projectData,
			);

			const mirrorNativeDir = path.join(
				platformDir,
				".ns-plugins",
				"foo_plugin_x",
				"platforms",
				"android",
			);
			assert.deepInclude(buildAarCalls[0], {
				platformsAndroidDirPath: path.join(
					projectDir,
					"node_modules",
					"@foo",
					"plugin-x",
					"platforms",
					"android",
				),
				aarOutputDir: mirrorNativeDir,
				aarName: "foo_plugin_x",
				pluginBuildLocation: "platforms",
			});
			assert.sameMembers(
				migrateIncludeGradleCalls.map((call) => call.platformsAndroidDirPath),
				["core", "foo_plugin_x", "bar_plugin_x"].map((name) =>
					path.join(platformDir, ".ns-plugins", name, "platforms", "android"),
				),
			);
		});

		it("migrates the include.gradle of a copy without preparing the plugin", async () => {
			addPlugin({
				name: "@foo/plugin-x",
				nativeFiles: { "include.gradle": "dependencies {}" },
			});
			const projectData = createProjectData("platforms");
			const copies = () =>
				migrateIncludeGradleCalls.map((call) => call.platformsAndroidDirPath);
			const copy = path.join(
				platformDir,
				".ns-plugins",
				"plugin_x",
				"platforms",
				"android",
			);

			migrateIncludeGradleError = new Error("cannot write");
			await assert.isRejected(
				service.beforePrepareAllPlugins(projectData, dependencies),
				/cannot write/,
			);
			migrateIncludeGradleError = null;
			await service.beforePrepareAllPlugins(projectData, dependencies);
			assert.deepStrictEqual(copies(), [copy, copy]);

			await service.beforePrepareAllPlugins(projectData, dependencies);
			await service.preparePluginNativeCode(
				pluginData("@foo/plugin-x"),
				projectData,
			);
			assert.deepStrictEqual(copies(), [copy, copy]);
		});

		it("gives every copy its own directory, also for plugins without sources to build", async () => {
			addPlugin({
				name: "@foo/plugin-x",
				nativeFiles: { "AndroidManifest.xml": "<manifest/>" },
			});
			addPlugin({
				name: "@bar/plugin-x",
				nativeFiles: { "plugin_x.aar": "shipped" },
			});
			const projectData = createProjectData("platforms");

			await service.beforePrepareAllPlugins(projectData, dependencies);
			await service.preparePluginNativeCode(
				pluginData("@foo/plugin-x"),
				projectData,
			);

			assert.sameMembers(
				JSON.parse(readDependenciesJson()).map((dep: any) => dep.directory),
				[
					path.join(".ns-plugins", "foo_plugin_x"),
					path.join(".ns-plugins", "bar_plugin_x"),
				],
			);
			const facts = readFacts();
			validateFacts(facts);
			assert.equal(
				facts.plugins.find((plugin) => plugin.name === "@foo/plugin-x").aar,
				".ns-plugins/foo_plugin_x/platforms/android/plugin_x.aar",
			);
			assert.deepInclude(buildAarCalls[0], {
				aarName: "plugin_x",
				aarOutputDir: path.join(
					platformDir,
					".ns-plugins",
					"foo_plugin_x",
					"platforms",
					"android",
				),
			});
		});

		it("asks for a reprepare of plugins whose copy changed until they are prepared", async () => {
			addFixturePlugins();
			const projectData = createProjectData("platforms");
			const foo = pluginData("@foo/plugin-x");

			await service.beforePrepareAllPlugins(projectData, dependencies);
			assert.isTrue(service.shouldRepreparePlugin(foo, projectData));

			await service.preparePluginNativeCode(foo, projectData);
			assert.isFalse(service.shouldRepreparePlugin(foo, projectData));

			await service.beforePrepareAllPlugins(projectData, dependencies);
			assert.isFalse(service.shouldRepreparePlugin(foo, projectData));
		});

		it("skips plugins that Gradle does not read", async () => {
			addFixturePlugins();
			fs.writeFile(
				path.join(
					projectDir,
					"node_modules",
					"lodash",
					"platforms",
					"android",
					"AndroidManifest.xml",
				),
				"<manifest/>",
			);
			const projectData = createProjectData("platforms");
			await service.beforePrepareAllPlugins(projectData, dependencies);

			await service.preparePluginNativeCode(pluginData("lodash"), projectData);

			assert.deepStrictEqual(buildAarCalls, []);
		});

		it('drops the copies when switched back to "node_modules"', async () => {
			addFixturePlugins();
			await service.beforePrepareAllPlugins(
				createProjectData("platforms"),
				dependencies,
			);
			assert.isTrue(fs.exists(path.join(platformDir, ".ns-plugins")));

			await service.beforePrepareAllPlugins(
				createProjectData("node_modules"),
				dependencies,
			);

			assert.isFalse(fs.exists(path.join(platformDir, ".ns-plugins")));
			validateFacts(readFacts());
			assert.equal(
				readFacts().plugins[0].nativeDir,
				"../../node_modules/@nativescript/core/platforms/android",
			);
		});

		it("remembers the hashes of the plugins' native files for this prepare", async () => {
			addFixturePlugins();
			const upstream = (...parts: string[]) =>
				path.join(projectDir, "node_modules", "@foo", "plugin-x", ...parts);
			const manifest = upstream("platforms", "android", "AndroidManifest.xml");

			await service.beforePrepareAllPlugins(
				createProjectData("platforms"),
				dependencies,
			);

			assert.equal(memo.take(manifest), await fs.getFileShasum(manifest));
			assert.isUndefined(memo.take(manifest));
			assert.isUndefined(memo.take(upstream("package.json")));
		});

		it("rebuilds a plugin whose copy changed on the next prepare when its build failed", async () => {
			addFixturePlugins();
			const projectData = createProjectData("platforms");
			const foo = pluginData("@foo/plugin-x");
			await service.beforePrepareAllPlugins(projectData, dependencies);

			buildAarError = new Error("Gradle failed");
			await assert.isRejected(
				service.preparePluginNativeCode(foo, projectData),
				/Gradle failed/,
			);
			await service.beforePrepareAllPlugins(projectData, dependencies);
			assert.isTrue(service.shouldRepreparePlugin(foo, projectData));

			buildAarError = null;
			await service.preparePluginNativeCode(foo, projectData);
			await service.beforePrepareAllPlugins(projectData, dependencies);
			assert.isFalse(service.shouldRepreparePlugin(foo, projectData));
		});

		describe("aars under another of a plugin's candidate names", () => {
			const manifest = { "AndroidManifest.xml": "<manifest/>" };
			const mirroredAar = (mirrorName: string, aar: string) =>
				path.join(
					platformDir,
					".ns-plugins",
					mirrorName,
					"platforms",
					"android",
					aar,
				);

			const prepare = () =>
				service.beforePrepareAllPlugins(
					createProjectData("platforms"),
					dependencies,
				);

			it("copies the aar a prebuilt-only plugin ships under the name another plugin now builds", async () => {
				addPlugin({
					name: "@foo/plugin-x",
					nativeFiles: { "plugin_x.aar": "shipped", "include.gradle": "" },
				});
				addPlugin({ name: "plugin-x", nativeFiles: manifest });
				writeTempBuild("plugin_x", "plugin-x", "built for plugin-x");

				await prepare();

				assert.equal(
					fs.readText(mirroredAar("foo_plugin_x", "plugin_x.aar")),
					"shipped",
				);
			});

			it("leaves out an aar under the short name of a plugin it builds", async () => {
				addPlugin({
					name: "@foo/plugin-x",
					nativeFiles: { ...manifest, "plugin_x.aar": "shipped" },
				});
				addPlugin({ name: "plugin-x", nativeFiles: manifest });
				writeTempBuild("plugin_x", "plugin-x", "built for plugin-x");

				await prepare();

				assert.isFalse(fs.exists(mirroredAar("foo_plugin_x", "plugin_x.aar")));
				assert.isTrue(
					fs.exists(mirroredAar("foo_plugin_x", "AndroidManifest.xml")),
				);
			});

			it("leaves out every clashing plugin's old aar after an upgrade", async () => {
				for (const name of ["@foo/plugin-x", "@bar/plugin-x"]) {
					addPlugin({
						name,
						nativeFiles: { ...manifest, "plugin_x.aar": "old" },
					});
				}
				writeTempBuild("plugin_x", "@bar/plugin-x", "old");

				await prepare();

				for (const mirrorName of ["foo_plugin_x", "bar_plugin_x"]) {
					assert.isFalse(fs.exists(mirroredAar(mirrorName, "plugin_x.aar")));
				}
			});

			for (const { title, previousBuild } of [
				{ title: "identical to", previousBuild: "previous build" },
				{ title: "different from", previousBuild: "another build" },
			]) {
				it(`leaves out a scope-qualified aar ${title} the plugin's previous build output`, async () => {
					addPlugin({
						name: "@foo/plugin-x",
						nativeFiles: { ...manifest, "foo_plugin_x.aar": "previous build" },
					});
					writeTempBuild("foo_plugin_x", "@foo/plugin-x", previousBuild);

					await prepare();

					assert.isFalse(
						fs.exists(mirroredAar("plugin_x", "foo_plugin_x.aar")),
					);
				});
			}

			for (const { title, writeTemp } of [
				{ title: "without a previous build output", writeTemp: () => {} },
				{
					title: "whose temp project another plugin built",
					writeTemp: () =>
						writeTempBuild("foo_plugin_x", "@other/plugin", "shipped"),
				},
			]) {
				it(`copies a scope-qualified aar ${title}`, async () => {
					addPlugin({
						name: "@foo/plugin-x",
						nativeFiles: { ...manifest, "foo_plugin_x.aar": "shipped" },
					});
					writeTemp();

					await prepare();

					assert.equal(
						fs.readText(mirroredAar("plugin_x", "foo_plugin_x.aar")),
						"shipped",
					);
				});
			}
		});
	});

	describe("aars a package ships under a name the CLI builds", () => {
		const manifest = { "AndroidManifest.xml": "<manifest/>" };
		const shippedWarning = (pluginName: string, file: string) =>
			`${pluginName} ships platforms/android/${file}, which looks like an aar the NativeScript CLI builds from the plugin's sources. The CLI replaces it with its own build. Plugin authors: leave it out of the published package (package.json "files" or .npmignore).\n`;

		for (const pluginBuildLocation of ["node_modules", "platforms"]) {
			it(`warns about a shipped short-name aar of a plugin with sources (${pluginBuildLocation})`, async () => {
				addPlugin({
					name: "plugin-x",
					nativeFiles: { ...manifest, "plugin_x.aar": "shipped" },
				});

				await service.beforePrepareAllPlugins(
					createProjectData(pluginBuildLocation),
					dependencies,
				);

				assert.equal(
					logger.warnOutput,
					shippedWarning("plugin-x", "plugin_x.aar"),
				);
			});
		}

		it("does not warn about this project's previous build of the plugin", async () => {
			addPlugin({
				name: "plugin-x",
				nativeFiles: { ...manifest, "plugin_x.aar": "built" },
			});
			writeTempBuild("plugin_x", "plugin-x", "built");

			await service.beforePrepareAllPlugins(createProjectData(), dependencies);

			assert.equal(logger.warnOutput, "");
		});

		it("does not warn about the aars of a plugin without sources to build", async () => {
			addPlugin({
				name: "plugin-x",
				nativeFiles: { "plugin_x.aar": "shipped", "include.gradle": "" },
			});

			await service.beforePrepareAllPlugins(createProjectData(), dependencies);

			assert.equal(logger.warnOutput, "");
		});

		it('compares the package, not its copy, with the previous build in "platforms" mode', async () => {
			addPlugin({
				name: "plugin-x",
				nativeFiles: { ...manifest, "plugin_x.aar": "shipped" },
			});
			writeTempBuild("plugin_x", "plugin-x", "built");
			fs.writeFile(
				path.join(
					platformDir,
					".ns-plugins",
					"plugin_x",
					"platforms",
					"android",
					"plugin_x.aar",
				),
				"built",
			);

			await service.beforePrepareAllPlugins(
				createProjectData("platforms"),
				dependencies,
			);

			assert.equal(
				logger.warnOutput,
				shippedWarning("plugin-x", "plugin_x.aar"),
			);
		});

		it("warns once about every such aar of a plugin", async () => {
			addPlugin({
				name: "@foo/plugin-x",
				nativeFiles: {
					...manifest,
					"plugin_x.aar": "shipped",
					"foo_plugin_x.aar": "shipped",
				},
			});
			addPlugin({ name: "plugin-x", nativeFiles: manifest });

			await service.beforePrepareAllPlugins(createProjectData(), dependencies);

			assert.equal(
				logger.warnOutput,
				`@foo/plugin-x ships platforms/android/foo_plugin_x.aar and platforms/android/plugin_x.aar, which look like aars the NativeScript CLI builds from the plugin's sources. The CLI replaces them with its own build. Plugin authors: leave them out of the published package (package.json "files" or .npmignore).\n`,
			);
		});
	});

	describe("toFactsPath", () => {
		it("is relative to the facts file, with forward slashes", () => {
			assert.equal(
				toFactsPath(
					"C:\\app\\platforms\\android",
					"C:\\app\\node_modules\\x",
					path.win32,
				),
				"../../node_modules/x",
			);
		});

		it("is absolute, with forward slashes, when there is no relative path", async () => {
			const factsPath = toFactsPath(
				"C:\\app\\platforms\\android",
				"D:\\shared\\node_modules\\x",
				path.win32,
			);
			assert.equal(factsPath, "D:/shared/node_modules/x");

			addFixturePlugins();
			await service.beforePrepareAllPlugins(createProjectData(), dependencies);
			const facts = readFacts();
			facts.plugins[0].packageDir = factsPath;
			validateFacts(facts);
		});
	});

	describe("invalid pluginBuildLocation", () => {
		it("fails prepare and names the allowed values", async () => {
			addFixturePlugins();

			await assert.isRejected(
				service.beforePrepareAllPlugins(createProjectData(true), dependencies),
				/Invalid value true for android\.pluginBuildLocation .*"node_modules" or "platforms"/,
			);
			assert.isFalse(fs.exists(path.join(platformDir, "dependencies.json")));
		});
	});
});
