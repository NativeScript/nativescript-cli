import { join, dirname, basename, extname } from "path";
import { EOL } from "os";
import * as _ from "lodash";
import * as ChildProcessLib from "../lib/common/child-process";
import * as ConfigLib from "../lib/config";
import * as ErrorsLib from "../lib/common/errors";
import * as FileSystemLib from "../lib/common/file-system";
import * as HostInfoLib from "../lib/common/host-info";
import * as iOSProjectServiceLib from "../lib/services/ios-project-service";
import { IOSProjectService } from "../lib/services/ios-project-service";
import { IOSEntitlementsService } from "../lib/services/ios-entitlements-service";
import { XcconfigService } from "../lib/services/xcconfig-service";
import * as LoggerLib from "../lib/common/logger/logger";
import * as OptionsLib from "../lib/options";
import * as yok from "../lib/common/yok";
import { DevicesService } from "../lib/common/mobile/mobile-core/devices-service";
import { MobileHelper } from "../lib/common/mobile/mobile-helper";
import { Messages } from "../lib/common/messages/messages";
import { DeviceLogProvider } from "../lib/common/mobile/device-log-provider";
import { LogFilter } from "../lib/common/mobile/log-filter";
import { LoggingLevels } from "../lib/common/mobile/logging-levels";
import { DeviceDiscovery } from "../lib/common/mobile/mobile-core/device-discovery";
import { IOSDeviceDiscovery } from "../lib/common/mobile/mobile-core/ios-device-discovery";
import { AndroidDeviceDiscovery } from "../lib/common/mobile/mobile-core/android-device-discovery";
import { Utils } from "../lib/common/utils";
import { CocoaPodsServiceImpl } from "../lib/services/cocoapods-service";
import { PackageManager } from "../lib/package-manager";
import { NodePackageManager } from "../lib/node-package-manager";
import { YarnPackageManager } from "../lib/yarn-package-manager";

import { assert } from "chai";
import { SettingsService } from "../lib/common/test/unit-tests/stubs";
import { BUILD_XCCONFIG_FILE_NAME } from "../lib/constants";
import {
	ProjectDataStub,
	TempServiceStub,
	ProjectDataServiceStub,
	ProjectConfigServiceStub,
} from "./stubs";
import { xcode } from "../lib/node/xcode";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
} from "fs";
import { tmpdir, userInfo } from "os";
import * as plist from "plist";
import * as path from "path";
import { CocoaPodsPlatformManager } from "../lib/services/cocoapods-platform-manager";
import { XcodebuildService } from "../lib/services/ios/xcodebuild-service";
import { XcodebuildCommandService } from "../lib/services/ios/xcodebuild-command-service";
import { XcodebuildArgsService } from "../lib/services/ios/xcodebuild-args-service";
import { ExportOptionsPlistService } from "../lib/services/ios/export-options-plist-service";
import { IOSSigningService } from "../lib/services/ios/ios-signing-service";
import { IProjectData } from "../lib/definitions/project";
import { IPluginData } from "../lib/definitions/plugins";
import { IXcconfigService } from "../lib/declarations";
import { IInjector } from "../lib/common/definitions/yok";
import { IStringDictionary, IFileSystem } from "../lib/common/declarations";
import { DevicePlatformsConstants } from "../lib/common/mobile/device-platforms-constants";

class IOSSimulatorDiscoveryMock extends DeviceDiscovery {
	public async startLookingForDevices(): Promise<void> {
		return;
	}

	public async checkForDevices(): Promise<void> {
		return;
	}
}

function createTestInjector(
	projectPath: string,
	projectName: string,
	xCode?: IXcode,
): IInjector {
	const testInjector = new yok.Yok();
	testInjector.register("childProcess", ChildProcessLib.ChildProcess);
	testInjector.register("config", ConfigLib.Configuration);
	testInjector.register("errors", ErrorsLib.Errors);
	testInjector.register("fs", FileSystemLib.FileSystem);
	testInjector.register("adb", {});
	testInjector.register("hostInfo", HostInfoLib.HostInfo);
	testInjector.register("injector", testInjector);
	testInjector.register("iOSEmulatorServices", {});
	testInjector.register("cocoapodsService", CocoaPodsServiceImpl);
	testInjector.register(
		"iOSProjectService",
		iOSProjectServiceLib.IOSProjectService,
	);
	testInjector.register("iOSProvisionService", {});
	testInjector.register("xcconfigService", XcconfigService);
	testInjector.register("iOSEntitlementsService", IOSEntitlementsService);
	testInjector.register("logger", LoggerLib.Logger);
	testInjector.register("options", OptionsLib.Options);
	testInjector.register("cocoaPodsPlatformManager", CocoaPodsPlatformManager);
	const projectData = Object.assign({}, ProjectDataStub, {
		platformsDir: join(projectPath, "platforms"),
		projectName: projectName,
		projectPath: projectPath,
		projectFilePath: join(projectPath, "package.json"),
		projectId: "",
		projectIdentifiers: { android: "", ios: "" },
		projectDir: "",
		appDirectoryPath: "",
		appResourcesDirectoryPath: "",
		getAppResourcesDirectoryPath: () => "",
		nsConfig: {
			overridePods: false,
		},
	});
	projectData.projectDir = mkdtempSync(path.join(tmpdir(), "projectDir-"));
	projectData.appDirectoryPath = join(projectData.projectDir, "app");
	projectData.appResourcesDirectoryPath = join(
		projectData.appDirectoryPath,
		"App_Resources",
	);
	testInjector.register("projectData", projectData);
	testInjector.register("projectHelper", {});
	testInjector.register("xcodeSelectService", {
		getXcodeVersion() {
			return {
				major: 14,
			};
		},
	});
	testInjector.register("staticConfig", ConfigLib.StaticConfig);
	testInjector.register("projectDataService", ProjectDataServiceStub);
	testInjector.register("prompter", {});
	testInjector.register("devicePlatformsConstants", DevicePlatformsConstants);
	testInjector.register("devicesService", DevicesService);
	testInjector.register("iOSDeviceDiscovery", IOSDeviceDiscovery);
	testInjector.register("iOSSimulatorDiscovery", IOSSimulatorDiscoveryMock);
	testInjector.register("iOSMacDeviceDiscovery", IOSSimulatorDiscoveryMock);
	testInjector.register("iOSSimResolver", {});
	testInjector.register("androidDeviceDiscovery", AndroidDeviceDiscovery);
	testInjector.register("messages", Messages);
	testInjector.register("mobileHelper", MobileHelper);
	testInjector.register("deviceLogProvider", DeviceLogProvider);
	testInjector.register("timelineProfilerService", {});
	testInjector.register("logFilter", LogFilter);
	testInjector.register("loggingLevels", LoggingLevels);
	testInjector.register("utils", Utils);
	testInjector.register("xcprojService", {
		getXcprojInfo: () => {
			return {
				shouldUseXcproj: false,
			};
		},
		getXcodeprojPath: (projData: IProjectData, projectRoot: string) => {
			return join(projectRoot, projData.projectName + ".xcodeproj");
		},
		checkIfXcodeprojIsRequired: () => ({}),
	});
	testInjector.register("iosDeviceOperations", {});
	testInjector.register("pluginsService", {
		getAllInstalledPlugins: (): string[] => [],
		getAllProductionPlugins: (): string[] => [],
	});
	testInjector.register("androidProcessService", {});
	testInjector.register("sysInfo", {
		getXcodeVersion: async () => "",
	});
	testInjector.register("pbxprojDomXcode", {});
	testInjector.register(
		"xcode",
		xCode || {
			project: class {
				constructor() {
					/* */
				}
				parseSync() {
					/* */
				}
				pbxGroupByName() {
					/* */
				}
				removeTargetsByProductType() {
					/* */
				}
				writeSync() {
					return "";
				}
			},
		},
	);
	testInjector.register("userSettingsService", {
		getSettingValue: async (settingName: string): Promise<void> => undefined,
	});
	testInjector.register("packageManager", PackageManager);
	testInjector.register("projectConfigService", ProjectConfigServiceStub);
	testInjector.register("npm", NodePackageManager);
	testInjector.register("yarn", YarnPackageManager);
	testInjector.register("xcconfigService", XcconfigService);
	testInjector.register("settingsService", SettingsService);
	testInjector.register("httpClient", {});
	testInjector.register("platformEnvironmentRequirements", {});
	testInjector.register("plistParser", {});
	testInjector.register("androidEmulatorServices", {});
	testInjector.register("androidEmulatorDiscovery", {
		on: () => ({}),
	});
	testInjector.register("emulatorHelper", {});
	testInjector.register("filesHashService", {
		hasChangesInShasums: (
			oldPluginNativeHashes: IStringDictionary,
			currentPluginNativeHashes: IStringDictionary,
		) => true,
		generateHashes: async (files: string[]): Promise<IStringDictionary> => ({}),
	});
	testInjector.register("pacoteService", {
		extractPackage: async (
			packageName: string,
			destinationDirectory: string,
			options?: IPacoteExtractOptions,
		): Promise<void> => undefined,
	});
	testInjector.register("iOSExtensionsService", {
		removeExtensions: () => {
			/* */
		},
		addExtensionsFromPath: () => Promise.resolve(),
	});
	testInjector.register("timers", {});
	testInjector.register("iOSSigningService", IOSSigningService);
	testInjector.register("xcodebuildService", XcodebuildService);
	testInjector.register("xcodebuildCommandService", XcodebuildCommandService);
	testInjector.register("xcodebuildArgsService", XcodebuildArgsService);
	testInjector.register("exportOptionsPlistService", ExportOptionsPlistService);

	testInjector.register("iOSWatchAppService", {
		removeWatchApp: () => {
			/* */
		},
		addWatchAppFromPath: () => Promise.resolve(),
	});

	testInjector.register("logSourceMapService", {
		replaceWithOriginalFileLocations: (platform: string, message: string) =>
			message,
	});
	testInjector.register("iOSNativeTargetService", {
		setXcodeTargetBuildConfigurationProperties: () => {
			/* */
		},
	});
	testInjector.register("tempService", TempServiceStub);
	testInjector.register("spmService", {
		applySPMPackages: () => Promise.resolve(),
		ensureSPMDependenciesResolved: () => Promise.resolve(),
	});

	return testInjector;
}

