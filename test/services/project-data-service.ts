import { Yok } from "../../lib/common/yok";
import { assert } from "chai";
import * as _ from "lodash";
import { ProjectDataService } from "../../lib/services/project-data-service";
import { LoggerStub, ProjectDataStub } from "../stubs";
import {
	NATIVESCRIPT_PROPS_INTERNAL_DELIMITER,
	PACKAGE_JSON_FILE_NAME,
	CONFIG_FILE_NAME_JS,
	CONFIG_FILE_NAME_TS,
	AssetConstants,
	ProjectTypes,
	PlatformTypes,
} from "../../lib/constants";
import { DevicePlatformsConstants } from "../../lib/common/mobile/device-platforms-constants";
import { basename, join } from "path";
import * as nodeFs from "fs";
import { tmpdir } from "os";
import { FileSystem } from "../../lib/common/file-system";
import { regExpEscape } from "../../lib/common/helpers";
import {
	IProjectDataService,
	IAssetGroup,
} from "../../lib/definitions/project";
import { IInjector } from "../../lib/common/definitions/yok";
import {
	IReadFileOptions,
	IFsStats,
	IFileSystem,
} from "../../lib/common/declarations";
import { ProjectConfigService } from "../../lib/services/project-config-service";

const CLIENT_NAME_KEY_IN_PROJECT_FILE = "nativescript";

const getPropertyName = (props: string[]): string => {
	return props.join(NATIVESCRIPT_PROPS_INTERNAL_DELIMITER);
};

const testData: any = [
	// {
	// 	"propertyValue": 1,
	// 	"propertyName": "root",
	// 	"description": "returns correct result when a single propertyName is passed and the value of it is number"
	// },
	// {
	// 	"propertyValue": "expectedData",
	// 	"propertyName": "root",
	// 	"description": "returns correct result when a single propertyName is passed and the value of it is string"
	// },
	// {
	// 	"propertyValue": "expectedData",
	// 	"propertyName": getPropertyName(["root", "prop1"]),
	// 	"description": "returns correct result when inner propertyName is passed and the value of it is string"
	// },
	// {
	// 	"propertyValue": 1234,
	// 	"propertyName": getPropertyName(["root", "prop1"]),
	// 	"description": "returns correct result when inner propertyName is passed and the value of it is number"
	// },
	// {
	// 	"propertyValue": "expectedData",
	// 	"propertyName": getPropertyName(["root", "prop1", "prop2", "prop3", "prop4"]),
	// 	"description": "returns correct result when really inner propertyName is passed and the value of it is string"
	// }
];

const createTestInjector = (
	packageJsonContent?: string,
	nsConfigContent?: string,
): IInjector => {
	const testInjector = new Yok();
	testInjector.register("projectData", ProjectDataStub);
	testInjector.register("staticConfig", {
		CLIENT_NAME_KEY_IN_PROJECT_FILE: CLIENT_NAME_KEY_IN_PROJECT_FILE,
		PROJECT_FILE_NAME: "package.json",
	});

	testInjector.register("fs", {
		writeJson: (
			filename: string,
			data: any,
			space?: string,
			encoding?: string,
		): void => {
			/** intentionally left blank */
		},

		isRelativePath: () => true,

		readText: (
			filename: string,
			encoding?: IReadFileOptions | string,
		): string => {
			if (filename.indexOf("package.json") > -1) {
				return packageJsonContent;
			} else if (filename.indexOf(CONFIG_FILE_NAME_JS) > -1) {
				return `module.exports = {}`;
			} else if (filename.indexOf(CONFIG_FILE_NAME_TS) > -1) {
				return `export default {}`;
			}
		},

		exists: (filePath: string): boolean =>
			basename(filePath) === PACKAGE_JSON_FILE_NAME ||
			basename(filePath) === CONFIG_FILE_NAME_JS ||
			basename(filePath) === CONFIG_FILE_NAME_TS,

		readJson: (filePath: string): any => null,

		enumerateFilesInDirectorySync: (
			directoryPath: string,
			filterCallback?: (_file: string, _stat: IFsStats) => boolean,
			opts?: {
				enumerateDirectories?: boolean;
				includeEmptyDirectories?: boolean;
			},
			foundFiles?: string[],
		): string[] => [],
	});

	testInjector.register("logger", LoggerStub);

	testInjector.register("projectDataService", ProjectDataService);
	testInjector.register("projectConfigService", ProjectConfigService);

	testInjector.register("androidResourcesMigrationService", {
		hasMigrated: (appResourcesDir: string): boolean => true,
	});

	testInjector.register("devicePlatformsConstants", DevicePlatformsConstants);

	testInjector.register("injector", testInjector);

	testInjector.register("errors", {});

	testInjector.register("projectHelper", {
		sanitizeName: (appName: string): string => appName,
	});

	testInjector.register("options", {});
	testInjector.register("cleanupService", {});

	return testInjector;
};

