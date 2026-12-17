import * as yok from "../lib/common/yok";
import { assert } from "chai";
import { CocoaPodsServiceImpl } from "../lib/services/cocoapods-service";
import { EOL } from "os";
import * as _ from "lodash";
import { LoggerStub, ErrorsStub } from "./stubs";
import { XcconfigService } from "../lib/services/xcconfig-service";
import * as path from "path";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { FileSystem } from "../lib/common/file-system";
import { CocoaPodsPlatformManager } from "../lib/services/cocoapods-platform-manager";
import { IPluginData } from "../lib/definitions/plugins";
import { ICocoaPodsService, IProjectData } from "../lib/definitions/project";
import { IConfiguration } from "../lib/declarations";
import { IInjector } from "../lib/common/definitions/yok";
import {
	IFileSystem,
	IChildProcess,
	ISpawnFromEventOptions,
	ISpawnResult,
	IExecOptions,
} from "../lib/common/declarations";

interface IMergePodfileHooksTestCase {
	input: string;
	output: string;
	testCaseDescription: string;
	projectPodfileContent?: string;
	pluginData?: IPluginData;
}

function createTestInjector(fs: any = {}): IInjector {
	const testInjector: IInjector = new yok.Yok();

	testInjector.register("fs", fs);
	testInjector.register("cocoapodsService", CocoaPodsServiceImpl);
	testInjector.register("childProcess", {});
	testInjector.register("errors", ErrorsStub);
	testInjector.register("xcprojService", {});
	testInjector.register("logger", LoggerStub);
	testInjector.register("config", {});
	testInjector.register("xcconfigService", XcconfigService);
	testInjector.register("xcodeSelectService", {
		getXcodeVersion() {
			return {
				major: 14,
			};
		},
	});
	testInjector.register("projectData", {});
	testInjector.register("cocoaPodsPlatformManager", CocoaPodsPlatformManager);

	return testInjector;
}

// The newline characters should be replaced with EOL because on Windows the EOL is \r\n
// but the character which is placed in `` for newline is only \n
// if we do not replace the newline characters the tests will pass only on linux and mac.
function changeNewLineCharacter(input: string): string {
	return input ? input.replace(/\r?\n/g, EOL) : input;
}