function createPackageJson(
	testInjector: IInjector,
	projectPath: string,
	projectName: string,
) {
	const packageJsonData = {
		name: projectName,
		version: "0.1.0",
		dependencies: {
			"@nativescript/core": "7.0.0",
		},
		devDependencies: {
			"@nativescript/ios": "7.0.0",
			"@nativescript/android": "7.0.0",
		},
	};
	testInjector
		.resolve("fs")
		.writeJson(join(projectPath, "package.json"), packageJsonData);
}

// These suites only define tests on macOS - each body is internally gated on
// darwin. Marking the suite skipped elsewhere is what keeps the runner from
// erroring on an empty suite; an empty suite is only tolerated when skipped.
const describeOnMacOS =
	require("os").platform() === "darwin" ? describe : describe.skip;

describeOnMacOS("Cocoapods support", () => {
	if (require("os").platform() !== "darwin") {
		console.log("Skipping Cocoapods tests. They cannot work on windows");
	} else {
		// const expectedArchExclusions = (projectPath: string) =>
		// 	[
		// 		``,
		// 		`post_install do |installer|`,
		// 		`  post_installNativeScript_CLI_Architecture_Exclusions_0 installer`,
		// 		`end`,
		// 		``,
		// 		`# Begin Podfile - ${projectPath}/platforms/ios/Podfile-exclusions`,
		// 		`def post_installNativeScript_CLI_Architecture_Exclusions_0 (installer)`,
		// 		`  installer.pods_project.build_configurations.each do |config|`,
		// 		`    config.build_settings.delete "VALID_ARCHS"`,
		// 		`    config.build_settings["EXCLUDED_ARCHS_x86_64"] = "arm64 arm64e"`,
		// 		`    config.build_settings["EXCLUDED_ARCHS[sdk=iphonesimulator*]"] = "i386 armv6 armv7 armv7s armv8 $(EXCLUDED_ARCHS_$(NATIVE_ARCH_64_BIT))"`,
		// 		`    config.build_settings["EXCLUDED_ARCHS[sdk=iphoneos*]"] = "i386 armv6 armv7 armv7s armv8 x86_64"`,
		// 		`  end`,
		// 		`end`,
		// 		`# End Podfile`,
		// 	].join("\n");

		it("adds а base Podfile", async () => {
			const projectName = "projectDirectory";
			const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

			const testInjector = createTestInjector(projectPath, projectName);
			const fs: IFileSystem = testInjector.resolve("fs");
			const cocoapodsService = testInjector.resolve("cocoapodsService");

			// const packageJsonData = {
			// 	"name": "myProject",
			// 	"version": "0.1.0",
			// 	"nativescript": {
			// 		"id": "org.nativescript.myProject",
			// 		"tns-ios": {
			// 			"version": "1.0.0"
			// 		}
			// 	}
			// };
			// fs.writeJson(join(projectPath, "package.json"), packageJsonData);
			createPackageJson(testInjector, projectPath, "myProject");

			const platformsFolderPath = join(projectPath, "platforms", "ios");
			fs.createDirectory(platformsFolderPath);

			const iOSProjectService = testInjector.resolve("iOSProjectService");
			iOSProjectService.createPbxProj = () => {
				return {
					updateBuildProperty: () => {
						return {};
					},
					pbxXCBuildConfigurationSection: () => {
						return {};
					},
				};
			};
			iOSProjectService.savePbxProj = (): Promise<void> => Promise.resolve();

			const projectData: IProjectData = testInjector.resolve("projectData");
			const basePodfileModuleName = "BasePodfile";

			const basePodfilePath = join(
				projectData.appDirectoryPath,
				"App_Resources",
				"iOS",
				"Podfile",
			);
			const pluginPodfileContent = [
				"source 'https://github.com/CocoaPods/Specs.git'",
				"platform :ios, '8.1'",
				"pod 'GoogleMaps'",
			].join("\n");
			fs.writeFile(basePodfilePath, pluginPodfileContent);

			projectData.podfilePath = basePodfilePath;

			await cocoapodsService.applyPodfileToProject(
				basePodfileModuleName,
				basePodfilePath,
				projectData,
				iOSProjectService.getPlatformData(projectData),
			);

			const projectPodfilePath = join(platformsFolderPath, "Podfile");
			assert.isTrue(
				fs.exists(projectPodfilePath),
				`File ${projectPodfilePath} must exist as we have already applied Podfile to it.`,
			);

			const actualProjectPodfileContent = fs.readText(projectPodfilePath);
			const expectedPluginPodfileContent = [
				"source 'https://github.com/CocoaPods/Specs.git'",
				"# platform :ios, '8.1'",
				"pod 'GoogleMaps'",
			].join("\n");
			const expectedPlatformSection = [
				`# NativeScriptPlatformSection ${basePodfilePath} with 8.1`,
				"platform :ios, '8.1'",
				"# End NativeScriptPlatformSection\n",
			].join("\n");
			const expectedProjectPodfileContent = [
				"use_frameworks!\n",
				`target "${projectName}" do`,
				expectedPlatformSection,
				`# Begin Podfile - ${basePodfilePath}`,
				expectedPluginPodfileContent,
				"# End Podfile",
				"end",
			].join("\n");
			assert.equal(actualProjectPodfileContent, expectedProjectPodfileContent);

			fs.deleteFile(basePodfilePath);

			await cocoapodsService.applyPodfileToProject(
				basePodfileModuleName,
				basePodfilePath,
				projectData,
				iOSProjectService.getPlatformData(projectData),
			);
			assert.isFalse(
				fs.exists(projectPodfilePath),
				`The projectPodfilePath (${projectPodfilePath}) must not exist when all Podfiles have been deleted and project is prepared again. (i.e. CLI should delete the project Podfile in this case)`,
			);
		});

		it("adds plugin with Podfile", async () => {
			const projectName = "projectDirectory";
			const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

			const testInjector = createTestInjector(projectPath, projectName);
			// Keeps the expected Podfile to the plugin's own section.
			testInjector.resolve("iOSProjectService").getCompilationCacheSettings =
				(): null => null;
			const fs: IFileSystem = testInjector.resolve("fs");

			const packageJsonData = {
				name: "myProject",
				version: "0.1.0",
				nativescript: {
					id: "org.nativescript.myProject",
					"tns-ios": {
						version: "1.0.0",
					},
				},
			};
			fs.writeJson(join(projectPath, "package.json"), packageJsonData);

			const platformsFolderPath = join(projectPath, "platforms", "ios");
			fs.createDirectory(platformsFolderPath);

			const iOSProjectService = testInjector.resolve("iOSProjectService");
			iOSProjectService.prepareFrameworks = (
				pluginPlatformsFolderPath: string,
				pluginData: IPluginData,
			): Promise<void> => {
				return Promise.resolve();
			};
			iOSProjectService.prepareStaticLibs = (
				pluginPlatformsFolderPath: string,
				pluginData: IPluginData,
			): Promise<void> => {
				return Promise.resolve();
			};
			iOSProjectService.createPbxProj = () => {
				return {
					updateBuildProperty: () => {
						return {};
					},
					pbxXCBuildConfigurationSection: () => {
						return {};
					},
				};
			};
			iOSProjectService.savePbxProj = (): Promise<void> => Promise.resolve();

			const pluginPath = mkdtempSync(path.join(tmpdir(), "pluginDirectory-"));
			const samplePluginPlatformsFolderPath = join(
				pluginPath,
				"platforms",
				"ios",
			);
			const pluginPodfilePath = join(
				samplePluginPlatformsFolderPath,
				"Podfile",
			);
			const pluginPodfileContent = [
				"source 'https://github.com/CocoaPods/Specs.git'",
				"platform :ios, '8.1'",
				"pod 'GoogleMaps'",
			].join("\n");
			fs.writeFile(pluginPodfilePath, pluginPodfileContent);

			const samplePluginData = {
				pluginPlatformsFolderPath(platform: string): string {
					return samplePluginPlatformsFolderPath;
				},
				name: "somePlugin",
			};
			const projectData: IProjectData = testInjector.resolve("projectData");
			const pluginsService = testInjector.resolve("pluginsService");
			pluginsService.getAllProductionPlugins = () => {
				return [samplePluginData];
			};
			const cocoapodsService = testInjector.resolve("cocoapodsService");
			cocoapodsService.executePodInstall = async () => {
				/* */
			};

			await iOSProjectService.handleNativeDependenciesChange(projectData);

			const projectPodfilePath = join(platformsFolderPath, "Podfile");
			assert.isTrue(fs.exists(projectPodfilePath));

			const actualProjectPodfileContent = fs.readText(projectPodfilePath);
			const expectedPluginPodfileContent = [
				"source 'https://github.com/CocoaPods/Specs.git'",
				"# platform :ios, '8.1'",
				"pod 'GoogleMaps'",
			].join("\n");
			const expectedPlatformSection = [
				`# NativeScriptPlatformSection ${pluginPodfilePath} with 8.1`,
				"platform :ios, '8.1'",
				"# End NativeScriptPlatformSection\n",
			].join("\n");

			const expectedProjectPodfileContent = [
				"use_frameworks!\n",
				`target "${projectName}" do`,
				expectedPlatformSection,
				`# Begin Podfile - ${pluginPodfilePath}`,
				expectedPluginPodfileContent,
				"# End Podfile",
				// only on xcode 12
				// expectedArchExclusions(projectPath),
				"end",
			].join("\n");
			assert.equal(actualProjectPodfileContent, expectedProjectPodfileContent);
		});
		it("adds and removes plugin with Podfile", async () => {
			const projectName = "projectDirectory2";
			const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

			const testInjector = createTestInjector(projectPath, projectName);
			// Keeps the expected Podfile to the plugin's own section.
			testInjector.resolve("iOSProjectService").getCompilationCacheSettings =
				(): null => null;
			const fs: IFileSystem = testInjector.resolve("fs");

			const packageJsonData = {
				name: "myProject2",
				version: "0.1.0",
				nativescript: {
					id: "org.nativescript.myProject2",
					"tns-ios": {
						version: "1.0.0",
					},
				},
			};
			fs.writeJson(join(projectPath, "package.json"), packageJsonData);

			const platformsFolderPath = join(projectPath, "platforms", "ios");
			fs.createDirectory(platformsFolderPath);

			const iOSProjectService = testInjector.resolve("iOSProjectService");
			iOSProjectService.prepareFrameworks = (
				pluginPlatformsPath: string,
				pluginData: IPluginData,
			): Promise<void> => {
				return Promise.resolve();
			};
			iOSProjectService.prepareStaticLibs = (
				pluginPlatformsPath: string,
				pluginData: IPluginData,
			): Promise<void> => {
				return Promise.resolve();
			};
			iOSProjectService.createPbxProj = () => {
				return {
					updateBuildProperty: () => {
						return {};
					},
					pbxXCBuildConfigurationSection: () => {
						return {};
					},
					hash: { project: { objects: {} } },
				};
			};
			iOSProjectService.savePbxProj = (): Promise<void> => Promise.resolve();

			const pluginPath = mkdtempSync(path.join(tmpdir(), "pluginDirectory-"));
			const samplePluginPlatformsFolderPath = join(
				pluginPath,
				"platforms",
				"ios",
			);
			const pluginPodfilePath = join(
				samplePluginPlatformsFolderPath,
				"Podfile",
			);
			const pluginPodfileContent = [
				"source 'https://github.com/CocoaPods/Specs.git'",
				"platform :ios, '8.1'",
				"pod 'GoogleMaps'",
			].join("\n");
			fs.writeFile(pluginPodfilePath, pluginPodfileContent);

			const samplePluginData = {
				pluginPlatformsFolderPath(platform: string): string {
					return samplePluginPlatformsFolderPath;
				},
				name: "pluginName",
				fullPath: "fullPath",
			};
			const projectData: IProjectData = testInjector.resolve("projectData");
			const pluginsService = testInjector.resolve("pluginsService");
			pluginsService.getAllProductionPlugins = () => {
				return [samplePluginData];
			};
			const cocoapodsService = testInjector.resolve("cocoapodsService");
			cocoapodsService.executePodInstall = async () => {
				/* */
			};

			await iOSProjectService.handleNativeDependenciesChange(projectData);

			const projectPodfilePath = join(platformsFolderPath, "Podfile");
			assert.isTrue(fs.exists(projectPodfilePath));

			let actualProjectPodfileContent = fs.readText(projectPodfilePath);
			const expectedPluginPodfileContent = [
				"source 'https://github.com/CocoaPods/Specs.git'",
				"# platform :ios, '8.1'",
				"pod 'GoogleMaps'",
			].join("\n");
			const expectedPlatformSection = [
				`# NativeScriptPlatformSection ${pluginPodfilePath} with 8.1`,
				"platform :ios, '8.1'",
				"# End NativeScriptPlatformSection\n",
			].join("\n");
			const expectedProjectPodfileContent = [
				"use_frameworks!\n",
				`target "${projectName}" do`,
				expectedPlatformSection,
				`# Begin Podfile - ${pluginPodfilePath}`,
				expectedPluginPodfileContent,
				"# End Podfile",
				// only on XCode 12
				// expectedArchExclusions(projectPath),
				"end",
			].join("\n");
			assert.equal(actualProjectPodfileContent, expectedProjectPodfileContent);

			await iOSProjectService.removePluginNativeCode(
				samplePluginData,
				projectData,
			);

			assert.isFalse(fs.exists(projectPodfilePath));

			// only on xcode12
			// const expectedProjectPodfileContentAfter = [
			// 	"use_frameworks!\n",
			// 	`target "${projectName}" do`,
			// 	"",
			//  expectedArchExclusions(projectPath),
			// 	"end",
			// ].join("\n");
			// actualProjectPodfileContent = fs.readText(projectPodfilePath);
			// assert.equal(
			// 	actualProjectPodfileContent,
			// 	expectedProjectPodfileContentAfter
			// );
		});
	}
});

