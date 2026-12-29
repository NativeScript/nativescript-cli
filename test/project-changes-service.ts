import { BaseServiceTest } from "./base-service-test";
import { mkdirSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import { setTimeout as delay } from "timers/promises";
import * as path from "path";
import * as _ from "lodash";
import { assert } from "chai";
import { PlatformsDataService } from "../lib/services/platforms-data-service";
import { ProjectChangesService } from "../lib/services/project-changes-service";
import * as Constants from "../lib/constants";
import { FileSystem } from "../lib/common/file-system";
import { DevicePlatformsConstants } from "../lib/common/mobile/device-platforms-constants";
import { HooksServiceStub, LoggerStub } from "./stubs";
import { IProjectData } from "../lib/definitions/project";
import { IPlatformData } from "../lib/definitions/platform";
import { IFileSystem } from "../lib/common/declarations";
import {
	IProjectChangesInfo,
	IPrepareInfo,
} from "../lib/definitions/project-changes";

// start tracking temporary folders/files

class ProjectChangesServiceTest extends BaseServiceTest {
	public projectDir: string;

	constructor() {
		super();
	}

	initInjector(): void {
		this.projectDir = mkdtempSync(path.join(tmpdir(), "projectDir-"));
		this.injector.register("projectData", {
			projectDir: this.projectDir,
		});

		this.injector.register("platformsDataService", PlatformsDataService);
		this.injector.register("androidProjectService", {});
		this.injector.register("iOSProjectService", {});
		this.injector.register("fs", FileSystem);
		this.injector.register(
			"devicePlatformsConstants",
			DevicePlatformsConstants,
		);
		this.injector.register("projectChangesService", ProjectChangesService);
		this.injector.register("filesHashService", {
			generateHashes: () => Promise.resolve({}),
		});
		this.injector.register("logger", LoggerStub);
		this.injector.register("hooksService", HooksServiceStub);
		this.injector.register("nodeModulesDependenciesBuilder", {
			getProductionDependencies: (): any[] => [],
		});
		this.injector.register("options", {});

		const fs = this.injector.resolve<IFileSystem>("fs");
		fs.writeJson(path.join(this.projectDir, Constants.PACKAGE_JSON_FILE_NAME), {
			nativescript: {
				id: "org.nativescript.test",
			},
		});
	}

	get projectChangesService(): IProjectChangesService {
		return this.injector.resolve("projectChangesService");
	}

	get projectData(): IProjectData {
		return this.injector.resolve("projectData");
	}

	get getNativeProjectDataService(): any {
		return this.injector.resolve("platformsDataService");
	}

	getPlatformData(platform: string): IPlatformData {
		return <any>{
			projectRoot: path.join(
				this.projectDir,
				"platforms",
				platform.toLowerCase(),
			),
			platformProjectService: {
				checkForChanges: async (changesInfo: IProjectChangesInfo) => {
					changesInfo.signingChanged = true;
				},
			},
		};
	}
}

describe("Project Changes Service Tests", () => {
	let serviceTest: ProjectChangesServiceTest;
	beforeEach(() => {
		serviceTest = new ProjectChangesServiceTest();

		const platformsDir = path.join(
			serviceTest.projectDir,
			Constants.PLATFORMS_DIR_NAME,
		);

		serviceTest.getNativeProjectDataService.getPlatformData = (
			platform: string,
		) => {
			if (platform.toLowerCase() === "ios") {
				return {
					projectRoot: path.join(platformsDir, platform),
					get platformProjectService(): any {
						return {
							checkForChanges(changesInfo: IProjectChangesInfo): void {
								changesInfo.signingChanged = true;
							},
						};
					},
				};
			} else {
				return {
					projectRoot: path.join(platformsDir, platform),
					get platformProjectService(): any {
						return {
							checkForChanges(changesInfo: IProjectChangesInfo): void {
								/* no android changes */
							},
						};
					},
				};
			}
		};
	});

	describe("Get Prepare Info File Path", () => {
		it("Gets the correct Prepare Info path for ios/android", () => {
			for (const platform of ["ios", "android"]) {
				const actualPrepareInfoPath =
					serviceTest.projectChangesService.getPrepareInfoFilePath(
						serviceTest.getPlatformData(platform),
					);

				const expectedPrepareInfoPath = path.join(
					serviceTest.projectDir,
					Constants.PLATFORMS_DIR_NAME,
					platform,
					".nsprepareinfo",
				);
				assert.equal(actualPrepareInfoPath, expectedPrepareInfoPath);
			}
		});
	});

	describe("Get Prepare Info", () => {
		it("Returns empty if file path doesn't exists", () => {
			for (const platform of ["ios", "android"]) {
				const projectInfo = serviceTest.projectChangesService.getPrepareInfo(
					serviceTest.getPlatformData(platform),
				);

				assert.isNull(projectInfo);
			}
		});

		it("Reads the Prepare Info correctly", () => {
			const fs: FileSystem = serviceTest.resolve("fs");
			for (const platform of ["ios", "android"]) {
				// arrange
				const prepareInfoPath = path.join(
					serviceTest.projectDir,
					Constants.PLATFORMS_DIR_NAME,
					platform,
					".nsprepareinfo",
				);
				const expectedPrepareInfo: IPrepareInfo = {
					time: new Date().toString(),
					bundle: true,
					release: false,
					changesRequireBuild: true,
					changesRequireBuildTime: new Date().toString(),
					iOSProvisioningProfileUUID: "provisioning_profile_test",
					projectFileHash: "",
					nativePlatformStatus:
						Constants.NativePlatformStatus.requiresPlatformAdd,
					appFilesHashes: {},
				};
				fs.writeJson(prepareInfoPath, expectedPrepareInfo);

				// act
				const actualPrepareInfo =
					serviceTest.projectChangesService.getPrepareInfo(
						serviceTest.getPlatformData(platform),
					);

				// assert
				assert.deepStrictEqual(actualPrepareInfo, expectedPrepareInfo);
			}
		});
	});

	describe("Accumulates Changes From Project Services", () => {
		it("accumulates changes from the project service", async () => {
			const iOSChanges =
				await serviceTest.projectChangesService.checkForChanges(
					serviceTest.getPlatformData("ios"),
					serviceTest.projectData,
					<any>{
						provision: undefined,
						teamId: undefined,
					},
				);
			assert.isTrue(
				!!iOSChanges.signingChanged,
				"iOS signingChanged expected to be true",
			);
		});
	});

	describe("evaluated nsConfig", () => {
		const prepare = async (nsConfig: any, platform = "Android") => {
			const { projectDir, projectChangesService } = serviceTest;
			const appResourcesDirectoryPath = path.join(projectDir, "App_Resources");
			mkdirSync(path.join(appResourcesDirectoryPath, platform), {
				recursive: true,
			});

			const platformData: any = {
				...serviceTest.getPlatformData(platform),
				normalizedPlatformName: platform,
				platformNameLowerCase: platform.toLowerCase(),
				configurationFileName: "AndroidManifest.xml",
				platformProjectService: { checkForChanges: (): void => undefined },
			};
			const projectData: any = {
				projectDir,
				appResourcesDirectoryPath,
				nsConfig,
			};

			const {
				nativeChanged,
				nsConfigChanged,
				changesRequireBuild,
				changesRequirePrepare,
			} = await projectChangesService.checkForChanges(
				platformData,
				projectData,
				<any>{},
			);
			// A file as old as the prepare info counts as changed.
			await delay(20);
			await projectChangesService.savePrepareInfo(
				platformData,
				projectData,
				<any>{},
			);
			return {
				nativeChanged,
				nsConfigChanged,
				changesRequireBuild,
				changesRequirePrepare,
			};
		};

		const getNativeChanged = async (nsConfig: any, platform?: string) =>
			(await prepare(nsConfig, platform)).nativeChanged;

		it("sees a change when the selected native dependencies do, and only then", async () => {
			const withDependencies = (nativeDependencies: any) =>
				getNativeChanged({ nativeDependencies });

			assert.isTrue(await withDependencies(undefined));
			assert.isFalse(await withDependencies(undefined));
			assert.isTrue(await withDependencies(() => ["a"]));
			assert.isFalse(await withDependencies(["a"]));
			assert.isTrue(await withDependencies(() => ["a", "test-runner"]));
		});

		it("requires a build each time the id switches, and only then", async () => {
			const a = { id: "org.x" };
			const b = { id: "org.x.staging" };
			const changed = {
				nativeChanged: true,
				nsConfigChanged: true,
				changesRequireBuild: true,
				changesRequirePrepare: true,
			};
			const unchanged = {
				nativeChanged: false,
				nsConfigChanged: false,
				changesRequireBuild: false,
				changesRequirePrepare: false,
			};

			assert.deepStrictEqual(await prepare(a), changed);
			assert.deepStrictEqual(await prepare(a), unchanged);
			assert.deepStrictEqual(await prepare(b), changed);
			assert.deepStrictEqual(await prepare(b), unchanged);
			assert.deepStrictEqual(await prepare(a), changed);
			assert.deepStrictEqual(await prepare(a), unchanged);
		});

		it("records every change when several happen at once", async () => {
			const a = { id: "org.x", nativeDependencies: ["a"] };
			const b = { id: "org.x.staging", nativeDependencies: ["a", "b"] };

			await prepare(a);
			assert.isTrue(await getNativeChanged(b));
			assert.isFalse(await getNativeChanged(b));
			assert.isTrue(await getNativeChanged(a));
			assert.isFalse(await getNativeChanged(a));
		});

		it("records the package.json dependencies when a plugin's native code changed too", async () => {
			const fs: FileSystem = serviceTest.resolve("fs");
			const pluginDir = path.join(serviceTest.projectDir, "plugin");
			const pluginPackageJson = path.join(pluginDir, "package.json");
			mkdirSync(path.join(pluginDir, "platforms", "android"), {
				recursive: true,
			});
			fs.writeJson(pluginPackageJson, {});
			serviceTest.resolve(
				"nodeModulesDependenciesBuilder",
			).getProductionDependencies = () => [
				{ directory: pluginDir, nativescript: {} },
			];

			await prepare({});
			fs.writeJson(
				path.join(serviceTest.projectDir, Constants.PACKAGE_JSON_FILE_NAME),
				{ dependencies: { plugin: "1.0.0" } },
			);
			fs.writeJson(pluginPackageJson, { version: "1.0.0" });

			assert.isTrue(await getNativeChanged({}));
			assert.isFalse(await getNativeChanged({}));
		});

		it("ignores key order, functions and undefined values", async () => {
			await prepare({ id: "org.x", android: { a: 1, b: [{ c: 2, d: 3 }] } });
			assert.isFalse(
				await getNativeChanged({
					android: { b: [{ d: 3, c: 2 }], a: 1, e: () => 1 },
					id: "org.x",
					projectName: undefined,
				}),
			);
		});

		it("ignores keys that cannot affect the native project", async () => {
			await prepare({ id: "org.x" });
			for (const config of [
				{ hooks: [{ type: "before-prepare", script: "a.js" }] },
				{ cli: { packageManager: "yarn" } },
				{ bundler: "vite", bundlerConfigPath: "vite.config.ts" },
				{ webpackConfigPath: "webpack.other.js" },
				{ main: "src/other.ts" },
				{ runtimeOptions: { security: { allowRemoteModules: true } } },
				{ uncaughtErrorPolicy: "throw", profiling: "timeline" },
				{ android: { v8Flags: "--expose_gc", markingMode: "none" } },
			]) {
				assert.isFalse(
					await getNativeChanged({ id: "org.x", ...config }),
					JSON.stringify(config),
				);
			}
		});

		it("sees changes in keys the native project depends on or the CLI does not know", async () => {
			await prepare({});
			for (const config of [
				{ appResourcesPath: "App_Resources_Staging" },
				{ overridePods: "Podfile" },
				{ ignoredNativeDependencies: ["a"] },
				{ myPlugin: { apiKey: "a" } },
				{ android: { pluginBuildLocation: "platforms" } },
				{ android: { myPlugin: true } },
			]) {
				assert.isTrue(await getNativeChanged(config), JSON.stringify(config));
			}
		});

		it("only looks at the blocks the platform is built from", async () => {
			const ios = { ios: { id: "org.x.ios" } };
			const android = { android: { id: "org.x.android" } };
			const visionos = { visionos: { id: "org.x.visionos" } };
			const prepareAll = async (config: any) => ({
				android: await getNativeChanged(config, "Android"),
				ios: await getNativeChanged(config, "iOS"),
				visionos: await getNativeChanged(config, "visionOS"),
			});

			await prepareAll({});
			assert.deepStrictEqual(await prepareAll(android), {
				android: true,
				ios: false,
				visionos: false,
			});
			assert.deepStrictEqual(await prepareAll({ ...android, ...ios }), {
				android: false,
				ios: true,
				visionos: true,
			});
			assert.deepStrictEqual(
				await prepareAll({ ...android, ...ios, ...visionos }),
				{ android: false, ios: false, visionos: true },
			);
		});

		it("requires a build once when the prepare info has no config hash", async () => {
			const fs: FileSystem = serviceTest.resolve("fs");
			const config = { id: "org.x" };
			await prepare(config);

			const prepareInfoPath = path.join(
				serviceTest.getPlatformData("Android").projectRoot,
				".nsprepareinfo",
			);
			fs.writeJson(
				prepareInfoPath,
				_.omit(fs.readJson(prepareInfoPath), "nsConfigHash"),
			);

			assert.isTrue(await getNativeChanged(config));
			assert.isFalse(await getNativeChanged(config));
		});
	});

	describe("setNativePlatformStatus", () => {
		it("creates prepare info and sets only the native platform status when there isn't an existing prepare info", async () => {
			for (const platform of ["ios", "android"]) {
				await serviceTest.projectChangesService.setNativePlatformStatus(
					serviceTest.getPlatformData(platform),
					serviceTest.projectData,
					{
						nativePlatformStatus:
							Constants.NativePlatformStatus.requiresPrepare,
					},
				);

				const actualPrepareInfo =
					serviceTest.projectChangesService.getPrepareInfo(
						serviceTest.getPlatformData(platform),
					);

				assert.deepStrictEqual(actualPrepareInfo, {
					nativePlatformStatus: Constants.NativePlatformStatus.requiresPrepare,
				});
			}
		});

		it(`shouldn't reset prepare info when native platform status is ${Constants.NativePlatformStatus.alreadyPrepared} and there is existing prepare info`, async () => {
			for (const platform of ["ios", "android"]) {
				await serviceTest.projectChangesService.checkForChanges(
					serviceTest.getPlatformData(platform),
					serviceTest.projectData,
					<any>{},
				);
				await serviceTest.projectChangesService.savePrepareInfo(
					serviceTest.getPlatformData(platform),
					serviceTest.projectData,
					null,
				);
				const prepareInfo = serviceTest.projectChangesService.getPrepareInfo(
					serviceTest.getPlatformData(platform),
				);

				await serviceTest.projectChangesService.setNativePlatformStatus(
					serviceTest.getPlatformData(platform),
					serviceTest.projectData,
					{
						nativePlatformStatus:
							Constants.NativePlatformStatus.alreadyPrepared,
					},
				);

				const actualPrepareInfo =
					serviceTest.projectChangesService.getPrepareInfo(
						serviceTest.getPlatformData(platform),
					);
				prepareInfo.nativePlatformStatus =
					Constants.NativePlatformStatus.alreadyPrepared;
				assert.deepStrictEqual(actualPrepareInfo, prepareInfo);
			}
		});

		_.each(
			[
				Constants.NativePlatformStatus.requiresPlatformAdd,
				Constants.NativePlatformStatus.requiresPrepare,
			],
			(nativePlatformStatus) => {
				it(`should reset prepare info when native platform status is ${nativePlatformStatus} and there is existing prepare info`, async () => {
					for (const platform of ["ios", "android"]) {
						await serviceTest.projectChangesService.checkForChanges(
							serviceTest.getPlatformData(platform),
							serviceTest.projectData,
							<any>{},
						);
						await serviceTest.projectChangesService.setNativePlatformStatus(
							serviceTest.getPlatformData(platform),
							serviceTest.projectData,
							{ nativePlatformStatus: nativePlatformStatus },
						);

						const actualPrepareInfo =
							serviceTest.projectChangesService.getPrepareInfo(
								serviceTest.getPlatformData(platform),
							);
						assert.deepStrictEqual(actualPrepareInfo, {
							nativePlatformStatus: nativePlatformStatus,
						});
					}
				});
			},
		);
	});
});