describe("projectDataService", () => {
	const generateJsonDataFromTestData = (
		currentTestData: any,
		skipNativeScriptKey?: boolean,
	) => {
		const props = currentTestData.propertyName.split(
			NATIVESCRIPT_PROPS_INTERNAL_DELIMITER,
		);
		const data: any = {};
		let currentData: any = skipNativeScriptKey
			? data
			: (data[CLIENT_NAME_KEY_IN_PROJECT_FILE] = {});

		_.each(props, (prop, index: number) => {
			if (index === props.length - 1) {
				currentData[prop] = currentTestData.propertyValue;
			} else {
				currentData[prop] = {};
			}

			currentData = currentData[prop];
		});

		return data;
	};

	const generateFileContentFromTestData = (
		currentTestData: any,
		skipNativeScriptKey?: boolean,
	) => {
		const data = generateJsonDataFromTestData(
			currentTestData,
			skipNativeScriptKey,
		);
		return JSON.stringify(data);
	};

	// every entry in testData is commented out, so this generates no cases
	describe.skip("getNSValue", () => {
		_.each(testData, (currentTestData) => {
			it(currentTestData.description, () => {
				const testInjector = createTestInjector(
					generateFileContentFromTestData(currentTestData),
				);
				const projectDataService: IProjectDataService =
					testInjector.resolve("projectDataService");

				const actualValue = projectDataService.getNSValue(
					"projectDir",
					currentTestData.propertyName,
				);
				assert.deepStrictEqual(actualValue, currentTestData.propertyValue);
			});
		});
	});

	describe("setNSValue", () => {
		_.each(testData, (currentTestData) => {
			it(currentTestData.description, () => {
				const defaultEmptyData: any = {};
				defaultEmptyData[CLIENT_NAME_KEY_IN_PROJECT_FILE] = {};

				const testInjector = createTestInjector(
					JSON.stringify(defaultEmptyData),
				);
				const fs: IFileSystem = testInjector.resolve("fs");

				let dataPassedToWriteJson: any = null;
				fs.writeJson = (
					filename: string,
					data: any,
					space?: string,
					encoding?: string,
				): void => {
					dataPassedToWriteJson = data;
				};

				const projectDataService: IProjectDataService =
					testInjector.resolve("projectDataService");
				projectDataService.setNSValue(
					"projectDir",
					currentTestData.propertyName,
					currentTestData.propertyValue,
				);

				assert.deepStrictEqual(
					dataPassedToWriteJson,
					generateJsonDataFromTestData(currentTestData),
				);
				assert.isTrue(
					!!dataPassedToWriteJson[CLIENT_NAME_KEY_IN_PROJECT_FILE],
					"Data passed to write JSON must contain nativescript key.",
				);
			});
		});

		it("removes only the selected property", () => {
			const initialData: any = {};
			initialData[CLIENT_NAME_KEY_IN_PROJECT_FILE] = {
				root: {
					id: "1",
					constantItem: "myValue",
				},
			};

			const testInjector = createTestInjector(JSON.stringify(initialData));
			const fs: IFileSystem = testInjector.resolve("fs");

			let dataPassedToWriteJson: any = null;
			fs.writeJson = (
				filename: string,
				data: any,
				space?: string,
				encoding?: string,
			): void => {
				dataPassedToWriteJson = data;
			};

			const projectDataService: IProjectDataService =
				testInjector.resolve("projectDataService");
			projectDataService.setNSValue(
				"projectDir",
				getPropertyName(["root", "id"]),
				"2",
			);
			const expectedData = _.cloneDeep(initialData);
			expectedData[CLIENT_NAME_KEY_IN_PROJECT_FILE].root.id = "2";
			assert.isTrue(
				!!dataPassedToWriteJson[CLIENT_NAME_KEY_IN_PROJECT_FILE],
				"Data passed to write JSON must contain nativescript key.",
			);
			assert.deepStrictEqual(dataPassedToWriteJson, expectedData);
			assert.deepStrictEqual(
				dataPassedToWriteJson[CLIENT_NAME_KEY_IN_PROJECT_FILE].root.id,
				"2",
			);
			assert.deepStrictEqual(
				dataPassedToWriteJson[CLIENT_NAME_KEY_IN_PROJECT_FILE].root
					.constantItem,
				"myValue",
			);
		});
	});

	describe("removeNSProperty", () => {
		const generateExpectedDataFromTestData = (currentTestData: any) => {
			const props = currentTestData.propertyName.split(
				NATIVESCRIPT_PROPS_INTERNAL_DELIMITER,
			);
			props.splice(props.length - 1, 1);

			const data: any = {};
			let currentData: any = (data[CLIENT_NAME_KEY_IN_PROJECT_FILE] = {});

			_.each(props, (prop) => {
				currentData = currentData[prop] = {};
			});

			return data;
		};

		_.each(testData, (currentTestData) => {
			it(currentTestData.description, () => {
				generateFileContentFromTestData(currentTestData);

				const testInjector = createTestInjector(
					generateFileContentFromTestData(currentTestData),
				);
				const fs: IFileSystem = testInjector.resolve("fs");

				let dataPassedToWriteJson: any = null;
				fs.writeJson = (
					filename: string,
					data: any,
					space?: string,
					encoding?: string,
				): void => {
					dataPassedToWriteJson = data;
				};

				const projectDataService: IProjectDataService =
					testInjector.resolve("projectDataService");
				projectDataService.removeNSProperty(
					"projectDir",
					currentTestData.propertyName,
				);

				assert.deepStrictEqual(
					dataPassedToWriteJson,
					generateExpectedDataFromTestData(currentTestData),
				);
				assert.isTrue(
					!!dataPassedToWriteJson[CLIENT_NAME_KEY_IN_PROJECT_FILE],
					"Data passed to write JSON must contain nativescript key.",
				);
			});
		});

		it("removes only the selected property", () => {
			const initialData: any = {};
			initialData[CLIENT_NAME_KEY_IN_PROJECT_FILE] = {
				root: {
					id: "1",
					constantItem: "myValue",
				},
			};

			const testInjector = createTestInjector(JSON.stringify(initialData));
			const fs: IFileSystem = testInjector.resolve("fs");

			let dataPassedToWriteJson: any = null;
			fs.writeJson = (
				filename: string,
				data: any,
				space?: string,
				encoding?: string,
			): void => {
				dataPassedToWriteJson = data;
			};

			const projectDataService: IProjectDataService =
				testInjector.resolve("projectDataService");
			projectDataService.removeNSProperty(
				"projectDir",
				getPropertyName(["root", "id"]),
			);
			assert.deepStrictEqual(dataPassedToWriteJson, {
				nativescript: { root: { constantItem: "myValue" } },
			});
		});
	});

	describe("removeNSConfigProperty", () => {
		const generateExpectedDataFromTestData = (currentTestData: any) => {
			const props = currentTestData.propertyName.split(
				NATIVESCRIPT_PROPS_INTERNAL_DELIMITER,
			);
			props.splice(props.length - 1, 1);

			const data: any = {};
			let currentData: any = data;

			_.each(props, (prop) => {
				currentData = currentData[prop] = {};
			});

			return data;
		};

		_.each(testData, (currentTestData) => {
			it(currentTestData.description, () => {
				const testInjector = createTestInjector(
					null,
					generateFileContentFromTestData(currentTestData, true),
				);
				const fs: IFileSystem = testInjector.resolve("fs");

				let dataPassedToWriteJson: any = null;
				fs.writeJson = (
					filename: string,
					data: any,
					space?: string,
					encoding?: string,
				): void => {
					dataPassedToWriteJson = data;
				};

				const projectDataService: IProjectDataService =
					testInjector.resolve("projectDataService");
				const propDelimiterRegExp = new RegExp(
					regExpEscape(NATIVESCRIPT_PROPS_INTERNAL_DELIMITER),
					"g",
				);
				const propertySelector = currentTestData.propertyName.replace(
					propDelimiterRegExp,
					".",
				);
				projectDataService.removeNSConfigProperty(
					"projectDir",
					propertySelector,
				);

				assert.deepStrictEqual(
					dataPassedToWriteJson,
					generateExpectedDataFromTestData(currentTestData),
				);
			});
		});

		it("removes only the selected property", () => {
			const initialData: any = {};
			initialData[CLIENT_NAME_KEY_IN_PROJECT_FILE] = {
				root: {
					id: "1",
					constantItem: "myValue",
				},
			};

			const testInjector = createTestInjector(JSON.stringify(initialData));
			const fs: IFileSystem = testInjector.resolve("fs");

			let dataPassedToWriteJson: any = null;
			fs.writeJson = (
				filename: string,
				data: any,
				space?: string,
				encoding?: string,
			): void => {
				dataPassedToWriteJson = data;
			};

			const projectDataService: IProjectDataService =
				testInjector.resolve("projectDataService");
			projectDataService.removeNSProperty(
				"projectDir",
				getPropertyName(["root", "id"]),
			);
			assert.deepStrictEqual(dataPassedToWriteJson, {
				nativescript: { root: { constantItem: "myValue" } },
			});
		});
	});

	describe("removeDependency", () => {
		it("removes specified dependency from project file", () => {
			const currentTestData = {
				propertyName: getPropertyName(["dependencies", "myDeps"]),
				propertyValue: "1.0.0",
			};

			const testInjector = createTestInjector(
				generateFileContentFromTestData(currentTestData, true),
			);
			const fs: IFileSystem = testInjector.resolve("fs");

			let dataPassedToWriteJson: any = null;
			fs.writeJson = (
				filename: string,
				data: any,
				space?: string,
				encoding?: string,
			): void => {
				dataPassedToWriteJson = data;
			};

			const projectDataService: IProjectDataService =
				testInjector.resolve("projectDataService");
			projectDataService.removeDependency("projectDir", "myDeps");

			assert.deepStrictEqual(dataPassedToWriteJson, { dependencies: {} });
		});
	});

	describe("getAssetsStructure", () => {
		it("does not fail when App_Resources/Android and App_Resources/iOS do not exist", async () => {
			const defaultEmptyData: any = {};
			defaultEmptyData[CLIENT_NAME_KEY_IN_PROJECT_FILE] = {};
			const testInjector = createTestInjector(JSON.stringify(defaultEmptyData));
			const fs = testInjector.resolve<IFileSystem>("fs");
			fs.readJson = (filePath: string): any => {
				if (basename(filePath) === AssetConstants.imageDefinitionsFileName) {
					return { android: {}, ios: {} };
				}

				throw new Error(`Unable to read file ${filePath}`);
			};

			const projectDataService =
				testInjector.resolve<IProjectDataService>("projectDataService");
			const assetStructure = await projectDataService.getAssetsStructure({
				projectDir: ".",
			});
			const emptyAssetStructure: IAssetGroup = {
				icons: {
					images: [],
				},
				splashBackgrounds: {
					images: [],
				},
				splashCenterImages: {
					images: [],
				},
				splashImages: {
					images: [],
				},
			};

			assert.deepStrictEqual(assetStructure, {
				ios: emptyAssetStructure,
				android: _.merge(_.cloneDeep(emptyAssetStructure), {
					splashImages: null,
				}),
			});
		});

		it("generates iOS resources for files, which are not declared in image-definitions.json, but we have their size from resource's Contents.json", async () => {
			const defaultEmptyData: any = {};
			defaultEmptyData[CLIENT_NAME_KEY_IN_PROJECT_FILE] = {};
			const testInjector = createTestInjector(JSON.stringify(defaultEmptyData));
			const fs = testInjector.resolve<IFileSystem>("fs");
			fs.exists = () => true;
			fs.readJson = (filePath: string): any => {
				if (basename(filePath) === AssetConstants.imageDefinitionsFileName) {
					return {
						android: {},
						ios: {
							icons: [
								{
									width: 20,
									height: 20,
									directory: "Assets.xcassets/AppIcon.appiconset",
									filename: "icon-20@3x.png",
									scale: "3x",
								},
							],
						},
					};
				}

				if (
					basename(filePath) === AssetConstants.iOSResourcesFileName &&
					filePath.indexOf(AssetConstants.iOSIconsDirName) !== -1
				) {
					return {
						images: [
							{
								size: "20x20",
								idiom: "iphone",
								filename: "icon-20@2x.png",
								scale: "2x",
							},
							{
								size: "20x20",
								idiom: "iphone",
								filename: "icon-20@3x.png",
								scale: "3x",
							},
						],
					};
				}
			};

			const projectDataService =
				testInjector.resolve<IProjectDataService>("projectDataService");
			const assetStructure = await projectDataService.getAssetsStructure({
				projectDir: ".",
			});
			const emptyAssetStructure: IAssetGroup = {
				icons: {
					images: [],
				},
				splashBackgrounds: {
					images: [],
				},
				splashCenterImages: {
					images: [],
				},
				splashImages: {
					images: [],
				},
			};

			const expectedIOSStructure = _.merge({}, emptyAssetStructure, {
				icons: {
					images: [
						{
							filename: "icon-20@2x.png",
							height: 20,
							idiom: "iphone",
							scale: "2x",
							size: "20x20",
							width: 20,
						},
						{
							filename: "icon-20@3x.png",
							height: 20,
							idiom: "iphone",
							overlayImageScale: undefined,
							resizeOperation: undefined,
							rgba: undefined,
							scale: "3x",
							size: "20x20",
							width: 20,
						},
					],
				},
			});

			_.each(assetStructure.ios.icons.images, (icon) => {
				// as path is generated from the current directory, skip it from the validation
				delete icon.path;
			});

			assert.deepStrictEqual(assetStructure, {
				ios: expectedIOSStructure,
				android: _.merge(_.cloneDeep(emptyAssetStructure), {
					splashImages: null,
				}),
			});
		});
	});

	describe("getAppExecutableFiles", () => {
		const appDirectoryPath = "appDirPath";
		const appResourcesDirectoryPath = join(appDirectoryPath, "App_Resources");

		const getAppExecutableFilesTestData = [
			{
				projectType: ProjectTypes.NgFlavorName,
				appFiles: [
					"component1.ts",
					"component1.js",
					"component2.ts",
					"App_Resources",
				],
				expectedResult: [
					join(appDirectoryPath, "component1.ts"),
					join(appDirectoryPath, "component2.ts"),
				],
			},
			{
				projectType: ProjectTypes.TsFlavorName,
				appFiles: [
					"component1.ts",
					"component1.js",
					"component2.ts",
					"App_Resources",
				],
				expectedResult: [
					join(appDirectoryPath, "component1.ts"),
					join(appDirectoryPath, "component2.ts"),
				],
			},
			{
				projectType: ProjectTypes.JsFlavorName,
				appFiles: [
					"component1.ts",
					"component1.js",
					"component2.ts",
					"App_Resources",
				],
				expectedResult: [join(appDirectoryPath, "component1.js")],
			},
			{
				projectType: ProjectTypes.VueFlavorName,
				appFiles: [
					"component1.ts",
					"component1.js",
					"component2.ts",
					"App_Resources",
				],
				expectedResult: [join(appDirectoryPath, "component1.js")],
			},
		];

		const setupTestCase = (
			testCase: any,
		): { projectDataService: IProjectDataService; testInjector: IInjector } => {
			const testInjector = createTestInjector();
			const fs = testInjector.resolve<IFileSystem>("fs");
			const realFileSystemInstance = <FileSystem>(
				testInjector.resolve(FileSystem)
			);
			fs.enumerateFilesInDirectorySync =
				realFileSystemInstance.enumerateFilesInDirectorySync;

			const appResourcesContent: string[] = ["file1.ts", "file1.js"];

			fs.exists = (filePath: string) => true;
			fs.getFsStats = (filePath: string) => {
				if (
					filePath === appDirectoryPath ||
					filePath === appResourcesDirectoryPath
				) {
					return <any>{ isDirectory: () => true };
				}

				return <any>{ isDirectory: () => false };
			};

			fs.readDirectory = (dirPath: string) => {
				if (dirPath === appDirectoryPath) {
					return testCase.appFiles;
				}

				if (dirPath === appResourcesDirectoryPath) {
					return appResourcesContent;
				}

				return [];
			};

			const projectDataService =
				testInjector.resolve<IProjectDataService>("projectDataService");
			projectDataService.getProjectData = () =>
				<any>{
					appDirectoryPath,
					appResourcesDirectoryPath,
					projectType: testCase.projectType,
				};

			return { projectDataService, testInjector };
		};

		getAppExecutableFilesTestData.forEach((testCase) => {
			it(`returns correct files for application type ${testCase.projectType}`, () => {
				const { projectDataService } = setupTestCase(testCase);
				const appExecutableFiles =
					projectDataService.getAppExecutableFiles("projectDir");
				assert.deepStrictEqual(appExecutableFiles, testCase.expectedResult);
			});
		});

		it("returns correct files when inner dirs exist in app dir", () => {
			const innerDirName = "innerDir";
			const innerDirPath = join(appDirectoryPath, innerDirName);
			const testCase = {
				projectType: ProjectTypes.NgFlavorName,
				appFiles: [
					"component1.ts",
					"component1.js",
					"component2.ts",
					"App_Resources",
					innerDirName,
				],
				expectedResult: [
					join(appDirectoryPath, "component1.ts"),
					join(appDirectoryPath, "component2.ts"),
					join(innerDirPath, "subcomponent1.ts"),
					join(innerDirPath, "subcomponent2.ts"),
				],
			};
			const { projectDataService, testInjector } = setupTestCase(testCase);
			const fs = testInjector.resolve<IFileSystem>("fs");
			const baseFsReadDirectory = fs.readDirectory;
			const innerDirContents = [
				"subcomponent1.ts",
				"subcomponent1.js",
				"subcomponent2.ts",
				"subcomponent2.js",
			];

			fs.readDirectory = (dirPath) => {
				if (dirPath === innerDirPath) {
					return innerDirContents;
				}

				return baseFsReadDirectory(dirPath);
			};

			const baseFsGetFsStats = fs.getFsStats;
			fs.getFsStats = (filePath: string) => {
				if (filePath === innerDirPath) {
					return <any>{ isDirectory: () => true };
				}

				return baseFsGetFsStats(filePath);
			};

			const appExecutableFiles =
				projectDataService.getAppExecutableFiles("projectDir");
			assert.deepStrictEqual(appExecutableFiles, testCase.expectedResult);
		});
	});

	describe("getRuntimePackage", () => {
		let projectDir: string;

		beforeEach(() => {
			projectDir = nodeFs.mkdtempSync(join(tmpdir(), "ns-runtime-pkg-"));
		});

		afterEach(() => {
			nodeFs.rmSync(projectDir, { recursive: true, force: true });
		});

		const writeInstalledRuntime = (version: string) => {
			const runtimeDir = join(
				projectDir,
				"node_modules",
				"@nativescript",
				"android",
			);
			nodeFs.mkdirSync(runtimeDir, { recursive: true });
			nodeFs.writeFileSync(
				join(runtimeDir, PACKAGE_JSON_FILE_NAME),
				JSON.stringify({ name: "@nativescript/android", version }),
			);
		};

		it("reflects the runtime installed in node_modules after it changes", () => {
			const testInjector = createTestInjector();
			testInjector.register("pluginsService", {
				getDependenciesFromPackageJson: () => ({
					dependencies: [] as { name: string; version: string }[],
					devDependencies: [
						{ name: "@nativescript/android", version: "^9.2.0" },
					],
				}),
			});
			const fs = testInjector.resolve<IFileSystem>("fs");
			fs.readJson = (filePath: string): any =>
				basename(filePath) === PACKAGE_JSON_FILE_NAME &&
				nodeFs.existsSync(filePath)
					? JSON.parse(nodeFs.readFileSync(filePath, "utf8"))
					: null;

			const projectDataService =
				testInjector.resolve<IProjectDataService>("projectDataService");

			writeInstalledRuntime("9.1.3");
			assert.strictEqual(
				projectDataService.getRuntimePackage(projectDir, PlatformTypes.android)
					.version,
				"9.1.3",
			);

			writeInstalledRuntime("9.2.0");
			assert.strictEqual(
				projectDataService.getRuntimePackage(projectDir, PlatformTypes.android)
					.version,
				"9.2.0",
			);
		});

		it("never reads a legacy iOS runtime declaration for Windows", () => {
			const testInjector = createTestInjector();
			testInjector.register("pluginsService", {
				getDependenciesFromPackageJson: () => ({
					dependencies: [] as { name: string; version: string }[],
					devDependencies: [
						{ name: "@nativescript/windows", version: "1.0.0" },
					],
				}),
			});
			const fs = testInjector.resolve<IFileSystem>("fs");
			fs.readJson = (): any => ({
				nativescript: { "tns-ios": { version: "6.5.0" } },
			});

			const projectDataService =
				testInjector.resolve<IProjectDataService>("projectDataService");

			assert.deepStrictEqual(
				projectDataService.getRuntimePackage(projectDir, PlatformTypes.windows),
				{ name: "@nativescript/windows", version: "1.0.0" },
			);
		});
	});
});