describeOnMacOS("Source code support", () => {
	if (require("os").platform() !== "darwin") {
		console.log(
			"Skipping Source code in plugin tests. They cannot work on windows",
		);
	} else {
		const getProjectWithoutPlugins = async (files: string[]) => {
			// Arrange
			const projectName = "projectDirectory";
			const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));
			const testInjector = createTestInjector(projectPath, projectName, xcode);
			const fs: IFileSystem = testInjector.resolve("fs");

			const packageJsonData = {
				name: "myProject",
				version: "0.1.0",
				nativescript: {
					id: "org.nativescript.myProject",
					"tns-ios": {
						version: "1.0.0",
					},
				},
			};
			fs.writeJson(join(projectPath, "package.json"), packageJsonData);

			const platformsFolderPath = join(projectPath, "platforms", "ios");
			fs.createDirectory(platformsFolderPath);

			const xcprojService = testInjector.resolve("xcprojService");
			xcprojService.getXcodeprojPath = () => {
				return join(__dirname, "files");
			};

			const iOSProjectService = testInjector.resolve("iOSProjectService");
			let pbxProj: any;
			iOSProjectService.savePbxProj = (project: any): Promise<void> => {
				pbxProj = project;
				return Promise.resolve();
			};

			const projectData: IProjectData = testInjector.resolve("projectData");

			const platformSpecificAppResourcesPath = join(
				projectData.appResourcesDirectoryPath,
				iOSProjectService.getPlatformData(projectData).normalizedPlatformName,
			);

			files.forEach((file) => {
				const fullPath = join(platformSpecificAppResourcesPath, file);
				fs.createDirectory(dirname(fullPath));
				fs.writeFile(fullPath, "");
			});

			await iOSProjectService.prepareNativeSourceCode(
				"src",
				platformSpecificAppResourcesPath,
				projectData,
			);

			return pbxProj;
		};

		const preparePluginWithFiles = async (
			files: string[],
			prepareMethodToCall: string,
		) => {
			// Arrange
			const projectName = "projectDirectory";
			const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));
			const testInjector = createTestInjector(projectPath, projectName, xcode);
			const fs: IFileSystem = testInjector.resolve("fs");

			const packageJsonData = {
				name: "myProject",
				version: "0.1.0",
				nativescript: {
					id: "org.nativescript.myProject",
					"tns-ios": {
						version: "1.0.0",
					},
				},
			};
			fs.writeJson(join(projectPath, "package.json"), packageJsonData);

			const platformsFolderPath = join(projectPath, "platforms", "ios");
			fs.createDirectory(platformsFolderPath);

			const iOSProjectService = testInjector.resolve("iOSProjectService");

			const mockPrepareMethods = [
				"prepareFrameworks",
				"prepareStaticLibs",
				"prepareResources",
				"prepareNativeSourceCode",
			];

			mockPrepareMethods
				.filter((m) => m !== prepareMethodToCall)
				.forEach((methodName) => {
					iOSProjectService[methodName] = (
						pluginPlatformsFolderPath: string,
						pluginData: IPluginData,
					): Promise<void> => {
						return Promise.resolve();
					};
				});

			const xcprojService = testInjector.resolve("xcprojService");
			xcprojService.getXcodeprojPath = () => {
				return join(__dirname, "files");
			};

			let pbxProj: any;
			iOSProjectService.savePbxProj = (project: any): Promise<void> => {
				pbxProj = project;
				return Promise.resolve();
			};

			const pluginPath = mkdtempSync(path.join(tmpdir(), "pluginDirectory-"));
			const samplePluginPlatformsFolderPath = join(
				pluginPath,
				"platforms",
				"ios",
			);
			files.forEach((file) => {
				const fullPath = join(samplePluginPlatformsFolderPath, file);
				fs.createDirectory(dirname(fullPath));
				fs.writeFile(fullPath, "");
			});

			const samplePluginData = {
				name: "testPlugin",
				pluginPlatformsFolderPath(platform: string): string {
					return samplePluginPlatformsFolderPath;
				},
			};

			const projectData: IProjectData = testInjector.resolve("projectData");

			// Act
			await iOSProjectService.preparePluginNativeCode(
				samplePluginData,
				projectData,
			);

			return pbxProj;
		};

		it("adds source files in Sources build phase", async () => {
			const sourceFileNames = [
				"src/Header.h",
				"src/ObjC.m",
				"src/nested/Header.hpp",
				"src/nested/Source.cpp",
				"src/nested/ObjCpp.mm",
				"src/nested/level2/Header2.hxx",
				"src/nested/level2/Source2.cxx",
				"src/nested/level2/Source3.c",
				"src/SomeOtherExtension.donotadd",
			];

			const projectName = "projectDirectory";
			const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));
			const testInjector = createTestInjector(projectPath, projectName, xcode);
			const fs: IFileSystem = testInjector.resolve("fs");

			const platformsFolderPath = join(projectPath, "platforms", "ios");
			fs.createDirectory(platformsFolderPath);

			const pbxProj = await await getProjectWithoutPlugins(sourceFileNames);

			const pbxFileReference = pbxProj.hash.project.objects.PBXFileReference;
			const pbxFileReferenceValues = Object.keys(pbxFileReference).map(
				(key) => pbxFileReference[key],
			);
			const buildPhaseFiles =
				pbxProj.hash.project.objects.PBXSourcesBuildPhase[
					"858B83F218CA22B800AB12DE"
				].files;

			sourceFileNames
				.map((file) => basename(file))
				.forEach((baseName) => {
					const ext = extname(baseName);
					const shouldBeAdded = ext !== ".donotadd";
					assert.notEqual(
						pbxFileReferenceValues.indexOf(baseName),
						-1,
						`${baseName} not added to PBXFileRefereces`,
					);

					const buildPhaseFile = buildPhaseFiles.find((fileObject: any) =>
						fileObject.comment.startsWith(baseName),
					);
					if (shouldBeAdded && !extname(baseName).startsWith(".h")) {
						assert.isDefined(
							buildPhaseFile,
							`${baseName} not added to PBXSourcesBuildPhase`,
						);
						assert.include(
							buildPhaseFile.comment,
							"in Sources",
							`${baseName} must be added to Sources group`,
						);
					} else {
						assert.isUndefined(
							buildPhaseFile,
							`${baseName} is added to PBXSourcesBuildPhase, but it shouldn't have been.`,
						);
					}
				});
		});

		it("adds plugin with Source files", async () => {
			const sourceFileNames = [
				"src/Header.h",
				"src/ObjC.m",
				"src/nested/Header.hpp",
				"src/nested/Source.cpp",
				"src/nested/ObjCpp.mm",
				"src/nested/level2/Header2.hxx",
				"src/nested/level2/Source2.cxx",
				"src/nested/level2/Source3.c",
				"src/SomeOtherExtension.donotadd",
			];

			const pbxProj = await preparePluginWithFiles(
				sourceFileNames,
				"prepareNativeSourceCode",
			);

			const pbxFileReference = pbxProj.hash.project.objects.PBXFileReference;
			const pbxFileReferenceValues = Object.keys(pbxFileReference).map(
				(key) => pbxFileReference[key],
			);
			const buildPhaseFiles =
				pbxProj.hash.project.objects.PBXSourcesBuildPhase[
					"858B83F218CA22B800AB12DE"
				].files;

			sourceFileNames
				.map((file) => basename(file))
				.forEach((baseName) => {
					const ext = extname(baseName);
					const shouldBeAdded = ext !== ".donotadd";
					assert.notEqual(
						pbxFileReferenceValues.indexOf(baseName),
						-1,
						`${baseName} not added to PBXFileRefereces`,
					);

					const buildPhaseFile = buildPhaseFiles.find((fileObject: any) =>
						fileObject.comment.startsWith(baseName),
					);
					if (shouldBeAdded && !extname(baseName).startsWith(".h")) {
						assert.isDefined(
							buildPhaseFile,
							`${baseName} not added to PBXSourcesBuildPhase`,
						);
						assert.include(
							buildPhaseFile.comment,
							"in Sources",
							`${baseName} must be added to Sources group`,
						);
					} else {
						assert.isUndefined(
							buildPhaseFile,
							`${baseName} was added to PBXSourcesBuildPhase, but it shouldn't have been`,
						);
					}
				});
		});
		it("adds plugin with Resource files", async () => {
			const resFileNames = [
				"Resources/Image.png",
				"Resources/Jpeg.jpg",
				"Resources/screen.xib",
				"Resources/TestBundle.bundle/bundled.png",
			];

			const pbxProj = await preparePluginWithFiles(
				resFileNames,
				"prepareResources",
			);

			const pbxFileReference = pbxProj.hash.project.objects.PBXFileReference;
			const pbxFileReferenceValues = Object.keys(pbxFileReference).map(
				(key) => pbxFileReference[key],
			);
			const buildPhaseFiles =
				pbxProj.hash.project.objects.PBXResourcesBuildPhase[
					"858B842C18CA22B800AB12DE"
				].files;

			resFileNames.forEach((filename) => {
				const dirName = dirname(filename);
				const fileToCheck = dirName.endsWith(".bundle") ? dirName : filename;
				const fileName = basename(fileToCheck);

				assert.isTrue(
					pbxFileReferenceValues.indexOf(fileName) !== -1,
					`Resource ${filename} not added to PBXFileRefereces`,
				);

				const buildPhaseFile = buildPhaseFiles.find((fileObject: any) =>
					fileObject.comment.startsWith(fileName),
				);
				assert.isDefined(
					buildPhaseFile,
					`${fileToCheck} not added to PBXResourcesBuildPhase`,
				);
				assert.include(
					buildPhaseFile.comment,
					"in Resources",
					`${fileToCheck} must be added to Resources group`,
				);
			});
		});
	}
});