describe("Cocoapods service", () => {
	if (require("os").platform() === "win32") {
		console.log(
			"Skipping 'Cocoapods service' tests. They can work only on macOS and Linux",
		);
		return;
	}
	const nativeProjectPath = "nativeProjectPath";
	const mockPluginData: any = {
		name: "plugin1",
		pluginPlatformsFolderPath: () => "pluginPlatformsFolderPath",
	};
	const mockProjectData: any = {
		projectDir: "projectDir",
		projectName: "projectName",
		appResourcesDirectoryPath: "my/full/path/to/app/App_Resources",
		nsConfig: {
			overridePods: false,
		},
	};

	const mockPlatformData: any = {
		projectRoot: "nativeProjectRoot",
		normalizedPlatformName: "iOS",
	};

	let testInjector: IInjector;
	let cocoapodsService: ICocoaPodsService;
	let newPodfileContent = "";

	const mockFileSystem = (
		injector: IInjector,
		podfileContent: string,
		projectPodfileContent?: string,
		appResourcesPodfileContent?: string,
	): void => {
		const fs: IFileSystem = injector.resolve("fs");

		fs.exists = () => true;
		fs.readText = (file: string) => {
			if (file.indexOf("pluginPlatformsFolderPath") !== -1) {
				return podfileContent;
			}

			if (file.indexOf("App_Resources") !== -1) {
				return appResourcesPodfileContent;
			}

			return newPodfileContent || projectPodfileContent || "";
		};

		fs.writeFile = (pathToFile: string, content: any) => {
			newPodfileContent = content;
		};

		fs.deleteFile = (pathToFile: string): void => {
			newPodfileContent = null;
			projectPodfileContent = null;
		};
	};

	beforeEach(() => {
		testInjector = createTestInjector();
		cocoapodsService = testInjector.resolve("cocoapodsService");
		newPodfileContent = "";
	});

	describe("merges Podfile files correctly", () => {
		const testCases: IMergePodfileHooksTestCase[] = [
			{
				testCaseDescription: "adds plugin's Podfile to project's one",
				input: `
pod 'GoogleAnalytics', '~> 3.1'
`,
				output: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile

pod 'GoogleAnalytics', '~> 3.1'

# End Podfile
end`,
				projectPodfileContent: "",
			},
			{
				testCaseDescription:
					"replaces correctly special chars from plugin's name",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: `use_frameworks!

target "projectName" do
post_install do |installer|
  post_installplugin1_with_special_symbols_0 installer
end

# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

def post_installplugin1_with_special_symbols_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
				projectPodfileContent: "",
				pluginData: <any>{
					name: "plugin1-with-special-symbols",
					pluginPlatformsFolderPath: () => "pluginPlatformsFolderPath",
				},
			},
			{
				testCaseDescription:
					"replaces correctly special chars from plugin's name when plugin has _",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: `use_frameworks!

target "projectName" do
post_install do |installer|
  post_installplugin1_with_special_symbols___and___underscore_0 installer
end

# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

def post_installplugin1_with_special_symbols___and___underscore_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
				projectPodfileContent: "",
				pluginData: <any>{
					name: "plugin1-with-special-symbols_and_underscore",
					pluginPlatformsFolderPath: () => "pluginPlatformsFolderPath",
				},
			},
			{
				testCaseDescription:
					"treats plugin1_plugin and plugin1___plugin as the same plugin (by design as we do not expect plugins to have names with three underscores)",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: `use_frameworks!

target "projectName" do
post_install do |installer|
  post_installplugin1___plugin_0 installer
end

# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
end

def post_installplugin1___plugin_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
				projectPodfileContent: `use_frameworks!

target "projectName" do
post_install do |installer|
  post_installplugin1___plugin_0 installer
end
# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'OCMock', '~> 2.0.1'
end

def post_installplugin1___plugin_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
				pluginData: <any>{
					name: "plugin1_plugin",
					pluginPlatformsFolderPath: () => "pluginPlatformsFolderPath",
				},
			},
			{
				testCaseDescription:
					"replaces the plugin's old Podfile with the new one inside project's Podfile",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: `use_frameworks!

target "projectName" do
post_install do |installer|
  post_installplugin1_0 installer
end

# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

def post_installplugin1_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
				projectPodfileContent: `use_frameworks!

target "projectName" do
post_install do |installer|
	post_installplugin1_0 installer
end
# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 2.1' # version changed here
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

def post_installplugin1_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
			},
			{
				testCaseDescription:
					"adds plugin with postinstall when project's Podfile has content, but does not have postinstall",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: `use_frameworks!

target "projectName" do
# Begin Podfile - secondPluginPlatformsFolderPath/Podfile
pod 'OCMock', '~> 2.0.1'
# End Podfile

post_install do |installer|
  post_installplugin1_0 installer
end

# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
end

def post_installplugin1_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
				projectPodfileContent: `use_frameworks!

target "projectName" do
# Begin Podfile - secondPluginPlatformsFolderPath/Podfile
pod 'OCMock', '~> 2.0.1'
# End Podfile
end`,
			},
			{
				testCaseDescription:
					"merges more than one hooks with block parameter correctly.",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: `use_frameworks!

target "projectName" do
post_install do |installer|
  post_installplugin1_0 installer
  post_installplugin1_1 installer
  post_installplugin1_2 installer
end

# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

def post_installplugin1_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
def post_installplugin1_1 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
def post_installplugin1_2 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
			},
			{
				testCaseDescription:
					"merges more than one hooks with and without block parameter correctly",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end

	post_install do |installer_representation|
		installer_representation.pods_project.targets.each do |target|
			puts target.name
		end
	end
	post_install do
		puts "Hello World!"
	end
end`,
				output: `use_frameworks!

target "projectName" do
post_install do |installer|
  post_installplugin1_0 installer
  post_installplugin1_1
end

# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end

	def post_installplugin1_0 (installer_representation)
		installer_representation.pods_project.targets.each do |target|
			puts target.name
		end
	end
	def post_installplugin1_1
		puts "Hello World!"
	end
end
# End Podfile
end`,
			},
			{
				testCaseDescription:
					"should not change the Podfile when the plugin content is already part of the project",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: "",
				projectPodfileContent: `use_frameworks!

target "projectName" do
post_install do |installer|
  post_installplugin1_0 installer
end

# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

def post_installplugin1_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
			},
		];

		_.each(testCases, (testCase: IMergePodfileHooksTestCase) => {
			it(testCase.testCaseDescription, async () => {
				mockFileSystem(
					testInjector,
					testCase.input,
					testCase.projectPodfileContent,
				);

				await cocoapodsService.applyPodfileToProject(
					testCase.pluginData ? testCase.pluginData.name : mockPluginData.name,
					cocoapodsService.getPluginPodfilePath(
						testCase.pluginData || mockPluginData,
					),
					mockProjectData,
					mockPlatformData,
				);

				assert.deepStrictEqual(
					changeNewLineCharacter(newPodfileContent),
					changeNewLineCharacter(testCase.output),
				);
			});
		});
	});

	describe("removes plugin's Podfile correctly", () => {
		const testCases: IMergePodfileHooksTestCase[] = [
			{
				testCaseDescription:
					"removes plugin's Podfile from project's one and deletes project's Podfile as nothing is left there",
				input: `
pod 'GoogleAnalytics', '~> 3.1'
`,
				output: null,
				projectPodfileContent: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile

pod 'GoogleAnalytics', '~> 3.1'

# End Podfile

end`,
			},
			{
				testCaseDescription:
					"removes plugin's Podfile (with hook) from project's one and deletes project's Podfile as nothing is left there",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: null,
				projectPodfileContent: `use_frameworks!

target "projectName" do
post_install do |installer|
post_installplugin1_0 installer
end
# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

def post_installplugin1_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
			},
			{
				testCaseDescription:
					"removes Podfile which has several postinstall hooks and deletes project's Podfile as nothing is left there",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: null,
				projectPodfileContent: `use_frameworks!

target "projectName" do
post_install do |installer|
	post_installplugin1_0 installer
	post_installplugin1_1 installer
	post_installplugin1_2 installer
end
# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

def post_installplugin1_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
def post_installplugin1_1 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
def post_installplugin1_2 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
			},
			{
				testCaseDescription:
					"removes plugin's Podfile (with hook) from project's one when there are other plugins with hooks in the project Podfile",
				input: `
target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

post_install do |installer|
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end`,
				output: `use_frameworks!

target "projectName" do
post_install do |installer|
	post_installplugin2_0 installer
end

# Begin Podfile - pluginPlatformsFolderPath1/Podfile

pod 'Firebase', '~> 3.1'

def post_installplugin2_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
				projectPodfileContent: `use_frameworks!

target "projectName" do
post_install do |installer|
	post_installplugin1_0 installer
	post_installplugin2_0 installer
end
# Begin Podfile - pluginPlatformsFolderPath/Podfile

target 'MyApp' do
	pod 'GoogleAnalytics', '~> 3.1'
	target 'MyAppTests' do
		inherit! :search_paths
			pod 'OCMock', '~> 2.0.1'
		end
end

def post_installplugin1_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile

# Begin Podfile - pluginPlatformsFolderPath1/Podfile

pod 'Firebase', '~> 3.1'

def post_installplugin2_0 (installer)
	installer.pods_project.targets.each do |target|
		puts target.name
	end
end
# End Podfile
end`,
			},
		];

		_.each(testCases, (testCase: IMergePodfileHooksTestCase) => {
			it(testCase.testCaseDescription, async () => {
				mockFileSystem(
					testInjector,
					testCase.input,
					testCase.projectPodfileContent,
				);

				cocoapodsService.removePodfileFromProject(
					mockPluginData.name,
					cocoapodsService.getPluginPodfilePath(mockPluginData),
					mockProjectData,
					nativeProjectPath,
				);

				assert.deepStrictEqual(
					changeNewLineCharacter(newPodfileContent),
					changeNewLineCharacter(testCase.output),
				);
			});
		});

		describe("when the plugin path contains regular expression characters", () => {
			const pnpmPluginData: any = {
				name: "plugin1",
				pluginPlatformsFolderPath: () =>
					"node_modules/.pnpm/plugin1@1.0.0_a+b(peer@2.0.0)/pluginPlatformsFolderPath",
			};

			const projectPodfileWithHeader = (headerPath: string) => `use_frameworks!

target "projectName" do
# Begin Podfile - ${headerPath}

pod 'GoogleAnalytics', '~> 3.1'

# End Podfile

end`;

			it("removes the Podfile section added for the plugin", async () => {
				const pluginPodfilePath =
					cocoapodsService.getPluginPodfilePath(pnpmPluginData);
				mockFileSystem(testInjector, "pod 'GoogleAnalytics', '~> 3.1'");
				await cocoapodsService.applyPodfileToProject(
					pnpmPluginData.name,
					pluginPodfilePath,
					mockProjectData,
					mockPlatformData,
				);
				assert.include(newPodfileContent, pluginPodfilePath);

				cocoapodsService.removePodfileFromProject(
					pnpmPluginData.name,
					pluginPodfilePath,
					mockProjectData,
					nativeProjectPath,
				);

				assert.isNull(newPodfileContent);
			});

			it("removes a Podfile section whose header has + escaped", async () => {
				const pluginPodfilePath =
					cocoapodsService.getPluginPodfilePath(pnpmPluginData);
				mockFileSystem(
					testInjector,
					"",
					projectPodfileWithHeader(pluginPodfilePath.split("+").join("\\+")),
				);

				cocoapodsService.removePodfileFromProject(
					pnpmPluginData.name,
					pluginPodfilePath,
					mockProjectData,
					nativeProjectPath,
				);

				assert.isNull(newPodfileContent);
			});
		});
	});

	describe("executePodInstall", () => {
		const projectRoot = "nativeProjectRoot";
		const xcodeProjPath = "xcodeProjectPath";

		beforeEach(() => {
			const childProcess = testInjector.resolve<IChildProcess>("childProcess");
			childProcess.exec = async (
				command: string,
				options?: any,
				execOptions?: IExecOptions,
			): Promise<any> => {
				if (command.endsWith("pod --version")) {
					// Native CocoaPods is available.
					return {
						stdout: "1.17.0",
						stderr: "",
						exitCode: 0,
					};
				}
				return null;
			};
			childProcess.spawnFromEvent = async (
				command: string,
				args: string[],
				event: string,
				options?: any,
				spawnFromEventOptions?: ISpawnFromEventOptions,
			): Promise<ISpawnResult> => ({
				stdout: "",
				stderr: "",
				exitCode: 0,
			});
		});

		["pod", "sandbox-pod"].forEach((podExecutable) => {
			it(`uses ${podExecutable} executable when USE_POD_SANDBOX is ${
				podExecutable === "sandbox-pod"
			}`, async () => {
				const config = testInjector.resolve<IConfiguration>("config");
				config.USE_POD_SANDBOX = podExecutable === "sandbox-pod";
				const childProcess =
					testInjector.resolve<IChildProcess>("childProcess");
				let commandCalled = "";
				childProcess.spawnFromEvent = async (
					command: string,
					args: string[],
					event: string,
					options?: any,
					spawnFromEventOptions?: ISpawnFromEventOptions,
				): Promise<ISpawnResult> => {
					commandCalled = command;
					return {
						stdout: "",
						stderr: "",
						exitCode: 0,
					};
				};

				await cocoapodsService.executePodInstall(projectRoot, xcodeProjPath);
				assert.equal(commandCalled, podExecutable);
			});
		});

		describe("on Apple Silicon", () => {
			let platform: PropertyDescriptor;
			let arch: PropertyDescriptor;
			beforeEach(() => {
				platform = Object.getOwnPropertyDescriptor(process, "platform");
				arch = Object.getOwnPropertyDescriptor(process, "arch");
				Object.defineProperty(process, "platform", { value: "darwin" });
				Object.defineProperty(process, "arch", { value: "arm64" });
			});
			afterEach(() => {
				Object.defineProperty(process, "platform", platform);
				Object.defineProperty(process, "arch", arch);
			});
			["pod", "sandbox-pod"].forEach((podTool) => {
				[false, true].forEach((needsRosetta) => {
					it(`uses ${podTool} ${needsRosetta ? "through Rosetta after a native CPU failure" : "natively even when Rosetta is installed"}`, async () => {
						testInjector.resolve<IConfiguration>("config").USE_POD_SANDBOX =
							podTool === "sandbox-pod";
						const childProcess =
							testInjector.resolve<IChildProcess>("childProcess");
						const probes: string[] = [];
						childProcess.exec = async (command: string): Promise<any> => {
							probes.push(command);
							if (needsRosetta) {
								throw new Error("Bad CPU type in executable");
							}
							return { stdout: "1.17.0", stderr: "", exitCode: 0 };
						};
						childProcess.spawnFromEvent = async (
							command: string,
							args: string[],
						): Promise<ISpawnResult> => {
							assert.equal(command, needsRosetta ? "arch" : podTool);
							assert.deepStrictEqual(
								args,
								needsRosetta ? ["-x86_64", podTool, "install"] : ["install"],
							);
							return { stdout: "", stderr: "", exitCode: 0 };
						};
						await cocoapodsService.executePodInstall(
							projectRoot,
							xcodeProjPath,
						);
						assert.deepStrictEqual(probes, [`${podTool} --version`]);
					});
				});
			});
			it("preserves unrelated native probe failures", async () => {
				const childProcess =
					testInjector.resolve<IChildProcess>("childProcess");
				childProcess.exec = async (): Promise<any> => {
					throw new Error("pod: command not found");
				};
				childProcess.spawnFromEvent = async (): Promise<ISpawnResult> => {
					throw new Error("unexpected Rosetta fallback");
				};
				await assert.isRejected(
					cocoapodsService.executePodInstall(projectRoot, xcodeProjPath),
					"pod: command not found",
				);
			});
		});

		it("calls pod install spawnFromEvent with correct arguments", async () => {
			const childProcess = testInjector.resolve<IChildProcess>("childProcess");
			let commandCalled = "";
			childProcess.spawnFromEvent = async (
				command: string,
				args: string[],
				event: string,
				options?: any,
				spawnFromEventOptions?: ISpawnFromEventOptions,
			): Promise<ISpawnResult> => {
				commandCalled = command;
				assert.deepStrictEqual(args, ["install"]);
				assert.equal(event, "close");
				assert.deepStrictEqual(options, {
					cwd: projectRoot,
					stdio: ["pipe", process.stdout, process.stdout],
				});
				assert.deepStrictEqual(spawnFromEventOptions, { throwError: false });
				return {
					stdout: "",
					stderr: "",
					exitCode: 0,
				};
			};

			await cocoapodsService.executePodInstall(projectRoot, xcodeProjPath);
			assert.equal(commandCalled, "pod");
		});

		it("fails when pod install exits with code that is not 0", async () => {
			const childProcess = testInjector.resolve<IChildProcess>("childProcess");
			childProcess.spawnFromEvent = async (
				command: string,
				args: string[],
				event: string,
				options?: any,
				spawnFromEventOptions?: ISpawnFromEventOptions,
			): Promise<ISpawnResult> => {
				return {
					stdout: "",
					stderr: "",
					exitCode: 1,
				};
			};

			await assert.isRejected(
				cocoapodsService.executePodInstall(projectRoot, xcodeProjPath),
				"'pod install' command failed.",
			);
		});

		it("returns the result of the pod install spawnFromEvent method", async () => {
			const childProcess = testInjector.resolve<IChildProcess>("childProcess");
			const expectedResult = {
				stdout: "pod install finished",
				stderr: "",
				exitCode: 0,
			};
			childProcess.spawnFromEvent = async (
				command: string,
				args: string[],
				event: string,
				options?: any,
				spawnFromEventOptions?: ISpawnFromEventOptions,
			): Promise<ISpawnResult> => {
				return expectedResult;
			};

			const result = await cocoapodsService.executePodInstall(
				projectRoot,
				xcodeProjPath,
			);
			assert.deepStrictEqual(result, expectedResult);
		});
	});

	describe("removeUnusedPods", () => {
		let projectRoot: string;
		let xcodeProjPath: string;
		let podCalls: string[][];
		let exitCode: number;

		const pathInProject = (...names: string[]) =>
			path.join(projectRoot, ...names);

		beforeEach(() => {
			const fs = new FileSystem(testInjector);
			testInjector = createTestInjector(fs);
			cocoapodsService = testInjector.resolve("cocoapodsService");
			projectRoot = mkdtempSync(path.join(tmpdir(), "ns-unused-pods-"));
			xcodeProjPath = pathInProject("app.xcodeproj");
			fs.writeFile(pathInProject("Podfile.lock"), "");
			fs.createDirectory(pathInProject("app.xcworkspace"));

			podCalls = [];
			exitCode = 0;
			const childProcess = testInjector.resolve<IChildProcess>("childProcess");
			childProcess.exec = async () => null;
			childProcess.spawnFromEvent = async (command, args) => {
				podCalls.push([command, ...args]);
				return { stdout: "", stderr: "", exitCode };
			};
		});

		it("deintegrates the project once its Podfile is gone", async () => {
			await cocoapodsService.removeUnusedPods(projectRoot, xcodeProjPath);

			assert.deepStrictEqual(podCalls, [["pod", "deintegrate", xcodeProjPath]]);
			assert.isFalse(existsSync(pathInProject("app.xcworkspace")));
			assert.isFalse(existsSync(pathInProject("Podfile.lock")));
		});

		it("does nothing while the project has a Podfile", async () => {
			writeFileSync(pathInProject("Podfile"), "");

			await cocoapodsService.removeUnusedPods(projectRoot, xcodeProjPath);

			assert.deepStrictEqual(podCalls, []);
			assert.isTrue(existsSync(pathInProject("app.xcworkspace")));
		});

		it("does nothing when pods were never installed", async () => {
			rmSync(pathInProject("Podfile.lock"));

			await cocoapodsService.removeUnusedPods(projectRoot, xcodeProjPath);

			assert.deepStrictEqual(podCalls, []);
		});

		it("tries again on the next prepare after a failure", async () => {
			exitCode = 1;

			await assert.isRejected(
				cocoapodsService.removeUnusedPods(projectRoot, xcodeProjPath),
				"deintegrate",
			);

			assert.isTrue(existsSync(pathInProject("Podfile.lock")));
		});
	});

	describe("remove duplicated platfoms from project podfile", () => {
		const projectRoot = "my/project/platforms/ios";
		const projectPodfilePath = path.join(projectRoot, "testProjectPodfilePath");
		let projectPodfileContent = "";

		beforeEach(() => {
			cocoapodsService.getProjectPodfilePath = () => projectPodfilePath;
			projectPodfileContent = "";
		});

		function setupMocks(pods: any[]): {
			projectData: IProjectData;
			platformData: any;
		} {
			const podsPaths = pods.map((p) => p.path);
			const projectData = testInjector.resolve("projectData");
			projectData.getAppResourcesDirectoryPath = () =>
				"my/full/path/to/app/App_Resources";
			projectData.appResourcesDirectoryPath =
				"my/full/path/to/app/App_Resources";
			projectData.projectName = "projectName";
			projectData.nsConfig = {
				overridePods: false,
			};

			const fs = testInjector.resolve("fs");
			fs.exists = (filePath: string) =>
				projectPodfilePath === filePath || _.includes(podsPaths, filePath);
			fs.readText = (filePath: string) => {
				if (filePath === projectPodfilePath) {
					return projectPodfileContent;
				}

				const pod = _.find(pods, (p) => p.path === filePath);
				if (pod) {
					return pod.content;
				}
			};
			fs.writeFile = (filePath: string, fileContent: string) => {
				if (filePath === projectPodfilePath) {
					projectPodfileContent = fileContent;
				}
			};
			fs.deleteFile = () => ({});

			const platformData = { normalizedPlatformName: "iOS", projectRoot };

			return { projectData, platformData };
		}

		const testCasesWithApplyAndRemove = [
			{
				name: "should select the podfile with highest platform after Podfile from App_Resources has been deleted",
				pods: [
					{
						name: "mySecondPluginWithPlatform",
						path: "node_modules/  mypath  with spaces/mySecondPluginWithPlatform/Podfile",
						content: `platform :ios, '10.0'`,
					},
					{
						name: "myPluginWithoutPlatform",
						path: "node_modules/myPluginWithoutPlatform/Podfile",
						content: `pod 'myPod' ~> 0.3.4`,
					},
					{
						name: "myFirstPluginWithPlatform",
						path: "node_modules/myFirstPluginWithPlatform/Podfile",
						content: `platform :ios, '11.0'`,
					},
					{
						name: "App_Resources",
						path: "my/full/path/to/app/App_Resources/iOS/Podfile",
						content: `platform :ios, '8.0'`,
					},
				],
				podsToRemove: [
					{
						name: "NSPodfileBase",
						path: "my/full/path/to/app/App_Resources/iOS/Podfile",
					},
				],
				expectedProjectPodfileContentAfterApply: `use_frameworks!

target "projectName" do
# NativeScriptPlatformSection my/full/path/to/app/App_Resources/iOS/Podfile with 8.0
platform :ios, '8.0'
# End NativeScriptPlatformSection

# Begin Podfile - node_modules/  mypath  with spaces/mySecondPluginWithPlatform/Podfile
# platform :ios, '10.0'
# End Podfile

# Begin Podfile - node_modules/myPluginWithoutPlatform/Podfile
pod 'myPod' ~> 0.3.4
# End Podfile

# Begin Podfile - node_modules/myFirstPluginWithPlatform/Podfile
# platform :ios, '11.0'
# End Podfile

# Begin Podfile - my/full/path/to/app/App_Resources/iOS/Podfile
# platform :ios, '8.0'
# End Podfile
end`,
				expectedProjectPodfileContentAfterRemove: `use_frameworks!

target "projectName" do
# NativeScriptPlatformSection node_modules/myFirstPluginWithPlatform/Podfile with 11.0
platform :ios, '11.0'
# End NativeScriptPlatformSection

# Begin Podfile - node_modules/  mypath  with spaces/mySecondPluginWithPlatform/Podfile
# platform :ios, '10.0'
# End Podfile

# Begin Podfile - node_modules/myPluginWithoutPlatform/Podfile
pod 'myPod' ~> 0.3.4
# End Podfile

# Begin Podfile - node_modules/myFirstPluginWithPlatform/Podfile
# platform :ios, '11.0'
# End Podfile

end`,
			},
		];

		_.each(testCasesWithApplyAndRemove, (testCase) => {
			it(testCase.name, async () => {
				const { projectData, platformData } = setupMocks(testCase.pods);

				for (const pod of testCase.pods) {
					await cocoapodsService.applyPodfileToProject(
						pod.name,
						pod.path,
						projectData,
						platformData,
					);
				}

				assert.deepStrictEqual(
					projectPodfileContent,
					testCase.expectedProjectPodfileContentAfterApply,
				);

				for (const pod of testCase.podsToRemove) {
					await cocoapodsService.removePodfileFromProject(
						pod.name,
						pod.path,
						projectData,
						projectPodfilePath,
					);
				}

				assert.deepStrictEqual(
					projectPodfileContent,
					testCase.expectedProjectPodfileContentAfterRemove,
				);
			});
		});

		it("keeps the tvOS platform after removing the plugin that selected it", async () => {
			const pods = [
				{
					name: "pluginA",
					path: "node_modules/pluginA/Podfile",
					content: `platform :ios, '13.0'`,
				},
				{
					name: "pluginB",
					path: "node_modules/pluginB/Podfile",
					content: `platform :ios, '14.0'`,
				},
			];
			const { projectData, platformData } = setupMocks(pods);
			platformData.normalizedPlatformName = "tvOS";
			platformData.platformNameLowerCase = "tvos";

			for (const pod of pods) {
				await cocoapodsService.applyPodfileToProject(
					pod.name,
					pod.path,
					projectData,
					platformData,
				);
			}
			assert.include(projectPodfileContent, `\nplatform :tvos, '14.0'\n`);

			await cocoapodsService.removePodfileFromProject(
				pods[1].name,
				pods[1].path,
				projectData,
				projectPodfilePath,
			);

			assert.include(projectPodfileContent, `\nplatform :tvos, '13.0'\n`);
			assert.notMatch(projectPodfileContent, /^platform :ios/m);
		});

		const testCases = [
			{
				name: "should not change the Podfile when no platform",
				pods: [
					{
						name: "plugin1",
						path: "path/to/my/plugin1/platforms/ios/Podfile",
						content: `pod 'Firebase', '~> 3.1'`,
					},
				],
				expectedProjectPodfileContent: `use_frameworks!

target "projectName" do
# Begin Podfile - path/to/my/plugin1/platforms/ios/Podfile
pod 'Firebase', '~> 3.1'
# End Podfile
end`,
			},
			{
				name: "should not change the Podfile when there is only one platform",
				pods: [
					{
						name: "plugin2",
						path: "path/to/my/plugin2/platforms/ios/Podfile",
						content: `platform :ios, '9.0'`,
					},
				],
				expectedProjectPodfileContent: `use_frameworks!

target "projectName" do
# NativeScriptPlatformSection path/to/my/plugin2/platforms/ios/Podfile with 9.0
platform :ios, '9.0'
# End NativeScriptPlatformSection

# Begin Podfile - path/to/my/plugin2/platforms/ios/Podfile
# platform :ios, '9.0'
# End Podfile
end`,
			},
			{
				name: "should select the platform from Podfile in App_Resources",
				pods: [
					{
						name: "plugin1",
						path: "my/full/path/to/plugin1/platforms/ios/Podfile",
						content: `platform :ios, '10.0'`,
					},
					{
						name: "plugin2",
						path: "my/full/path/to/plugin2/platforms/ios/Podfile",
						content: `pod 'myPod' ~> 0.3.4`,
					},
					{
						name: "App_Resources",
						path: "my/full/path/to/app/App_Resources/iOS/Podfile",
						content: `platform :ios, '9.0'`,
					},
				],
				expectedProjectPodfileContent: `use_frameworks!

target "projectName" do
# NativeScriptPlatformSection my/full/path/to/app/App_Resources/iOS/Podfile with 9.0
platform :ios, '9.0'
# End NativeScriptPlatformSection

# Begin Podfile - my/full/path/to/plugin1/platforms/ios/Podfile
# platform :ios, '10.0'
# End Podfile

# Begin Podfile - my/full/path/to/plugin2/platforms/ios/Podfile
pod 'myPod' ~> 0.3.4
# End Podfile

# Begin Podfile - my/full/path/to/app/App_Resources/iOS/Podfile
# platform :ios, '9.0'
# End Podfile
end`,
			},
			{
				name: "should select the platform with highest version from plugins when no Podfile in App_Resources",
				pods: [
					{
						name: "pluginWithPlatform",
						path: "node_modules/myFirstPluginWithPlatform/Podfile",
						content: `platform :ios, '9.0'`,
					},
					{
						name: "mySecondPluginWithPlatform",
						path: "node_modules/mySecondPluginWithPlatform/Podfile",
						content: `platform :ios, '10.0'`,
					},
					{
						name: "myPluginWithoutPlatform",
						path: "node_modules/myPluginWithoutPlatform/Podfile",
						content: `pod 'myPod' ~> 0.3.4`,
					},
				],
				expectedProjectPodfileContent: `use_frameworks!

target "projectName" do
# NativeScriptPlatformSection node_modules/mySecondPluginWithPlatform/Podfile with 10.0
platform :ios, '10.0'
# End NativeScriptPlatformSection

# Begin Podfile - node_modules/myFirstPluginWithPlatform/Podfile
# platform :ios, '9.0'
# End Podfile

# Begin Podfile - node_modules/mySecondPluginWithPlatform/Podfile
# platform :ios, '10.0'
# End Podfile

# Begin Podfile - node_modules/myPluginWithoutPlatform/Podfile
pod 'myPod' ~> 0.3.4
# End Podfile
end`,
			},
			{
				name: "should select the platform without version when no Podfile in App_Resources",
				pods: [
					{
						name: "myPluginWithoutPlatform",
						path: "node_modules/myPluginWithoutPlatform/Podfile",
						content: `pod 'myPod' ~> 0.3.4`,
					},
					{
						name: "mySecondPluginWithPlatform",
						path: "node_modules/mySecondPluginWithPlatform/Podfile",
						content: `platform :ios, '10.0'`,
					},
					{
						name: "myFirstPluginWithPlatform",
						path: "node_modules/myFirstPluginWithPlatform/Podfile",
						content: `platform :ios`,
					},
				],
				expectedProjectPodfileContent: `use_frameworks!

target "projectName" do
# Begin Podfile - node_modules/myPluginWithoutPlatform/Podfile
pod 'myPod' ~> 0.3.4
# End Podfile

# NativeScriptPlatformSection node_modules/myFirstPluginWithPlatform/Podfile with
platform :ios
# End NativeScriptPlatformSection

# Begin Podfile - node_modules/mySecondPluginWithPlatform/Podfile
# platform :ios, '10.0'
# End Podfile

# Begin Podfile - node_modules/myFirstPluginWithPlatform/Podfile
# platform :ios
# End Podfile
end`,
			},
			{
				name: "shouldn't replace the platform without version when no Podfile in App_Resources",
				pods: [
					{
						name: "myPluginWithoutPlatform",
						path: "node_modules/myPluginWithoutPlatform/Podfile",
						content: `pod 'myPod' ~> 0.3.4`,
					},
					{
						name: "myFirstPluginWithPlatform",
						path: "node_modules/myFirstPluginWithPlatform/Podfile",
						content: `platform :ios`,
					},
					{
						name: "mySecondPluginWithPlatform",
						path: "node_modules/mySecondPluginWithPlatform/Podfile",
						content: `platform :ios, '10.0'`,
					},
				],
				expectedProjectPodfileContent: `use_frameworks!

target "projectName" do
# Begin Podfile - node_modules/myPluginWithoutPlatform/Podfile
pod 'myPod' ~> 0.3.4
# End Podfile

# NativeScriptPlatformSection node_modules/myFirstPluginWithPlatform/Podfile with
platform :ios
# End NativeScriptPlatformSection

# Begin Podfile - node_modules/myFirstPluginWithPlatform/Podfile
# platform :ios
# End Podfile

# Begin Podfile - node_modules/mySecondPluginWithPlatform/Podfile
# platform :ios, '10.0'
# End Podfile
end`,
			},
			{
				name: "should select platform from plugins when the podfile in App_Resources/iOS/Podfile has no platform",
				pods: [
					{
						name: "mySecondPluginWithPlatform",
						path: "node_modules/  mypath  with spaces/mySecondPluginWithPlatform/Podfile",
						content: `platform :ios, '10.0'`,
					},
					{
						name: "myPluginWithoutPlatform",
						path: "node_modules/myPluginWithoutPlatform/Podfile",
						content: `pod 'myPod' ~> 0.3.4`,
					},
					{
						name: "myFirstPluginWithPlatform",
						path: "node_modules/myFirstPluginWithPlatform/Podfile",
						content: `platform :ios, '11.0'`,
					},
					{
						name: "App_Resources",
						path: "my/full/path/to/app/App_Resources/iOS/Podfile",
						content: `pod: 'mySecondPlatformPod' ~> 2.0.0${EOL}pod: 'platformKit' ~> 1.0`,
					},
				],
				expectedProjectPodfileContent: `use_frameworks!

target "projectName" do
# NativeScriptPlatformSection node_modules/myFirstPluginWithPlatform/Podfile with 11.0
platform :ios, '11.0'
# End NativeScriptPlatformSection

# Begin Podfile - node_modules/  mypath  with spaces/mySecondPluginWithPlatform/Podfile
# platform :ios, '10.0'
# End Podfile

# Begin Podfile - node_modules/myPluginWithoutPlatform/Podfile
pod 'myPod' ~> 0.3.4
# End Podfile

# Begin Podfile - node_modules/myFirstPluginWithPlatform/Podfile
# platform :ios, '11.0'
# End Podfile

# Begin Podfile - my/full/path/to/app/App_Resources/iOS/Podfile
pod: 'mySecondPlatformPod' ~> 2.0.0
pod: 'platformKit' ~> 1.0
# End Podfile
end`,
			},
		];

		_.each(testCases, (testCase) => {
			it(testCase.name, async () => {
				const { projectData, platformData } = setupMocks(testCase.pods);
				cocoapodsService.removePodfileFromProject = () => ({});

				for (const pod of testCase.pods) {
					await cocoapodsService.applyPodfileToProject(
						pod.name,
						pod.path,
						projectData,
						platformData,
					);
				}

				assert.deepStrictEqual(
					projectPodfileContent,
					testCase.expectedProjectPodfileContent,
				);
			});
		});
	});

	describe("override pods", () => {
		it("should override pods", async () => {
			const projectDataMock = _.assign({}, mockProjectData, {
				nsConfig: {
					overridePods: true,
				},
			});

			const testCase = {
				pluginPodContent: `pod 'MaterialComponents/Tabs', '< 84.4'`,
				appResourcesPodContent: `pod 'MaterialComponents/Tabs', '~> 84.4'`,
				projectPodfileContent: "",
				expectedOutput: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile
#pod 'MaterialComponents/Tabs', '< 84.4'
# End Podfile
end`,
				expectedFinalOutput: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile
#pod 'MaterialComponents/Tabs', '< 84.4'
# End Podfile

# Begin Podfile - my/full/path/to/app/App_Resources/iOS/Podfile
pod 'MaterialComponents/Tabs', '~> 84.4'
# End Podfile
end`,
			};

			mockFileSystem(
				testInjector,
				testCase.pluginPodContent,
				testCase.projectPodfileContent,
				testCase.appResourcesPodContent,
			);
			await cocoapodsService.applyPodfileToProject(
				mockPluginData.name,
				cocoapodsService.getPluginPodfilePath(mockPluginData),
				projectDataMock,
				mockPlatformData,
			);

			assert.deepStrictEqual(
				changeNewLineCharacter(newPodfileContent),
				changeNewLineCharacter(testCase.expectedOutput),
			);
			await cocoapodsService.applyPodfileFromAppResources(
				projectDataMock,
				mockPlatformData,
			);

			assert.deepStrictEqual(
				changeNewLineCharacter(newPodfileContent),
				changeNewLineCharacter(testCase.expectedFinalOutput),
			);
		});

		it("should override pods and undo if app resources podfile doesn't include the pod", async () => {
			const testCase = {
				pluginPodContent: `pod 'MaterialComponents/Tabs', '< 84.4'`,
				appResourcesPodContent: `pod 'MaterialComponents/Tabs', '~> 84.4'
pod 'Mapbox-iOS-SDK', '~> 4.4.1'`,
				updatedAppResourcesPodContent: `pod 'Mapbox-iOS-SDK', '~> 4.4.1'`,
				projectPodfileContent: "",
				expectedOutput: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile
#pod 'MaterialComponents/Tabs', '< 84.4'
# End Podfile
end`,
				expectedIntermidiatOutput: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile
#pod 'MaterialComponents/Tabs', '< 84.4'
# End Podfile

# Begin Podfile - my/full/path/to/app/App_Resources/iOS/Podfile
pod 'MaterialComponents/Tabs', '~> 84.4'
pod 'Mapbox-iOS-SDK', '~> 4.4.1'
# End Podfile
end`,
				expectedFinalOutput: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile
pod 'MaterialComponents/Tabs', '< 84.4'
# End Podfile

# Begin Podfile - my/full/path/to/app/App_Resources/iOS/Podfile
pod 'Mapbox-iOS-SDK', '~> 4.4.1'
# End Podfile
end`,
			};
			const projectDataMock = _.assign({}, mockProjectData, {
				nsConfig: {
					overridePods: true,
				},
			});

			mockFileSystem(
				testInjector,
				testCase.pluginPodContent,
				testCase.projectPodfileContent,
				testCase.appResourcesPodContent,
			);
			await cocoapodsService.applyPodfileToProject(
				mockPluginData.name,
				cocoapodsService.getPluginPodfilePath(mockPluginData),
				projectDataMock,
				mockPlatformData,
			);

			assert.deepStrictEqual(
				changeNewLineCharacter(newPodfileContent),
				changeNewLineCharacter(testCase.expectedOutput),
			);
			await cocoapodsService.applyPodfileFromAppResources(
				projectDataMock,
				mockPlatformData,
			);

			assert.deepStrictEqual(
				changeNewLineCharacter(newPodfileContent),
				changeNewLineCharacter(testCase.expectedIntermidiatOutput),
			);

			mockFileSystem(
				testInjector,
				testCase.pluginPodContent,
				testCase.projectPodfileContent,
				testCase.updatedAppResourcesPodContent,
			);
			await cocoapodsService.applyPodfileToProject(
				mockPluginData.name,
				cocoapodsService.getPluginPodfilePath(mockPluginData),
				projectDataMock,
				mockPlatformData,
			);
			await cocoapodsService.applyPodfileFromAppResources(
				projectDataMock,
				mockPlatformData,
			);

			assert.deepStrictEqual(
				changeNewLineCharacter(newPodfileContent),
				changeNewLineCharacter(testCase.expectedFinalOutput),
			);
		});

		it("should not override if not in app resources podfile and the override when added", async () => {
			const testCase = {
				pluginPodContent: `pod 'MaterialComponents/Tabs', '< 84.4'`,
				appResourcesPodContent: `pod 'Mapbox-iOS-SDK', '~> 4.4.1'`,
				updatedAppResourcesPodContent: `pod 'MaterialComponents/Tabs', '~> 84.4'
pod 'Mapbox-iOS-SDK', '~> 4.4.1'`,
				projectPodfileContent: "",
				expectedOutput: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile
pod 'MaterialComponents/Tabs', '< 84.4'
# End Podfile
end`,
				expectedIntermidiatOutput: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile
pod 'MaterialComponents/Tabs', '< 84.4'
# End Podfile

# Begin Podfile - my/full/path/to/app/App_Resources/iOS/Podfile
pod 'Mapbox-iOS-SDK', '~> 4.4.1'
# End Podfile
end`,
				expectedFinalOutput: `use_frameworks!

target "projectName" do
# Begin Podfile - pluginPlatformsFolderPath/Podfile
#pod 'MaterialComponents/Tabs', '< 84.4'
# End Podfile

# Begin Podfile - my/full/path/to/app/App_Resources/iOS/Podfile
pod 'MaterialComponents/Tabs', '~> 84.4'
pod 'Mapbox-iOS-SDK', '~> 4.4.1'
# End Podfile
end`,
			};
			const projectDataMock = _.assign({}, mockProjectData, {
				nsConfig: {
					overridePods: true,
				},
			});

			mockFileSystem(
				testInjector,
				testCase.pluginPodContent,
				testCase.projectPodfileContent,
				testCase.appResourcesPodContent,
			);
			await cocoapodsService.applyPodfileToProject(
				mockPluginData.name,
				cocoapodsService.getPluginPodfilePath(mockPluginData),
				projectDataMock,
				mockPlatformData,
			);

			assert.deepStrictEqual(
				changeNewLineCharacter(newPodfileContent),
				changeNewLineCharacter(testCase.expectedOutput),
			);
			await cocoapodsService.applyPodfileFromAppResources(
				projectDataMock,
				mockPlatformData,
			);

			assert.deepStrictEqual(
				changeNewLineCharacter(newPodfileContent),
				changeNewLineCharacter(testCase.expectedIntermidiatOutput),
			);

			mockFileSystem(
				testInjector,
				testCase.pluginPodContent,
				testCase.projectPodfileContent,
				testCase.updatedAppResourcesPodContent,
			);
			await cocoapodsService.applyPodfileToProject(
				mockPluginData.name,
				cocoapodsService.getPluginPodfilePath(mockPluginData),
				projectDataMock,
				mockPlatformData,
			);
			await cocoapodsService.applyPodfileFromAppResources(
				projectDataMock,
				mockPlatformData,
			);

			assert.deepStrictEqual(
				changeNewLineCharacter(newPodfileContent),
				changeNewLineCharacter(testCase.expectedFinalOutput),
			);
		});
	});
});

