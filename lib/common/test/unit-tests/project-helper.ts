import * as path from "path";
import { assert } from "chai";
import { Yok } from "../../yok";
import { ProjectHelper } from "../../project-helper";
import { CommonLoggerStub, ErrorsStub } from "./stubs";
import { IProjectHelper } from "../../declarations";

const CONFIG_NAME_VARIABLE = "NATIVESCRIPT_CONFIG_NAME";

describe("projectHelper", () => {
	describe("projectDir", () => {
		const root = path.resolve("/repo");
		const appDir = path.join(root, "apps", "mobile");
		const coreDependency = JSON.stringify({
			dependencies: { "@nativescript/core": "9.0.0" },
		});
		let originalConfigName: string;

		beforeEach(() => {
			originalConfigName = process.env[CONFIG_NAME_VARIABLE];
			delete process.env[CONFIG_NAME_VARIABLE];
		});

		afterEach(() => {
			if (originalConfigName === undefined) {
				delete process.env[CONFIG_NAME_VARIABLE];
			} else {
				process.env[CONFIG_NAME_VARIABLE] = originalConfigName;
			}
		});

		const getProjectDir = (
			files: Record<string, string>,
			options: { path?: string; config?: string | boolean } = {},
		): string => {
			const contents = new Map(
				Object.entries(files).map(([file, content]) => [
					path.resolve(root, file),
					content,
				]),
			);
			const testInjector = new Yok();
			testInjector.register("logger", CommonLoggerStub);
			testInjector.register("errors", ErrorsStub);
			testInjector.register("staticConfig", {
				PROJECT_FILE_NAME: "package.json",
			});
			testInjector.register("options", { path: appDir, ...options });
			testInjector.register("fs", {
				exists: (file: string) => contents.has(path.resolve(file)),
				readText: (file: string) => contents.get(path.resolve(file)),
			});
			testInjector.register("projectHelper", ProjectHelper);

			const projectHelper: IProjectHelper =
				testInjector.resolve("projectHelper");
			return projectHelper.projectDir;
		};

		for (const configFile of [
			"nativescript.config.ts",
			"nativescript.config.js",
		]) {
			it(`finds a project by its ${configFile}`, () => {
				assert.equal(
					getProjectDir({
						"apps/mobile/package.json": "{}",
						[`apps/mobile/${configFile}`]: "",
					}),
					appDir,
				);
			});
		}

		for (const packageName of ["@nativescript/core", "tns-core-modules"]) {
			it(`finds a project without a config when package.json has ${packageName}`, () => {
				assert.equal(
					getProjectDir({
						"apps/mobile/package.json": JSON.stringify({
							dependencies: { [packageName]: "*" },
						}),
					}),
					appDir,
				);
			});
		}

		it("is null when no directory has a config or depends on core", () => {
			assert.isNull(
				getProjectDir({
					"package.json": "{}",
					"apps/mobile/package.json": "{}",
				}),
			);
		});

		it("does not take nsconfig.json for a project config", () => {
			assert.isNull(
				getProjectDir({
					"apps/mobile/package.json": "{}",
					"apps/mobile/nsconfig.json": "{}",
				}),
			);
		});

		it("is null when the directory with the config has no package.json", () => {
			assert.isNull(
				getProjectDir({ "apps/mobile/nativescript.config.ts": "" }),
			);
		});

		it("walks up from a subdirectory", () => {
			assert.equal(
				getProjectDir(
					{
						"apps/mobile/package.json": "{}",
						"apps/mobile/nativescript.config.ts": "",
					},
					{ path: path.join(appDir, "src", "views") },
				),
				appDir,
			);
		});

		it("prefers an app with a config over a parent that depends on core", () => {
			assert.equal(
				getProjectDir({
					"package.json": coreDependency,
					"apps/mobile/package.json": "{}",
					"apps/mobile/nativescript.config.ts": "",
				}),
				appDir,
			);
		});

		describe("with a custom config name", () => {
			const files = {
				"package.json": "{}",
				"apps/mobile/package.json": "{}",
				"apps/mobile/staging.config.ts": "",
			};

			for (const config of [
				"staging.config",
				"staging.config.ts",
				"./staging.config",
			]) {
				it(`finds a project by --config ${config}`, () => {
					assert.equal(getProjectDir(files, { config }), appDir);
				});
			}

			for (const config of ["staging.config", "staging.config.json"]) {
				it(`finds a project with a JSON config by --config ${config}`, () => {
					assert.equal(
						getProjectDir(
							{
								"package.json": coreDependency,
								"apps/mobile/package.json": "{}",
								"apps/mobile/staging.config.json": "{}",
							},
							{ config },
						),
						appDir,
					);
				});
			}

			it("finds a project by NATIVESCRIPT_CONFIG_NAME, which wins over --config", () => {
				process.env[CONFIG_NAME_VARIABLE] = "staging.config";

				assert.equal(getProjectDir(files, { config: "other" }), appDir);
			});

			it("still finds a project by the default name", () => {
				assert.equal(
					getProjectDir(
						{
							"apps/mobile/package.json": "{}",
							"apps/mobile/nativescript.config.ts": "",
						},
						{ config: "staging.config" },
					),
					appDir,
				);
			});

			for (const config of [
				path.join(appDir, "staging.config.ts"),
				"../mobile/staging.config",
				"apps/mobile/staging.config",
			]) {
				it(`does not match a directory by the path ${config}`, () => {
					assert.isNull(getProjectDir(files, { config }));
					assert.isNull(getProjectDir(files, { config, path: root }));
				});
			}

			it("ignores a disabled custom name", () => {
				process.env[CONFIG_NAME_VARIABLE] = "false";

				assert.isNull(
					getProjectDir({
						"apps/mobile/package.json": "{}",
						"apps/mobile/false.ts": "",
					}),
				);
				delete process.env[CONFIG_NAME_VARIABLE];
				assert.isNull(getProjectDir(files, { config: false }));
			});
		});
	});
});