describeOnMacOS("Static libraries support", () => {
	if (require("os").platform() !== "darwin") {
		console.log("Skipping static library tests. They work only on darwin.");
		return;
	}

	const projectName = "TNSApp";
	const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));
	const libraryName = "testLibrary1";
	const headers = ["TestHeader1.h", "TestHeader2.h"];
	const testInjector = createTestInjector(projectPath, projectName);
	const fs: IFileSystem = testInjector.resolve("fs");
	const staticLibraryPath = join(
		join(
			mkdtempSync(path.join(tmpdir(), "pluginDirectory-")),
			"platforms",
			"ios",
		),
	);
	const staticLibraryHeadersPath = join(
		staticLibraryPath,
		"include",
		libraryName,
	);

	it("checks validation of header files", async () => {
		const iOSProjectService = testInjector.resolve("iOSProjectService");
		fs.ensureDirectoryExists(staticLibraryHeadersPath);
		_.each(headers, (header) => {
			fs.writeFile(join(staticLibraryHeadersPath, header), "");
		});

		// Add all header files.
		fs.writeFile(join(staticLibraryHeadersPath, libraryName + ".a"), "");

		let error: any;
		try {
			await iOSProjectService.validateStaticLibrary(
				join(staticLibraryPath, libraryName + ".a"),
			);
		} catch (err) {
			error = err;
		}

		assert.instanceOf(
			error,
			Error,
			"Expect to fail, the .a file is not a static library.",
		);
	});

	it("checks generation of modulemaps", () => {
		const iOSProjectService = testInjector.resolve("iOSProjectService");
		fs.ensureDirectoryExists(staticLibraryHeadersPath);
		_.each(headers, (header) => {
			fs.writeFile(join(staticLibraryHeadersPath, header), "");
		});

		// The modulemap is written into a CLI-managed dir (not next to the
		// headers / not in node_modules) and references the headers in place.
		const modulemapDir = join(projectPath, ".plugins", libraryName);
		const generated = iOSProjectService.generateModulemap(
			staticLibraryHeadersPath,
			libraryName,
			modulemapDir,
		);
		assert.isTrue(generated);

		// Read the generated modulemap and verify it.
		let modulemap = fs.readFile(join(modulemapDir, "module.modulemap"));
		const headerCommands = _.map(
			headers,
			(value) =>
				`header "${path.relative(
					modulemapDir,
					join(staticLibraryHeadersPath, value),
				)}"`,
		);
		const modulemapExpectation = `module ${libraryName} { explicit module ${libraryName} { ${headerCommands.join(
			" ",
		)} } }`;

		assert.equal(modulemap, modulemapExpectation);

		// Delete all header files. And try to regenerate modulemap.
		_.each(headers, (header) => {
			fs.deleteFile(join(staticLibraryHeadersPath, header));
		});
		const regenerated = iOSProjectService.generateModulemap(
			staticLibraryHeadersPath,
			libraryName,
			modulemapDir,
		);
		assert.isFalse(regenerated);

		let error: any;
		try {
			modulemap = fs.readFile(join(modulemapDir, "module.modulemap"));
		} catch (err) {
			error = err;
		}

		assert.instanceOf(
			error,
			Error,
			"Expect to fail, there shouldn't be a module.modulemap file.",
		);
	});
});

