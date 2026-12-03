import { AndroidPluginBuildService } from "../../lib/services/android-plugin-build-service";
import { assert } from "chai";
import {
	INCLUDE_GRADLE_NAME,
	AndroidBuildDefaults,
	PLUGIN_BUILD_DATA_FILENAME,
} from "../../lib/constants";
import { getShortPluginName } from "../../lib/common/helpers";
import * as FsLib from "../../lib/common/file-system";
import * as path from "path";
import * as stubs from "../stubs";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import {
	IFileSystem,
	ISpawnResult,
	IStringDictionary,
} from "../../lib/common/declarations";
import { IPluginBuildOptions } from "../../lib/definitions/android-plugin-migrator";
import { IInjector } from "../../lib/common/definitions/yok";
import { IFilesHashService } from "../../lib/definitions/files-hash-service";

describe("androidPluginBuildService", () => {
	const pluginName = "my-plugin";
	const shortPluginName = getShortPluginName(pluginName);
	let spawnFromEventCalled = false;
	let failGradleBuild = false;
	let ignoredFiles: string[] = [];
	let hashedFiles: string[] = [];
	let lastGradleArgs: string[] = [];
	let fs: IFileSystem;
	let androidBuildPluginService: AndroidPluginBuildService;
	let tempFolder: string;
	let pluginFolder: string;

	function setup(options?: {
		addManifest?: boolean;
		addResFolder?: boolean;
		addAssetsFolder?: boolean;
		addIncludeGradle?: boolean;
		addLegacyIncludeGradle?: boolean;
		addProjectDir?: boolean;
		addProjectRuntime?: boolean;
		latestRuntimeGradleVersion?: string;
		latestRuntimeGradleAndroidVersion?: string;
		projectRuntimeGradleVersion?: string;
		projectRuntimeGradleAndroidVersion?: string;
		addPreviousBuildInfo?: boolean;
		hasChangesInShasums?: boolean;
	}): IPluginBuildOptions {
		options = options || {};
		spawnFromEventCalled = false;
		tempFolder = mkdtempSync(
			path.join(tmpdir(), "androidPluginBuildService-temp-"),
		);
		pluginFolder = mkdtempSync(
			path.join(tmpdir(), "androidPluginBuildService-plugin-"),
		);
		createTestInjector(options);
		setupPluginFolders(options);

		return {
			platformsAndroidDirPath: pluginFolder,
			pluginName: pluginName,
			aarOutputDir: pluginFolder,
			tempPluginDirPath: tempFolder,
			projectDir: options.addProjectDir ? pluginFolder : null,
		};
	}

	function createTestInjector(options: {
		addProjectRuntime?: boolean;
		latestRuntimeGradleVersion?: string;
		latestRuntimeGradleAndroidVersion?: string;
		projectRuntimeGradleVersion?: string;
		projectRuntimeGradleAndroidVersion?: string;
		hasChangesInShasums?: boolean;
	}): void {
		const testInjector: IInjector = new stubs.InjectorStub();
		failGradleBuild = false;
		testInjector.register("fs", FsLib.FileSystem);
		testInjector.register("childProcess", {
			spawnFromEvent: async (
				command: string,
				args: string[],
			): Promise<ISpawnResult> => {
				if (failGradleBuild) {
					throw new Error("Gradle build failed");
				}
				lastGradleArgs = args;
				const pluginDir = args[args.indexOf("-p") + 1];
				const aar = path.join(
					pluginDir,
					"build",
					"outputs",
					"aar",
					`${path.basename(pluginDir)}-release.aar`,
				);
				fs.writeFile(aar, "");
				spawnFromEventCalled = command.indexOf("gradlew") !== -1;
				return null;
			},
		});
		testInjector.register("packageManager", setupNpm(options));
		testInjector.register("projectData", stubs.ProjectDataStub);
		testInjector.register("filesHashService", <IFilesHashService>{
			generateHashes: async (files: string[]): Promise<IStringDictionary> => {
				hashedFiles = files;
				return {};
			},
			getChanges: async (
				files: string[],
				oldHashes: IStringDictionary,
			): Promise<IStringDictionary> => ({}),
			hasChangesInShasums: (
				oldHashes: IStringDictionary,
				newHashes: IStringDictionary,
			): boolean => !!options.hasChangesInShasums,
		});

		ignoredFiles = [];
		testInjector.register("watchIgnoreListService", {
			addFileToIgnoreList: (file: string) => ignoredFiles.push(file),
		});

		fs = testInjector.resolve("fs");
		androidBuildPluginService = testInjector.resolve<AndroidPluginBuildService>(
			AndroidPluginBuildService,
		);

		// initialize dummy projectData
		const projectData = testInjector.resolve("projectData");
		projectData.initializeProjectData("test-project");
	}

	function setupNpm(options: {
		latestRuntimeGradleVersion?: string;
		latestRuntimeGradleAndroidVersion?: string;
		projectRuntimeGradleVersion?: string;
		projectRuntimeGradleAndroidVersion?: string;
		addProjectRuntime?: boolean;
	}): any {
		return {
			getRegistryPackageData: async (packageName: string): Promise<any> => {
				const result: any = [];
				result["dist-tags"] = { latest: "4.1.2" };
				result.versions = [];
				result.versions["1.0.0"] = {
					name: packageName,
					gradle: {
						version: options.projectRuntimeGradleVersion,
						android: options.projectRuntimeGradleAndroidVersion,
					},
				};
				result.versions["4.1.2"] = {
					name: packageName,
					gradle: {
						version: options.latestRuntimeGradleVersion,
						android: options.latestRuntimeGradleAndroidVersion,
					},
				};

				return result;
			},
			view: async (packageName: string, config: any): Promise<any> => {
				let result: any = null;
				if (config && config.gradle) {
					const packageNameParts = packageName.split("@");
					const packageVersion = packageNameParts[packageNameParts.length - 1];
					switch (packageVersion) {
						case "1.0.0":
							result = {
								version: options.projectRuntimeGradleVersion,
								android: options.projectRuntimeGradleAndroidVersion,
							};
							break;
						case "4.1.2":
							result = {
								version: options.latestRuntimeGradleVersion,
								android: options.latestRuntimeGradleAndroidVersion,
							};
							break;
					}
				}

				if (config && config["dist-tags"]) {
					result = {
						latest: "4.1.2",
					};
				}

				return result;
			},
		};
	}

	function setupPluginFolders(options: {
		addManifest?: boolean;
		addResFolder?: boolean;
		addAssetsFolder?: boolean;
		addIncludeGradle?: boolean;
		addLegacyIncludeGradle?: boolean;
		addPreviousBuildInfo?: boolean;
	}) {
		const validAndroidManifestContent = `<?xml version="1.0" encoding="UTF-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
</manifest>`;
		const validStringsXmlContent = `<?xml version="1.0" encoding="utf-8"?>
<resources>
	<string
		name="string_name"
		>text_string</string>
</resources>`;
		const validIncludeGradleContent =
			`android {` +
			(options.addLegacyIncludeGradle
				? `
	productFlavors {
		"nativescript-pro-ui" {
			dimension "nativescript-pro-ui"
		}
	}`
				: ``) +
			`
}

def supportVersion = project.hasProperty("supportVersion") ? project.supportVersion : "23.3.0"

dependencies {
	compile "com.android.support:appcompat-v7:$supportVersion"
	compile "com.android.support:recyclerview-v7:$supportVersion"
	compile "com.android.support:design:$supportVersion"
}`;

		if (options.addManifest) {
			fs.writeFile(
				path.join(pluginFolder, "AndroidManifest.xml"),
				validAndroidManifestContent,
			);
		}

		if (options.addResFolder) {
			const valuesFolder = path.join(pluginFolder, "res", "values");
			fs.createDirectory(valuesFolder);
			fs.writeFile(
				path.join(valuesFolder, "strings.xml"),
				validStringsXmlContent,
			);
		}

		if (options.addAssetsFolder) {
			const imagesFolder = path.join(pluginFolder, "assets", "images");
			fs.createDirectory(imagesFolder);
			fs.writeFile(path.join(imagesFolder, "myicon.png"), "123");
		}

		if (options.addLegacyIncludeGradle || options.addIncludeGradle) {
			fs.writeFile(
				path.join(pluginFolder, INCLUDE_GRADLE_NAME),
				validIncludeGradleContent,
			);
		}

		if (options.addPreviousBuildInfo) {
			const pluginBuildDir = path.join(tempFolder, "my_plugin");
			fs.ensureDirectoryExists(pluginBuildDir);
			fs.writeFile(path.join(pluginBuildDir, PLUGIN_BUILD_DATA_FILENAME), "{}");
			fs.writeFile(path.join(pluginFolder, "my_plugin.aar"), "{}");
		}
	}

	describe("buildAar", () => {
		it("builds aar when all supported files are in the plugin", async () => {
			const config: IPluginBuildOptions = setup({
				addManifest: true,
				addResFolder: true,
				addAssetsFolder: true,
			});

			await androidBuildPluginService.buildAar(config);

			assert.isTrue(spawnFromEventCalled);
		});

		it("does not build aar when there are no supported files in the plugin", async () => {
			const config: IPluginBuildOptions = setup();

			await androidBuildPluginService.buildAar(config);

			assert.isFalse(spawnFromEventCalled);
		});

		it("builds aar when there are res and assets folders", async () => {
			const config: IPluginBuildOptions = setup({
				addResFolder: true,
				addAssetsFolder: true,
			});

			await androidBuildPluginService.buildAar(config);

			assert.isTrue(spawnFromEventCalled);
		});

		it("builds aar when there is an android manifest", async () => {
			const config: IPluginBuildOptions = setup({
				addManifest: true,
			});

			await androidBuildPluginService.buildAar(config);

			assert.isTrue(spawnFromEventCalled);
		});

		it("builds aar when plugin is already build and source files have changed since last buid", async () => {
			const config: IPluginBuildOptions = setup({
				addManifest: true,
				addPreviousBuildInfo: true,
				hasChangesInShasums: true,
			});

			await androidBuildPluginService.buildAar(config);

			assert.isTrue(spawnFromEventCalled);
		});

		it("does not build aar when plugin is already build and source files have not changed", async () => {
			const config: IPluginBuildOptions = setup({
				addManifest: true,
				addPreviousBuildInfo: true,
			});

			await androidBuildPluginService.buildAar(config);

			assert.isFalse(spawnFromEventCalled);
		});

		it("rebuilds into an output dir the previous build was not copied to", async () => {
			const config: IPluginBuildOptions = setup({ addManifest: true });
			const mirrorConfig: IPluginBuildOptions = {
				...config,
				aarOutputDir: mkdtempSync(path.join(tmpdir(), "aar-mirror-")),
				pluginBuildLocation: "platforms",
			};

			assert.isTrue(await androidBuildPluginService.buildAar(config));
			assert.isTrue(await androidBuildPluginService.buildAar(mirrorConfig));
			assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));

			spawnFromEventCalled = false;
			assert.isTrue(await androidBuildPluginService.buildAar(config));
			assert.isTrue(spawnFromEventCalled);
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));

			spawnFromEventCalled = false;
			assert.isFalse(await androidBuildPluginService.buildAar(config));
			assert.isFalse(spawnFromEventCalled);
		});

		it("retries a rebuild for another output dir that failed", async () => {
			const config: IPluginBuildOptions = setup({ addManifest: true });
			const mirrorConfig: IPluginBuildOptions = {
				...config,
				aarOutputDir: mkdtempSync(path.join(tmpdir(), "aar-mirror-")),
				pluginBuildLocation: "platforms",
			};
			assert.isTrue(await androidBuildPluginService.buildAar(mirrorConfig));
			fs.writeFile(path.join(pluginFolder, `${shortPluginName}.aar`), "old");

			failGradleBuild = true;
			await assert.isRejected(
				androidBuildPluginService.buildAar(config),
				/Gradle build failed/,
			);
			failGradleBuild = false;

			assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));
			spawnFromEventCalled = false;
			assert.isTrue(await androidBuildPluginService.buildAar(config));
			assert.isTrue(spawnFromEventCalled);
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));

			spawnFromEventCalled = false;
			assert.isFalse(await androidBuildPluginService.buildAar(config));
			assert.isFalse(spawnFromEventCalled);
		});

		it("takes a build record without an output dir as a build into the plugin's platforms/android", async () => {
			const config: IPluginBuildOptions = setup({
				addManifest: true,
				addPreviousBuildInfo: true,
			});
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));

			const otherOutputDir = mkdtempSync(path.join(tmpdir(), "aar-output-"));
			fs.writeFile(path.join(otherOutputDir, `${shortPluginName}.aar`), "{}");
			const otherConfig = { ...config, aarOutputDir: otherOutputDir };
			assert.isTrue(androidBuildPluginService.hasOutdatedAar(otherConfig));
			assert.isTrue(await androidBuildPluginService.buildAar(otherConfig));
		});

		it("builds aar with the latest runtime gradle versions when no project dir is specified", async () => {
			const expectedGradleVersion = "4.4";
			const expectedAndroidVersion = "4.5.6";
			const config: IPluginBuildOptions = setup({
				addManifest: true,
				latestRuntimeGradleVersion: expectedGradleVersion,
				latestRuntimeGradleAndroidVersion: expectedAndroidVersion,
			});

			await androidBuildPluginService.buildAar(config);
			const actualAndroidVersion = getGradleAndroidPluginVersion(
				expectedAndroidVersion,
			);
			const actualGradleVersion = getGradleVersion();

			assert.equal(actualAndroidVersion, expectedAndroidVersion);
			assert.equal(actualGradleVersion, expectedGradleVersion);
			assert.isTrue(spawnFromEventCalled);
		});

		it("builds aar with the latest runtime gradle versions when a project dir without runtime versions is specified", async () => {
			const expectedGradleVersion = "4.4";
			const expectedAndroidVersion = "4.5.6";
			const config: IPluginBuildOptions = setup({
				addManifest: true,
				addProjectDir: true,
				latestRuntimeGradleVersion: expectedGradleVersion,
				latestRuntimeGradleAndroidVersion: expectedAndroidVersion,
				addProjectRuntime: true,
				projectRuntimeGradleVersion: null,
				projectRuntimeGradleAndroidVersion: null,
			});

			await androidBuildPluginService.buildAar(config);
			const actualAndroidVersion = getGradleAndroidPluginVersion(
				expectedAndroidVersion,
			);
			const actualGradleVersion = getGradleVersion();

			assert.equal(actualGradleVersion, expectedGradleVersion);
			assert.equal(actualAndroidVersion, expectedAndroidVersion);
			assert.isTrue(spawnFromEventCalled);
		});

		it("builds aar with the specified runtime gradle versions when the project runtime has gradle versions", async () => {
			const expectedGradleVersion = "4.4.4";
			const expectedAndroidVersion = "5.5.5";
			const config: IPluginBuildOptions = setup({
				addManifest: true,
				addProjectDir: true,
				latestRuntimeGradleVersion: "4.4.4",
				latestRuntimeGradleAndroidVersion: "5.5.5",
				addProjectRuntime: true,
				projectRuntimeGradleVersion: expectedGradleVersion,
				projectRuntimeGradleAndroidVersion: expectedAndroidVersion,
			});

			await androidBuildPluginService.buildAar(config);
			const actualAndroidVersion = getGradleAndroidPluginVersion(
				expectedAndroidVersion,
			);
			const actualGradleVersion = getGradleVersion();

			assert.equal(actualGradleVersion, expectedGradleVersion);
			assert.equal(actualAndroidVersion, expectedAndroidVersion);
			assert.isTrue(spawnFromEventCalled);
		});

		it("builds aar with the hardcoded gradle versions when the project runtime and the latest runtime do not have versions specified", async () => {
			const config: IPluginBuildOptions = setup({
				addManifest: true,
				addProjectDir: true,
				latestRuntimeGradleVersion: null,
				latestRuntimeGradleAndroidVersion: null,
				addProjectRuntime: true,
				projectRuntimeGradleVersion: null,
				projectRuntimeGradleAndroidVersion: null,
			});

			await androidBuildPluginService.buildAar(config);
			const actualAndroidVersion = getGradleAndroidPluginVersion(
				AndroidBuildDefaults.GradleAndroidPluginVersion,
			);
			const actualGradleVersion = getGradleVersion();

			assert.equal(actualGradleVersion, AndroidBuildDefaults.GradleVersion);
			assert.equal(
				actualAndroidVersion,
				AndroidBuildDefaults.GradleAndroidPluginVersion,
			);
			assert.isTrue(spawnFromEventCalled);
		});
	});

	describe("aar names", () => {
		const scopedPluginName = "@foo/my-plugin";
		const qualifiedName = "foo_my_plugin";

		function setupScoped(
			overrides?: Partial<IPluginBuildOptions>,
		): IPluginBuildOptions {
			return {
				...setup({ addManifest: true }),
				pluginName: scopedPluginName,
				aarName: qualifiedName,
				...overrides,
			};
		}

		function writePreviousOutput(
			name: string,
			content: string,
			builtFor = scopedPluginName,
		) {
			fs.writeFile(
				path.join(tempFolder, name, "build.gradle"),
				`android {\n    project.ext.PLUGIN_NAME = "${builtFor}"\n}\n`,
			);
			fs.writeFile(
				path.join(
					tempFolder,
					name,
					"build",
					"outputs",
					"aar",
					`${name}-release.aar`,
				),
				content,
			);
		}

		it("uses aarName for the temp project, the aar and the namespace fallback", async () => {
			const config = setupScoped();

			assert.isTrue(await androidBuildPluginService.buildAar(config));

			const buildGradle = fs.readText(
				path.join(tempFolder, qualifiedName, "build.gradle"),
			);
			assert.include(
				buildGradle,
				`namespace "org.nativescript.${qualifiedName}"`,
			);
			assert.isTrue(fs.exists(path.join(pluginFolder, `${qualifiedName}.aar`)));
			assert.isFalse(fs.exists(path.join(tempFolder, shortPluginName)));
			assert.isFalse(
				fs.exists(path.join(pluginFolder, `${shortPluginName}.aar`)),
			);
			assert.deepStrictEqual(ignoredFiles, [
				path.join(pluginFolder, `${qualifiedName}.aar`),
			]);
		});

		it("does not hash the aar it builds or one it built under its other name", async () => {
			const config = setupScoped();
			for (const name of [shortPluginName, qualifiedName, "unrelated"]) {
				fs.writeFile(path.join(pluginFolder, `${name}.aar`), name);
			}

			await androidBuildPluginService.buildAar(config);

			assert.include(hashedFiles, path.join(pluginFolder, "unrelated.aar"));
			assert.notInclude(
				hashedFiles,
				path.join(pluginFolder, `${shortPluginName}.aar`),
			);
			assert.notInclude(
				hashedFiles,
				path.join(pluginFolder, `${qualifiedName}.aar`),
			);
		});

		it("deletes an aar under the plugin's short name whatever its content", async () => {
			const config = setupScoped();
			const staleAar = path.join(pluginFolder, `${shortPluginName}.aar`);
			fs.writeFile(staleAar, "not like any build output");
			assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));

			await androidBuildPluginService.buildAar(config);

			assert.isFalse(fs.exists(staleAar));
			assert.include(ignoredFiles, staleAar);
			assert.isTrue(fs.exists(path.join(pluginFolder, `${qualifiedName}.aar`)));
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));
		});

		it("keeps the short-name aar when the build fails", async () => {
			const config = setupScoped();
			const staleAar = path.join(pluginFolder, `${shortPluginName}.aar`);
			fs.writeFile(staleAar, "previous build");
			failGradleBuild = true;

			await assert.isRejected(
				androidBuildPluginService.buildAar(config),
				/Gradle build failed/,
			);

			assert.equal(fs.readText(staleAar), "previous build");
			assert.isFalse(
				fs.exists(path.join(pluginFolder, `${qualifiedName}.aar`)),
			);
			assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));
		});

		it("deletes the short-name aar only once the new aar is in place", async () => {
			const config = setupScoped();
			const newAar = path.join(pluginFolder, `${qualifiedName}.aar`);
			const staleAar = path.join(pluginFolder, `${shortPluginName}.aar`);
			fs.writeFile(staleAar, "previous build");
			const deleteFile = fs.deleteFile.bind(fs);
			const newAarExistedOnDelete: boolean[] = [];
			fs.deleteFile = (file: string) => {
				if (file === staleAar) {
					newAarExistedOnDelete.push(fs.exists(newAar));
				}
				deleteFile(file);
			};

			assert.isTrue(await androidBuildPluginService.buildAar(config));

			assert.deepStrictEqual(newAarExistedOnDelete, [true]);
			assert.isFalse(fs.exists(staleAar));
		});

		it("deletes a short-name aar that appears when no rebuild is needed", async () => {
			const config = setupScoped();
			assert.isTrue(await androidBuildPluginService.buildAar(config));
			const staleAar = path.join(pluginFolder, `${shortPluginName}.aar`);
			fs.writeFile(staleAar, "previous build");
			assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));

			assert.isFalse(await androidBuildPluginService.buildAar(config));

			assert.isFalse(fs.exists(staleAar));
			assert.include(ignoredFiles, staleAar);
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));
		});

		it("deletes the old short-name aars of clashing plugins built by an older CLI", async () => {
			const foo = setupScoped({
				pluginName: "@foo/plugin-x",
				aarName: "foo_plugin_x",
			});
			const barFolder = mkdtempSync(
				path.join(tmpdir(), "androidPluginBuildService-plugin-"),
			);
			fs.copyFile(
				path.join(pluginFolder, "AndroidManifest.xml"),
				path.join(barFolder, "AndroidManifest.xml"),
			);
			const bar: IPluginBuildOptions = {
				...foo,
				pluginName: "@bar/plugin-x",
				aarName: "bar_plugin_x",
				platformsAndroidDirPath: barFolder,
				aarOutputDir: barFolder,
			};
			const fooOldAar = path.join(pluginFolder, "plugin_x.aar");
			const barOldAar = path.join(barFolder, "plugin_x.aar");
			fs.writeFile(fooOldAar, "foo build");
			fs.writeFile(barOldAar, "bar build");
			writePreviousOutput("plugin_x", "bar build", "@bar/plugin-x");

			assert.isTrue(await androidBuildPluginService.buildAar(foo));
			assert.isTrue(await androidBuildPluginService.buildAar(bar));

			assert.isFalse(fs.exists(fooOldAar));
			assert.isFalse(fs.exists(barOldAar));
			assert.isTrue(fs.exists(path.join(pluginFolder, "foo_plugin_x.aar")));
			assert.isTrue(fs.exists(path.join(barFolder, "bar_plugin_x.aar")));
		});

		it("deletes a short-name aar that a plugin with sources ships when another plugin now owns that name", async () => {
			const config = setupScoped({
				pluginName: "@foo/plugin-x",
				aarName: "foo_plugin_x",
			});
			const shippedAar = path.join(pluginFolder, "plugin_x.aar");
			fs.writeFile(shippedAar, "shipped");
			writePreviousOutput("plugin_x", "built for plugin-x", "plugin-x");

			assert.isTrue(await androidBuildPluginService.buildAar(config));

			assert.isFalse(fs.exists(shippedAar));
			assert.isTrue(fs.exists(path.join(pluginFolder, "foo_plugin_x.aar")));
			assert.equal(
				fs.readText(
					path.join(
						tempFolder,
						"plugin_x",
						"build",
						"outputs",
						"aar",
						"plugin_x-release.aar",
					),
				),
				"built for plugin-x",
			);
		});

		it("keeps the aars of a plugin without sources to build", async () => {
			const config: IPluginBuildOptions = {
				...setup(),
				pluginName: "@foo/plugin-x",
				aarName: "foo_plugin_x",
			};
			const shippedAar = path.join(pluginFolder, "plugin_x.aar");
			fs.writeFile(shippedAar, "shipped");

			assert.isFalse(await androidBuildPluginService.buildAar(config));

			assert.equal(fs.readText(shippedAar), "shipped");
			assert.notInclude(ignoredFiles, shippedAar);
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));
		});

		it("deletes a scope-qualified aar the CLI built for the plugin", async () => {
			const config = setupScoped({ aarName: shortPluginName });
			const staleAar = path.join(pluginFolder, `${qualifiedName}.aar`);
			fs.writeFile(staleAar, "previous build");
			writePreviousOutput(qualifiedName, "previous build");
			assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));

			await androidBuildPluginService.buildAar(config);

			assert.isFalse(fs.exists(staleAar));
			assert.include(ignoredFiles, staleAar);
			assert.isTrue(
				fs.exists(path.join(pluginFolder, `${shortPluginName}.aar`)),
			);
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));
		});

		it("fails on a scope-qualified aar that differs from the CLI's build of the plugin under that name", async () => {
			const config = setupScoped({ aarName: shortPluginName });
			const staleAar = path.join(pluginFolder, `${qualifiedName}.aar`);
			fs.writeFile(staleAar, "shipped");
			writePreviousOutput(qualifiedName, "something else");
			assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));

			let error: Error = null;
			try {
				await androidBuildPluginService.buildAar(config);
			} catch (err) {
				error = err;
			}

			assert.include(error?.message, staleAar);
			assert.include(
				error?.message,
				path.join(
					tempFolder,
					qualifiedName,
					"build",
					"outputs",
					"aar",
					`${qualifiedName}-release.aar`,
				),
			);
			assert.include(error?.message, "Delete it or run `ns clean`");
			assert.isTrue(fs.exists(staleAar));
			assert.isFalse(spawnFromEventCalled);
		});

		it("keeps a scope-qualified aar the CLI never built", async () => {
			const config = setupScoped({ aarName: shortPluginName });
			const shippedAar = path.join(pluginFolder, `${qualifiedName}.aar`);
			fs.writeFile(shippedAar, "shipped");

			assert.isTrue(await androidBuildPluginService.buildAar(config));

			assert.equal(fs.readText(shippedAar), "shipped");
			assert.notInclude(ignoredFiles, shippedAar);
			assert.include(hashedFiles, shippedAar);
			assert.isTrue(
				fs.exists(path.join(pluginFolder, `${shortPluginName}.aar`)),
			);
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));
		});

		it("keeps a scope-qualified aar whose temp project was not set up for the plugin", async () => {
			const config = setupScoped({ aarName: shortPluginName });
			const shippedAar = path.join(pluginFolder, `${qualifiedName}.aar`);
			fs.writeFile(shippedAar, "shipped");
			writePreviousOutput(qualifiedName, "something else", "@other/my-plugin");

			assert.isTrue(await androidBuildPluginService.buildAar(config));
			assert.equal(fs.readText(shippedAar), "shipped");

			assert.notInclude(ignoredFiles, shippedAar);
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));

			fs.deleteFile(path.join(tempFolder, qualifiedName, "build.gradle"));
			assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));
			await androidBuildPluginService.buildAar(config);
			assert.equal(fs.readText(shippedAar), "shipped");
		});

		it("leaves other candidate aars alone when no aarName is given", async () => {
			const config: IPluginBuildOptions = {
				...setup({ addManifest: true }),
				pluginName: scopedPluginName,
			};
			const otherAar = path.join(pluginFolder, `${qualifiedName}.aar`);
			fs.writeFile(otherAar, "kept");
			writePreviousOutput(qualifiedName, "kept");

			await androidBuildPluginService.buildAar(config);

			assert.isTrue(fs.exists(otherAar));
			assert.isTrue(
				fs.exists(path.join(pluginFolder, `${shortPluginName}.aar`)),
			);
		});

		it("looks for the previous aar in aarOutputDir", async () => {
			const outputDir = mkdtempSync(path.join(tmpdir(), "aar-output-"));
			const config: IPluginBuildOptions = {
				...setup({ addManifest: true, addPreviousBuildInfo: true }),
				aarOutputDir: outputDir,
			};

			await androidBuildPluginService.buildAar(config);
			assert.isTrue(spawnFromEventCalled);
			assert.isTrue(fs.exists(path.join(outputDir, `${shortPluginName}.aar`)));

			spawnFromEventCalled = false;
			await androidBuildPluginService.buildAar(config);
			assert.isFalse(spawnFromEventCalled);
		});

		describe('pluginBuildLocation: "platforms"', () => {
			let mirrorDir: string;
			const setupInMirror = (overrides?: Partial<IPluginBuildOptions>) => {
				const config = setupScoped({
					pluginBuildLocation: "platforms",
					...overrides,
				});
				mirrorDir = mkdtempSync(path.join(tmpdir(), "aar-mirror-"));
				config.aarOutputDir = mirrorDir;
				return config;
			};

			it("deletes a short-name aar from the copy but leaves the package alone", async () => {
				const config = setupInMirror();
				const packageAar = path.join(pluginFolder, `${shortPluginName}.aar`);
				const mirrorAar = path.join(mirrorDir, `${shortPluginName}.aar`);
				fs.writeFile(packageAar, "old build");
				fs.writeFile(mirrorAar, "old build");

				await androidBuildPluginService.buildAar(config);

				assert.isFalse(fs.exists(mirrorAar));
				assert.isTrue(fs.exists(path.join(mirrorDir, `${qualifiedName}.aar`)));
				assert.equal(fs.readText(packageAar), "old build");
				assert.notInclude(hashedFiles, packageAar);
				assert.deepStrictEqual(ignoredFiles, []);
			});

			it("deletes a differing scope-qualified aar from the copy without failing", async () => {
				const config = setupInMirror({ aarName: shortPluginName });
				const staleAar = path.join(mirrorDir, `${qualifiedName}.aar`);
				fs.writeFile(staleAar, "something else");
				writePreviousOutput(qualifiedName, "previous build");

				await androidBuildPluginService.buildAar(config);

				assert.isTrue(spawnFromEventCalled);
				assert.isFalse(fs.exists(staleAar));
				assert.isTrue(
					fs.exists(path.join(mirrorDir, `${shortPluginName}.aar`)),
				);
			});
		});

		it("passes the facts file to Gradle only when it exists", async () => {
			const factsFile = path.join(
				mkdtempSync(path.join(tmpdir(), "facts-")),
				"nativescript-gradle.json",
			);
			const config = setupScoped({ gradleFactsFile: factsFile });

			await androidBuildPluginService.buildAar(config);
			assert.isTrue(spawnFromEventCalled);
			assert.isFalse(
				lastGradleArgs.some((arg) => arg.startsWith("-Pnativescript.")),
			);

			fs.writeFile(factsFile, "{}");
			fs.deleteDirectory(path.join(tempFolder, qualifiedName));
			await androidBuildPluginService.buildAar(config);
			assert.include(lastGradleArgs, `-Pnativescript.factsFile=${factsFile}`);
		});

		describe("hasAarSources", () => {
			it("is true for a manifest or Android source directories", () => {
				const withManifest = setup({ addManifest: true });
				assert.isTrue(
					androidBuildPluginService.hasAarSources(
						withManifest.platformsAndroidDirPath,
					),
				);
				const withResources = setup({ addResFolder: true });
				assert.isTrue(
					androidBuildPluginService.hasAarSources(
						withResources.platformsAndroidDirPath,
					),
				);
			});

			it("is false for prebuilt aars only or a missing directory", () => {
				const config = setup({ addIncludeGradle: true });
				fs.writeFile(path.join(pluginFolder, "vendor.aar"), "");
				assert.isFalse(
					androidBuildPluginService.hasAarSources(
						config.platformsAndroidDirPath,
					),
				);
				assert.isFalse(
					androidBuildPluginService.hasAarSources(
						path.join(pluginFolder, "missing"),
					),
				);
			});
		});

		describe("hasOutdatedAar", () => {
			it("is false for a plugin without sources to build", () => {
				const config: IPluginBuildOptions = {
					...setup({ addIncludeGradle: true }),
					aarName: shortPluginName,
				};
				assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));
			});

			it("is true while the aar is missing", async () => {
				const config = setupScoped();
				assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));

				await androidBuildPluginService.buildAar(config);
				assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));

				fs.deleteFile(path.join(pluginFolder, `${qualifiedName}.aar`));
				assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));
			});

			it("is true while the aar has no build record, until a build succeeds", async () => {
				const config = setupScoped();
				fs.writeFile(
					path.join(pluginFolder, `${qualifiedName}.aar`),
					"shipped",
				);
				assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));

				fs.writeFile(
					path.join(tempFolder, qualifiedName, PLUGIN_BUILD_DATA_FILENAME),
					"not json",
				);
				assert.isTrue(androidBuildPluginService.hasOutdatedAar(config));
				assert.isTrue(await androidBuildPluginService.buildAar(config));
				assert.isFalse(androidBuildPluginService.hasOutdatedAar(config));
			});
		});
	});

	describe("getShippedBuildOutputAars", () => {
		const scopedPluginName = "@foo/my-plugin";
		const qualifiedName = "foo_my_plugin";

		function writePreviousOutput(name: string, content: string) {
			fs.writeFile(
				path.join(tempFolder, name, "build.gradle"),
				`project.ext.PLUGIN_NAME = "${scopedPluginName}"\n`,
			);
			fs.writeFile(
				path.join(
					tempFolder,
					name,
					"build",
					"outputs",
					"aar",
					`${name}-release.aar`,
				),
				content,
			);
		}

		it("reports an aar under the name the CLI builds that is not its previous build", () => {
			const config = setup({ addManifest: true });
			const shippedAar = path.join(pluginFolder, `${shortPluginName}.aar`);
			fs.writeFile(shippedAar, "shipped");

			assert.deepStrictEqual(
				androidBuildPluginService.getShippedBuildOutputAars(config),
				[shippedAar],
			);
		});

		it("does not report the aar this project built", async () => {
			const config = setup({ addManifest: true });
			assert.isTrue(await androidBuildPluginService.buildAar(config));
			assert.deepStrictEqual(
				androidBuildPluginService.getShippedBuildOutputAars(config),
				[],
			);

			assert.isFalse(await androidBuildPluginService.buildAar(config));
			assert.deepStrictEqual(
				androidBuildPluginService.getShippedBuildOutputAars(config),
				[],
			);
		});

		it("reports the short-name aar of a plugin built under its scope-qualified name", () => {
			const config: IPluginBuildOptions = {
				...setup({ addManifest: true }),
				pluginName: scopedPluginName,
				aarName: qualifiedName,
			};
			const shippedAar = path.join(pluginFolder, `${shortPluginName}.aar`);
			fs.writeFile(shippedAar, "shipped");
			writePreviousOutput(qualifiedName, "built");
			fs.writeFile(path.join(pluginFolder, `${qualifiedName}.aar`), "built");

			assert.deepStrictEqual(
				androidBuildPluginService.getShippedBuildOutputAars(config),
				[shippedAar],
			);
		});

		it("reports a scope-qualified aar only once the CLI built the plugin under that name", () => {
			const config: IPluginBuildOptions = {
				...setup({ addManifest: true }),
				pluginName: scopedPluginName,
				aarName: shortPluginName,
			};
			const shippedAar = path.join(pluginFolder, `${qualifiedName}.aar`);
			fs.writeFile(shippedAar, "shipped");
			assert.deepStrictEqual(
				androidBuildPluginService.getShippedBuildOutputAars(config),
				[],
			);

			writePreviousOutput(qualifiedName, "built");
			assert.deepStrictEqual(
				androidBuildPluginService.getShippedBuildOutputAars(config),
				[shippedAar],
			);
		});
	});

	describe("migrateIncludeGradle", () => {
		it("if there is a legacy include.gradle file", async () => {
			const config: IPluginBuildOptions = setup({
				addLegacyIncludeGradle: true,
			});

			const isMigrated =
				await androidBuildPluginService.migrateIncludeGradle(config);
			const includeGradleContent = fs.readText(
				path.join(pluginFolder, INCLUDE_GRADLE_NAME).toString(),
			);
			const areProductFlavorsRemoved =
				includeGradleContent.indexOf("productFlavors") === -1;

			assert.isTrue(isMigrated);
			assert.isTrue(areProductFlavorsRemoved);
		});

		it("if there is an already migrated include.gradle file", async () => {
			const config: IPluginBuildOptions = setup({
				addIncludeGradle: true,
			});

			const isMigrated =
				await androidBuildPluginService.migrateIncludeGradle(config);

			assert.isFalse(isMigrated);
		});
	});

	function getGradleAndroidPluginVersion(expected?: string) {
		const gradleWrappersContent = fs.readText(
			path.join(tempFolder, shortPluginName, "build.gradle"),
		);
		const androidVersionRegex = /com\.android\.tools\.build\:gradle\:(.*)['"]/g;
		const androidVersion = androidVersionRegex.exec(gradleWrappersContent)[1];

		// in case it's a variable, return expected - not perfect, but should be the correct behavior...
		if (androidVersion === "$androidBuildToolsVersion") {
			return expected;
		}

		return androidVersion;
	}

	function getGradleVersion() {
		const buildGradleContent = fs.readText(
			path.join(
				tempFolder,
				shortPluginName,
				"gradle",
				"wrapper",
				"gradle-wrapper.properties",
			),
		);
		const gradleVersionRegex = /gradle\-(.*)\-bin\.zip\r?\n/g;
		const gradleVersion = gradleVersionRegex.exec(buildGradleContent)[1];

		return gradleVersion;
	}
});