describe("applyPodfileBuildSettings", () => {
	const projectName = "projectName";

	const pod = `pod 'Alamofire'`;

	function setup(buildXcconfig: string, { withPodfile = true } = {}) {
		const dir = mkdtempSync(path.join(tmpdir(), "podfile-deployment-target-"));
		const testInjector = createTestInjector(FileSystem);
		const fs: IFileSystem = testInjector.resolve("fs");
		const cocoapodsService: ICocoaPodsService =
			testInjector.resolve("cocoapodsService");
		const projectData: any = {
			projectDir: dir,
			projectName,
			appResourcesDirectoryPath: path.join(dir, "App_Resources"),
			nsConfig: { overridePods: false },
		};
		const platformData: any = {
			projectRoot: path.join(dir, "platforms", "ios"),
			normalizedPlatformName: "iOS",
		};
		const podfilePath = path.join(platformData.projectRoot, "Podfile");
		const xcconfigPath = path.join(
			projectData.appResourcesDirectoryPath,
			"iOS",
			"build.xcconfig",
		);
		if (withPodfile) {
			fs.writeFile(
				podfilePath,
				`use_frameworks!${EOL}${EOL}target "${projectName}" do${EOL}${EOL}${pod}${EOL}${EOL}end`,
			);
		}
		fs.writeFile(xcconfigPath, buildXcconfig);
		const apply = (buildSettings: Record<string, string> = null) =>
			cocoapodsService.applyPodfileBuildSettings(
				projectData,
				platformData,
				buildSettings,
			);
		return { fs, podfilePath, xcconfigPath, platformData, apply };
	}

	it("raises pods below the app's deployment target", async () => {
		const { fs, podfilePath, platformData, apply } = setup(
			"IPHONEOS_DEPLOYMENT_TARGET = 18.0;",
		);

		await apply();

		const podfile = fs.readText(podfilePath);
		assert.include(podfile, "# Begin Podfile - ");
		assert.include(podfile, "Gem::Version.new('18.0')");
		assert.include(podfile, "post_install do |installer|");
		assert.isFalse(
			fs.exists(path.join(platformData.projectRoot, "Podfile-build-settings")),
		);
	});

	it("leaves a pod's non-numeric deployment target alone", async () => {
		const { fs, podfilePath, apply } = setup(
			"IPHONEOS_DEPLOYMENT_TARGET = 18.0;",
		);

		await apply();

		assert.include(
			fs.readText(podfilePath),
			"current.nil? || (Gem::Version.correct?(current) && Gem::Version.new(current) < Gem::Version.new('18.0'))",
		);
	});

	it("ignores a non-numeric deployment target in build.xcconfig", async () => {
		const { fs, podfilePath, apply } = setup(
			"IPHONEOS_DEPLOYMENT_TARGET = $(RECOMMENDED_IPHONEOS_DEPLOYMENT_TARGET);",
		);

		await apply({ COMPILATION_CACHE_ENABLE_CACHING: "YES" });

		const podfile = fs.readText(podfilePath);
		assert.notInclude(podfile, "Gem::Version");
		assert.include(
			podfile,
			"config.build_settings['COMPILATION_CACHE_ENABLE_CACHING'] = 'YES'",
		);
	});

	it("reaches pod targets in separate projects", async () => {
		const { fs, podfilePath, apply } = setup("");

		await apply({ COMPILATION_CACHE_ENABLE_CACHING: "YES" });

		assert.include(fs.readText(podfilePath), "installer.generated_projects");
	});

	it("sets the given build settings on every pod target", async () => {
		const { fs, podfilePath, apply } = setup("");

		await apply({ COMPILATION_CACHE_ENABLE_CACHING: "YES" });

		const podfile = fs.readText(podfilePath);
		assert.include(
			podfile,
			"config.build_settings['COMPILATION_CACHE_ENABLE_CACHING'] = 'YES'",
		);
		assert.notInclude(podfile, "IPHONEOS_DEPLOYMENT_TARGET");
	});

	it("removes the section once build.xcconfig no longer sets a deployment target", async () => {
		const { fs, podfilePath, xcconfigPath, apply } = setup(
			"IPHONEOS_DEPLOYMENT_TARGET = 18.0;",
		);
		await apply();

		fs.writeFile(xcconfigPath, "");
		await apply();

		const podfile = fs.readText(podfilePath);
		assert.notInclude(podfile, "Podfile-build-settings");
		assert.notInclude(podfile, "IPHONEOS_DEPLOYMENT_TARGET");
	});

	it("doesn't create a Podfile for an app without pods", async () => {
		const { fs, podfilePath, apply } = setup(
			"IPHONEOS_DEPLOYMENT_TARGET = 18.0;",
			{ withPodfile: false },
		);

		await apply({ COMPILATION_CACHE_ENABLE_CACHING: "YES" });

		assert.isFalse(fs.exists(podfilePath));
	});

	it("deletes the Podfile once these settings are all that's left in it", async () => {
		const { fs, podfilePath, apply } = setup(
			"IPHONEOS_DEPLOYMENT_TARGET = 18.0;",
		);
		await apply({ COMPILATION_CACHE_ENABLE_CACHING: "YES" });
		fs.writeFile(podfilePath, fs.readText(podfilePath).replace(pod, ""));

		await apply({ COMPILATION_CACHE_ENABLE_CACHING: "YES" });

		assert.isFalse(fs.exists(podfilePath));
	});

	it("writes values as Ruby literals that aren't interpolated", async () => {
		const { fs, podfilePath, apply } = setup("");

		await apply({ COMPILATION_CACHE_CAS_PATH: `/a/#{x}/#$y/it's\\` });

		assert.include(
			fs.readText(podfilePath),
			`config.build_settings['COMPILATION_CACHE_CAS_PATH'] = '/a/#{x}/#$y/it\\'s\\\\'`,
		);
	});
});