describe("Relative paths", () => {
	it("checks for correct calculation of relative paths", () => {
		const projectName = "projectDirectory";
		const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));
		const subpath = join(projectPath, "sub", "path");

		const testInjector = createTestInjector(projectPath, projectName);
		createPackageJson(testInjector, projectPath, projectName);
		const iOSProjectService = testInjector.resolve("iOSProjectService");
		const projectData: IProjectData = testInjector.resolve("projectData");

		const result = iOSProjectService.getLibSubpathRelativeToProjectPath(
			subpath,
			projectData,
		);
		assert.equal(result, join("..", "..", "sub", "path"));
	});
});

describeOnMacOS("Merge Project XCConfig files", () => {
	if (require("os").platform() !== "darwin") {
		console.log(
			"Skipping 'Merge Project XCConfig files' tests. They can work only on macOS",
		);
		return;
	}
	const assertPropertyValues = (
		expected: any,
		xcconfigPath: string,
		injector: IInjector,
	) => {
		const service = <IXcconfigService>injector.resolve("xcconfigService");
		_.forOwn(expected, (value, key) => {
			const actual = service.readPropertyValue(xcconfigPath, key);
			assert.equal(actual, value);
		});
	};

	let projectName: string;
	let projectPath: string;
	let projectRoot: string;
	let testInjector: IInjector;
	let iOSProjectService: IOSProjectService;
	let projectData: IProjectData;
	let fs: IFileSystem;
	let appResourcesXcconfigPath: string;
	let appResourceXCConfigContent: string;
	let iOSEntitlementsService: IOSEntitlementsService;
	let xcconfigService: IXcconfigService;

	beforeEach(() => {
		projectName = "projectDirectory";
		projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

		testInjector = createTestInjector(projectPath, projectName);
		iOSProjectService = testInjector.resolve("iOSProjectService");
		projectData = testInjector.resolve("projectData");
		projectData.projectDir = projectPath;
		projectData.appResourcesDirectoryPath = join(
			projectData.projectDir,
			"app",
			"App_Resources",
		);

		iOSEntitlementsService = testInjector.resolve("iOSEntitlementsService");

		appResourcesXcconfigPath = join(
			projectData.appResourcesDirectoryPath,
			"iOS",
			BUILD_XCCONFIG_FILE_NAME,
		);
		appResourceXCConfigContent = `CODE_SIGN_IDENTITY = iPhone Distribution
			// To build for device with XCode you need to specify your development team. More info: https://developer.apple.com/library/prerelease/content/releasenotes/DeveloperTools/RN-Xcode/Introduction.html
			// DEVELOPMENT_TEAM = YOUR_TEAM_ID;
			ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;
			ASSETCATALOG_COMPILER_LAUNCHIMAGE_NAME = LaunchImage;
			`;
		const testPackageJson = {
			name: "test-project",
			version: "0.0.1",
		};
		fs = testInjector.resolve("fs");
		fs.writeJson(join(projectPath, "package.json"), testPackageJson);
		xcconfigService = testInjector.resolve("xcconfigService");
		projectRoot = iOSProjectService.getPlatformData(projectData).projectRoot;
	});

	it("Uses the build.xcconfig file content from App_Resources", async () => {
		// setup app_resource build.xcconfig
		fs.writeFile(appResourcesXcconfigPath, appResourceXCConfigContent);

		// run merge for all release: debug|release
		for (const release in [true, false]) {
			await (<any>iOSProjectService).mergeProjectXcconfigFiles(projectData);

			const destinationFilePaths =
				xcconfigService.getPluginsXcconfigFilePaths(projectRoot);

			_.each(destinationFilePaths, (destinationFilePath) => {
				assert.isTrue(
					fs.exists(destinationFilePath),
					"Target build xcconfig is missing for release: " + release,
				);
				const expected = {
					ASSETCATALOG_COMPILER_APPICON_NAME: "AppIcon",
					ASSETCATALOG_COMPILER_LAUNCHIMAGE_NAME: "LaunchImage",
					CODE_SIGN_IDENTITY: "iPhone Distribution",
				};
				assertPropertyValues(expected, destinationFilePath, testInjector);
			});
		}
	});

	it("The app's build.xcconfig wins over a plugin's", async () => {
		fs.writeFile(
			appResourcesXcconfigPath,
			`CLANG_CXX_LANGUAGE_STANDARD = c++20${EOL}`,
		);

		const pluginPlatformsFolderPath = join(projectPath, "somePlugin", "ios");
		fs.writeFile(
			join(pluginPlatformsFolderPath, BUILD_XCCONFIG_FILE_NAME),
			`CLANG_CXX_LANGUAGE_STANDARD = c++17${EOL}GCC_C_LANGUAGE_STANDARD = gnu17${EOL}`,
		);

		const pluginsService = testInjector.resolve("pluginsService");
		pluginsService.getAllProductionPlugins = () => [
			{
				name: "somePlugin",
				pluginPlatformsFolderPath: () => pluginPlatformsFolderPath,
			},
		];

		await (<any>iOSProjectService).mergeProjectXcconfigFiles(projectData);

		_.each(
			xcconfigService.getPluginsXcconfigFilePaths(projectRoot),
			(destinationFilePath) => {
				assertPropertyValues(
					{
						// The app pinned this, so the plugin's c++17 must not win.
						CLANG_CXX_LANGUAGE_STANDARD: "c++20",
						// Keys the app says nothing about still come from the plugin.
						GCC_C_LANGUAGE_STANDARD: "gnu17",
					},
					destinationFilePath,
					testInjector,
				);
			},
		);
	});

	it("Accumulates $(inherited) settings across the app, the plugins and the pods", async () => {
		fs.writeFile(
			appResourcesXcconfigPath,
			`HEADER_SEARCH_PATHS = $(inherited) "$(SRCROOT)/AppHeaders"${EOL}`,
		);

		const pluginPlatformsFolderPath = join(projectPath, "somePlugin", "ios");
		fs.writeFile(
			join(pluginPlatformsFolderPath, BUILD_XCCONFIG_FILE_NAME),
			`HEADER_SEARCH_PATHS = $(inherited) "$(SRCROOT)/PluginHeaders"${EOL}`,
		);

		const pluginsService = testInjector.resolve("pluginsService");
		pluginsService.getAllProductionPlugins = () => [
			{
				name: "somePlugin",
				pluginPlatformsFolderPath: () => pluginPlatformsFolderPath,
			},
		];

		await (<any>iOSProjectService).mergeProjectXcconfigFiles(projectData);

		// The pods xcconfig is merged in a later prepare step, once `pod install`
		// has produced it.
		const podXcconfigPath = join(projectPath, "pods.xcconfig");
		fs.writeFile(
			podXcconfigPath,
			`HEADER_SEARCH_PATHS = $(inherited) "\${PODS_ROOT}/Headers/Public"${EOL}`,
		);

		for (const destinationFilePath of _.values(
			xcconfigService.getPluginsXcconfigFilePaths(projectRoot),
		)) {
			await xcconfigService.mergeFiles(podXcconfigPath, destinationFilePath);

			assertPropertyValues(
				{
					HEADER_SEARCH_PATHS:
						'$(inherited) "$(SRCROOT)/AppHeaders" "$(SRCROOT)/PluginHeaders" "${PODS_ROOT}/Headers/Public"',
				},
				destinationFilePath,
				testInjector,
			);
		}
	});

	it("The app's build.xcconfig replaces a plugin's list setting when it drops $(inherited)", async () => {
		fs.writeFile(
			appResourcesXcconfigPath,
			`HEADER_SEARCH_PATHS = "$(SRCROOT)/OnlyMine"${EOL}`,
		);

		const pluginPlatformsFolderPath = join(projectPath, "somePlugin", "ios");
		fs.writeFile(
			join(pluginPlatformsFolderPath, BUILD_XCCONFIG_FILE_NAME),
			`HEADER_SEARCH_PATHS = $(inherited) "$(SRCROOT)/PluginHeaders"${EOL}`,
		);

		const pluginsService = testInjector.resolve("pluginsService");
		pluginsService.getAllProductionPlugins = () => [
			{
				name: "somePlugin",
				pluginPlatformsFolderPath: () => pluginPlatformsFolderPath,
			},
		];

		await (<any>iOSProjectService).mergeProjectXcconfigFiles(projectData);

		_.each(
			xcconfigService.getPluginsXcconfigFilePaths(projectRoot),
			(destinationFilePath) => {
				assertPropertyValues(
					{ HEADER_SEARCH_PATHS: '"$(SRCROOT)/OnlyMine"' },
					destinationFilePath,
					testInjector,
				);
			},
		);
	});

	it("Adds the entitlements property if not set by the user", async () => {
		for (const release in [true, false]) {
			const realExistsFunction = testInjector.resolve("fs").exists;

			testInjector.resolve("fs").exists = (filePath: string) => {
				if (
					iOSEntitlementsService.getPlatformsEntitlementsPath(projectData) ===
					filePath
				) {
					return true;
				}

				return realExistsFunction(filePath);
			};

			await (<any>iOSProjectService).mergeProjectXcconfigFiles(projectData, {
				release,
			});

			const destinationFilePaths =
				xcconfigService.getPluginsXcconfigFilePaths(projectRoot);

			_.each(destinationFilePaths, (destinationFilePath) => {
				assert.isTrue(
					fs.exists(destinationFilePath),
					"Target build xcconfig is missing for release: " + release,
				);
				const expected = {
					CODE_SIGN_ENTITLEMENTS:
						iOSEntitlementsService.getPlatformsEntitlementsRelativePath(
							projectData,
						),
				};
				assertPropertyValues(expected, destinationFilePath, testInjector);
			});
		}
	});

	it("The user specified entitlements property takes precedence", async () => {
		// setup app_resource build.xcconfig
		const expectedEntitlementsFile = "user.entitlements";
		const xcconfigEntitlements =
			appResourceXCConfigContent +
			`${EOL}CODE_SIGN_ENTITLEMENTS = ${expectedEntitlementsFile}`;
		fs.writeFile(appResourcesXcconfigPath, xcconfigEntitlements);

		await (<any>iOSProjectService).mergeProjectXcconfigFiles(projectData);

		const destinationFilePaths =
			xcconfigService.getPluginsXcconfigFilePaths(projectRoot);

		_.each(destinationFilePaths, (destinationFilePath) => {
			assert.isTrue(
				fs.exists(destinationFilePath),
				`Target build xcconfig ${destinationFilePath} is missing.`,
			);
			const expected = {
				ASSETCATALOG_COMPILER_APPICON_NAME: "AppIcon",
				ASSETCATALOG_COMPILER_LAUNCHIMAGE_NAME: "LaunchImage",
				CODE_SIGN_IDENTITY: "iPhone Distribution",
				CODE_SIGN_ENTITLEMENTS: expectedEntitlementsFile,
			};
			assertPropertyValues(expected, destinationFilePath, testInjector);
		});
	});

	it("creates plugins-<config>.xcconfig with only the compilation cache settings when there are no build.xcconfig in App_Resources and in plugins", async () => {
		await (<any>iOSProjectService).mergeProjectXcconfigFiles(projectData);

		const destinationFilePaths =
			xcconfigService.getPluginsXcconfigFilePaths(projectRoot);

		_.each(destinationFilePaths, (destinationFilePath) => {
			assert.isTrue(
				fs.exists(destinationFilePath),
				`Target build xcconfig ${destinationFilePath} is missing.`,
			);
			assert.equal(
				xcconfigService.readPropertyValue(
					destinationFilePath,
					"COMPILATION_CACHE_ENABLE_CACHING",
				),
				"YES",
			);
			assert.equal(
				xcconfigService.readPropertyValue(
					destinationFilePath,
					"COMPILATION_CACHE_CAS_PATH",
				),
				path.join(
					projectData.platformsDir,
					".cache",
					"ios",
					"CompilationCache",
				),
			);
		});
	});

	it("lets the app's build.xcconfig turn compilation caching off", async () => {
		fs.writeFile(
			appResourcesXcconfigPath,
			"COMPILATION_CACHE_ENABLE_CACHING = NO",
		);

		await (<any>iOSProjectService).mergeProjectXcconfigFiles(projectData);

		_.each(
			xcconfigService.getPluginsXcconfigFilePaths(projectRoot),
			(destinationFilePath) => {
				assert.equal(
					xcconfigService.readPropertyValue(
						destinationFilePath,
						"COMPILATION_CACHE_ENABLE_CACHING",
					),
					"NO",
				);
			},
		);
	});
});

describeOnMacOS("Removing a plugin's native code", () => {
	it("restores the Xcode project to what it was without the plugin", async () => {
		const projectName = "projectDirectory";
		const projectPath = realpathSync(
			mkdtempSync(path.join(tmpdir(), `${projectName}-`)),
		);
		const testInjector = createTestInjector(projectPath, projectName, xcode);
		const fs: IFileSystem = testInjector.resolve("fs");
		const pbxProjPath = join(
			projectPath,
			"platforms",
			"ios",
			`${projectName}.xcodeproj`,
			"project.pbxproj",
		);
		fs.createDirectory(dirname(pbxProjPath));
		fs.copyFile(join(__dirname, "files", "project.pbxproj"), pbxProjPath);

		const createPlugin = (name: string, prefix: string): IPluginData => {
			const pluginPath = join(projectPath, "node_modules", name);
			const platformPath = join(pluginPath, "platforms", "ios");
			for (const file of [
				`src/${prefix}Source.swift`,
				`src/nested/${prefix}Nested.m`,
				"src/Shared.swift",
				`Resources/${prefix}Image.png`,
				"Resources/PrivacyInfo.xcprivacy",
				"src/en.lproj/Localizable.strings",
				`${prefix}Dynamic.framework/Info.plist`,
				`lib${prefix}Static.a`,
				`include/lib${prefix}Static/${prefix}Static.h`,
			]) {
				fs.writeFile(join(platformPath, file), "");
			}
			return <any>{
				name,
				fullPath: pluginPath,
				pluginPlatformsFolderPath: () => platformPath,
			};
		};
		const dropped = createPlugin("dropped-plugin", "Dropped");
		const kept = createPlugin("kept-plugin", "Kept");

		const iOSProjectService = testInjector.resolve("iOSProjectService");
		iOSProjectService.validateFramework = () => {};
		iOSProjectService.isDynamicFramework = async () => true;
		const projectData: IProjectData = testInjector.resolve("projectData");

		await iOSProjectService.preparePluginNativeCode(kept, projectData);
		const keptOnly = fs.readText(pbxProjPath);
		await iOSProjectService.preparePluginNativeCode(dropped, projectData);
		assert.match(fs.readText(pbxProjPath), /DroppedSource/);

		await iOSProjectService.removePluginNativeCode(dropped, projectData);

		assert.strictEqual(fs.readText(pbxProjPath), keptOnly);
	});
});

describe("handleNativeDependenciesChange", () => {
	it("ensure the correct order of pod install and merging pod's xcconfig file", async () => {
		const executedCocoapodsMethods: string[] = [];
		const projectPodfilePath = "my/test/project/platforms/ios/Podfile";
		const dir = mkdtempSync(path.join(tmpdir(), "myTestProjectPath-"));

		const testInjector = createTestInjector(dir, "myTestProjectName");
		const iOSProjectService = testInjector.resolve("iOSProjectService");
		const projectData = testInjector.resolve("projectData");

		const cocoapodsService = testInjector.resolve("cocoapodsService");
		cocoapodsService.executePodInstall = async () =>
			executedCocoapodsMethods.push("podInstall");
		cocoapodsService.mergePodXcconfigFile = async () =>
			executedCocoapodsMethods.push("podMerge");
		cocoapodsService.applyPodfileFromAppResources = async () => ({});
		cocoapodsService.removeDuplicatedPlatfomsFromProjectPodFile =
			async () => ({});
		cocoapodsService.getProjectPodfilePath = () => projectPodfilePath;

		const fs = testInjector.resolve("fs");
		fs.readText = (filePath: string) => "";
		fs.exists = (filePath: string) => filePath === projectPodfilePath;

		await iOSProjectService.handleNativeDependenciesChange(projectData);

		assert.deepStrictEqual(executedCocoapodsMethods, [
			"podInstall",
			"podMerge",
		]);
	});
});

describe("tvOS App_Resources defaults", () => {
	function setup(platformOverride: string) {
		const testInjector = createTestInjector(
			mkdtempSync(path.join(tmpdir(), "tvosAppResources-")),
			"myTestProjectName",
		);
		(<any>testInjector.resolve("options")).platformOverride = platformOverride;
		const projectData: IProjectData = testInjector.resolve("projectData");
		const iOSProjectService: IOSProjectService =
			testInjector.resolve("iOSProjectService");
		const tvOSAppResources = join(
			projectData.appResourcesDirectoryPath,
			"tvOS",
		);
		return { testInjector, projectData, iOSProjectService, tvOSAppResources };
	}

	it("creates App_Resources/tvOS with an Info.plist and build.xcconfig when missing", () => {
		const { projectData, iOSProjectService, tvOSAppResources } = setup("tvos");

		iOSProjectService.ensureConfigurationFileInAppResources(projectData);

		const infoPlist = readFileSync(
			join(tvOSAppResources, "Info.plist"),
			"utf8",
		);
		assert.include(infoPlist, "<key>CFBundleExecutable</key>");
		assert.include(infoPlist, "<key>UIApplicationSceneManifest</key>");
		assert.include(
			readFileSync(join(tvOSAppResources, "build.xcconfig"), "utf8"),
			"TVOS_DEPLOYMENT_TARGET = 15.0",
		);
	});

	it("leaves an existing App_Resources/tvOS untouched", () => {
		const { projectData, iOSProjectService, tvOSAppResources } = setup("tvos");
		mkdirSync(tvOSAppResources, { recursive: true });

		iOSProjectService.ensureConfigurationFileInAppResources(projectData);

		assert.deepStrictEqual(readdirSync(tvOSAppResources), []);
	});

	it("does not create App_Resources/tvOS for iOS", () => {
		const { projectData, iOSProjectService, tvOSAppResources } =
			setup(undefined);

		iOSProjectService.ensureConfigurationFileInAppResources(projectData);

		assert.isFalse(existsSync(tvOSAppResources));
	});
});

describe("plugin xcframeworks without a tvOS library", () => {
	async function prepare(
		platformOverride: string,
		...copies: string[][]
	): Promise<{ added: string[]; warnings: string[] }> {
		const added: string[] = [];
		const warnings: string[] = [];
		const testInjector = createTestInjector(
			mkdtempSync(path.join(tmpdir(), "tvosXcframework-")),
			"myTestProjectName",
		);
		testInjector.register("hostInfo", { isWindows: false, isDarwin: true });
		testInjector.register("plistParser", {
			parseFileSync: (plistPath: string) => ({
				AvailableLibraries: copies[
					Number(plistPath.match(/copy-(\d+)/)[1])
				].map((SupportedPlatform) => ({
					SupportedPlatform,
					LibraryIdentifier: SupportedPlatform,
					LibraryPath: "Plugin.framework",
				})),
			}),
		});
		testInjector.resolve("options").platformOverride = platformOverride;
		testInjector.resolve("logger").warn = (message: string) =>
			warnings.push(message);

		const iOSProjectService = testInjector.resolve("iOSProjectService");
		iOSProjectService.validateFramework = (): void => undefined;
		iOSProjectService.savePbxProj = (): void => undefined;
		iOSProjectService.createPbxProj = () => ({
			addFramework: (frameworkPath: string) =>
				added.push(basename(frameworkPath)),
		});
		iOSProjectService.getAllLibsForPluginWithFileExtension = () => [
			"Plugin.xcframework",
		];

		for (const index of copies.keys()) {
			await iOSProjectService.prepareFrameworks(
				`/copy-${index}/platforms/ios`,
				{ name: "plugin" },
				testInjector.resolve("projectData"),
			);
		}
		return { added, warnings };
	}

	it("are skipped with a warning when preparing tvOS", async () => {
		const { added, warnings } = await prepare("tvos", ["ios", "xros"]);

		assert.deepStrictEqual(added, []);
		assert.lengthOf(warnings, 1);
		assert.include(warnings[0], "Plugin.xcframework");
	});

	it("are added when preparing iOS", async () => {
		const { added, warnings } = await prepare(undefined, ["ios", "xros"]);

		assert.deepStrictEqual(added, ["Plugin.xcframework"]);
		assert.deepStrictEqual(warnings, []);
	});

	it("do not block a same-named xcframework that has a tvOS library", async () => {
		const { added } = await prepare("tvos", ["ios"], ["ios", "tvos"]);

		assert.deepStrictEqual(added, ["Plugin.xcframework"]);
	});

	it("are added for tvOS when they do ship a tvOS library", async () => {
		const { added, warnings } = await prepare("tvos", ["ios", "tvos"]);

		assert.deepStrictEqual(added, ["Plugin.xcframework"]);
		assert.deepStrictEqual(warnings, []);
	});
});

describe("workspace DerivedData location", () => {
	const projectName = "myTestProjectName";
	const settingsFile = (workspacePath: string) =>
		path.join(
			workspacePath,
			"xcuserdata",
			`${userInfo().username}.xcuserdatad`,
			"WorkspaceSettings.xcsettings",
		);

	function setup() {
		const dir = mkdtempSync(path.join(tmpdir(), "derivedDataLocation-"));
		const testInjector = createTestInjector(dir, projectName);
		const iOSProjectService = testInjector.resolve("iOSProjectService");
		const projectData = testInjector.resolve("projectData");
		const platformData = iOSProjectService.getPlatformData(projectData);
		const fs: IFileSystem = testInjector.resolve("fs");
		const xcodeprojPath = path.join(
			platformData.projectRoot,
			`${projectName}.xcodeproj`,
		);
		fs.createDirectory(xcodeprojPath);
		const writeSettings = () =>
			iOSProjectService.ensureWorkspaceDerivedDataLocation(
				projectData,
				platformData,
			);
		return { fs, platformData, xcodeprojPath, writeSettings };
	}

	it("points the project and pods workspaces at the CLI's DerivedData folder", () => {
		const { fs, platformData, xcodeprojPath, writeSettings } = setup();
		const podsWorkspacePath = path.join(
			platformData.projectRoot,
			`${projectName}.xcworkspace`,
		);
		fs.createDirectory(podsWorkspacePath);

		writeSettings();

		const projectWorkspacePath = path.join(
			xcodeprojPath,
			"project.xcworkspace",
		);
		assert.isTrue(
			fs.exists(path.join(projectWorkspacePath, "contents.xcworkspacedata")),
		);
		for (const workspacePath of [projectWorkspacePath, podsWorkspacePath]) {
			assert.deepStrictEqual(
				plist.parse(fs.readText(settingsFile(workspacePath))),
				{
					DerivedDataLocationStyle: "WorkspaceRelativePath",
					DerivedDataCustomLocation: path.join("build", "DerivedData"),
				},
			);
		}
	});

	it("keeps other workspace settings", () => {
		const { fs, xcodeprojPath, writeSettings } = setup();
		const file = settingsFile(path.join(xcodeprojPath, "project.xcworkspace"));
		fs.writeFile(
			file,
			plist.build({
				DerivedDataLocationStyle: "Default",
				ShowSharedSchemesAutomaticallyEnabled: true,
			}),
		);

		writeSettings();

		assert.deepStrictEqual(plist.parse(fs.readText(file)), {
			DerivedDataLocationStyle: "WorkspaceRelativePath",
			DerivedDataCustomLocation: path.join("build", "DerivedData"),
			ShowSharedSchemesAutomaticallyEnabled: true,
		});
	});
});

describe("embed metadata linker flag", () => {
	const projectName = "embedHost";
	const targetName = "TNSBlank";

	/**
	 * A host project with a real pbxproj (test/files/project.pbxproj), wired so
	 * the service reads and writes that file instead of a mock.
	 */
	function setup() {
		const projectPath = mkdtempSync(
			path.join(tmpdir(), "embedMetadataProject-"),
		);
		const hostProjectPath = mkdtempSync(
			path.join(tmpdir(), "embedMetadataHost-"),
		);
		const pbxProjPath = path.join(
			hostProjectPath,
			`${targetName}.xcodeproj`,
			"project.pbxproj",
		);
		require("fs").mkdirSync(path.dirname(pbxProjPath), { recursive: true });
		require("fs").copyFileSync(
			path.join(__dirname, "files", "project.pbxproj"),
			pbxProjPath,
		);

		const testInjector = createTestInjector(projectPath, projectName, xcode);
		const iOSProjectService: IOSProjectService =
			testInjector.resolve("iOSProjectService");
		(<any>testInjector.resolve("options")).hostProjectPath = hostProjectPath;

		// `--hostProjectPath` moves the platform root into the host project.
		iOSProjectService.getPlatformData(testInjector.resolve("projectData"));
		testInjector.resolve("xcprojService").findXcodeProject = () =>
			path.dirname(pbxProjPath);

		const flagsOfTarget = (): any[] => {
			const project = new xcode.project(pbxProjPath);
			project.parseSync();
			const configurations = project.pbxXCBuildConfigurationSection();
			return Object.keys(configurations)
				.filter((key) => !/_comment$/.test(key))
				.map((key) => configurations[key].buildSettings)
				.filter(
					(buildSettings: any) =>
						buildSettings && buildSettings.PRODUCT_NAME === targetName,
				)
				.map((buildSettings: any) => buildSettings.OTHER_LDFLAGS);
		};

		const seedFlags = (entries: string[]) => {
			const project = new xcode.project(pbxProjPath);
			project.parseSync();
			const configurations = project.pbxXCBuildConfigurationSection();
			for (const key of Object.keys(configurations)) {
				if (/_comment$/.test(key)) {
					continue;
				}
				const buildSettings = configurations[key].buildSettings;
				if (buildSettings && buildSettings.PRODUCT_NAME === targetName) {
					buildSettings.OTHER_LDFLAGS = entries;
				}
			}
			require("fs").writeFileSync(pbxProjPath, project.writeSync({}));
		};

		const prepare = () =>
			iOSProjectService.prepareProject(
				testInjector.resolve("projectData"),
				<any>{},
			);

		return { prepare, flagsOfTarget, seedFlags, projectName };
	}

	const metadataDirectives = (flags: any): string[] =>
		(Array.isArray(flags) ? flags : [flags])
			.filter((entry: any) => typeof entry === "string")
			.filter((entry: string) => entry.includes("__TNSMetadata"));

	it("keeps a single metadata directive no matter how often embed runs", async () => {
		const { prepare, flagsOfTarget, projectName } = setup();

		await prepare();
		await prepare();
		await prepare();

		const configurations = flagsOfTarget();
		assert.isNotEmpty(configurations);
		for (const flags of configurations) {
			const directives = metadataDirectives(flags);
			assert.lengthOf(
				directives,
				1,
				`expected one metadata directive, got ${JSON.stringify(flags)}`,
			);
			assert.include(directives[0], `${projectName}/metadata-arm64.bin`);
		}
	});

	it("replaces duplicates left by earlier versions and keeps unrelated flags", async () => {
		const stale = JSON.stringify(
			'-sectcreate __DATA __TNSMetadata "../embedHost/metadata-arm64.bin"',
		);
		const unrelated = JSON.stringify("-ObjC");
		const { prepare, flagsOfTarget, seedFlags, projectName } = setup();
		seedFlags(['"$(inherited)"', unrelated, stale, stale]);

		await prepare();

		for (const flags of flagsOfTarget()) {
			assert.lengthOf(metadataDirectives(flags), 1);
			assert.include(flags, unrelated);
			assert.include(flags, '"$(inherited)"');
			assert.include(
				JSON.stringify(flags),
				`${projectName}/metadata-arm64.bin`,
			);
		}
	});

	it("does not add $(inherited) to a host that left it out", async () => {
		const unrelated = JSON.stringify("-ObjC");
		const { prepare, flagsOfTarget, seedFlags } = setup();
		seedFlags([unrelated]);

		await prepare();

		for (const flags of flagsOfTarget()) {
			assert.lengthOf(metadataDirectives(flags), 1);
			assert.include(flags, unrelated);
			assert.notInclude(flags, '"$(inherited)"');
		}
	});

	it("preserves repeated whitespace in unrelated flag arguments when stripping a directive", async () => {
		const combined = JSON.stringify(
			'-force_load "libs/My  Library.a" -sectcreate __DATA __TNSMetadata "../embedHost/metadata-arm64.bin"',
		);
		const { prepare, flagsOfTarget, seedFlags } = setup();
		seedFlags(['"$(inherited)"', combined]);

		await prepare();

		for (const flags of flagsOfTarget()) {
			assert.lengthOf(metadataDirectives(flags), 1);
			assert.include(flags, JSON.stringify('-force_load "libs/My  Library.a"'));
		}
	});

	it("reports a broken host project instead of hiding it at trace level", async () => {
		const logged: any[] = [];
		const testInjector = createTestInjector(
			mkdtempSync(path.join(tmpdir(), "embedMetadataBroken-")),
			projectName,
			xcode,
		);
		// Registered before the service resolves its logger.
		testInjector.register("logger", {
			error: (...args: any[]) => logged.push(args),
			warn: (): void => undefined,
			info: (): void => undefined,
			debug: (): void => undefined,
			trace: (...args: any[]) => logged.push(["trace", ...args]),
		});
		const iOSProjectService: IOSProjectService =
			testInjector.resolve("iOSProjectService");
		(<any>testInjector.resolve("options")).hostProjectPath = mkdtempSync(
			path.join(tmpdir(), "embedMetadataBrokenHost-"),
		);
		// The host project's pbxproj exists but the group cannot be added to it.
		testInjector.resolve("xcprojService").findXcodeProject = () =>
			(<any>testInjector.resolve("options")).hostProjectPath;
		(<any>iOSProjectService).createPbxProj = (): any => ({
			addPbxGroup: () => {
				throw new Error("host project is read-only");
			},
			pbxGroupByName: (): any => null,
		});

		await iOSProjectService.prepareProject(
			testInjector.resolve("projectData"),
			<any>{},
		);

		const reported = logged.filter((entry) => entry[0] !== "trace");
		assert.isNotEmpty(
			reported,
			`host-project setup failures must not stay at trace level, got ${JSON.stringify(logged)}`,
		);
		assert.include(String(reported[0][0]), "host project");
	});
});

describe("SPM Packages", () => {
	it("should add SPM packages to the project", async () => {
		// todo: add tests for SPM packages
	});
});
