import * as stubs from "./../stubs";
import * as yok from "../../lib/common/yok";
import { UpdateController } from "../../lib/controllers/update-controller";
import { assert } from "chai";
import * as sinon from "sinon";
import * as path from "path";
import { IInjector } from "../../lib/common/definitions/yok";
import { IPluginsService } from "../../lib/definitions/plugins";
import { setIsInteractive } from "../../lib/common/helpers";
const projectFolder = "test";

function createTestInjector(projectDir: string = projectFolder): IInjector {
	const testInjector: IInjector = new yok.Yok();
	testInjector.register("logger", stubs.LoggerStub);
	testInjector.register("errors", stubs.ErrorsStub);
	testInjector.register(
		"terminalSpinnerService",
		stubs.TerminalSpinnerServiceStub,
	);
	testInjector.register("projectData", {
		projectDir,
		initializeProjectData: () => {
			/* empty */
		},
		getBuildRelativeDirectoryPath: () => "platforms",
		dependencies: {
			"@nativescript/core": "next",
		},
		devDependencies: {
			"@nativescript/ios": "8.0.0",
			"@nativescript/android": "~8.0.0",
			"@nativescript/webpack": "5.0.0-beta.9",
			"@nativescript/types": "8.1.0",
			nativescript: "8.0.0",
		},
	});
	class FileSystemStub extends stubs.FileSystemStub {
		realpath(filePath: string): string {
			return filePath;
		}
	}
	testInjector.register("fs", FileSystemStub);
	testInjector.register("staticConfig", { version: "8.0.0" });
	testInjector.register(
		"projectConfigService",
		stubs.ProjectConfigServiceStub.initWithConfig({}),
	);
	testInjector.register("platformCommandHelper", {
		getCurrentPlatformVersion: () => {
			return "5.2.0";
		},
	});
	testInjector.register("packageManager", {
		async install() {},
		getTagVersion(packageName: string, tag: string) {
			switch (tag) {
				case "next":
					return "8.0.0-next";
				case "latest":
					return "8.0.4567";
				case "JSC":
					if (packageName === "@nativescript/ios") {
						return "6.5.4-jsc";
					}
			}

			return false;
		},
	});
	testInjector.register("pluginsService", {
		addToPackageJson() {},
	});

	class PackageInstallationManagerStub
		extends stubs.PackageInstallationManagerStub
	{
		getInstalledDependencyVersion = async (packageName: string) => {
			const projectData = testInjector.resolve("projectData");
			const deps = {
				...projectData.dependencies,
				...projectData.devDependencies,
			};

			if (deps[packageName]) {
				return deps[packageName];
			}

			return "";
		};
	}
	testInjector.register(
		"packageInstallationManager",
		PackageInstallationManagerStub,
	);
	testInjector.register("platformsDataService", stubs.NativeProjectDataStub);
	testInjector.register("pacoteService", stubs.PacoteServiceStub);
	testInjector.register("projectDataService", {
		getProjectData() {
			return testInjector.resolve("projectData");
		},
	});
	testInjector.register("prompter", { confirm: async () => false });
	testInjector.register("updateController", UpdateController);
	testInjector.register("projectBackupService", stubs.ProjectBackupServiceStub);
	testInjector.register("projectCleanupService", {
		clean() {},
	});

	return testInjector;
}

function assertCalled(stub: sinon.SinonStub, ...args: any[]) {
	assert(
		stub.calledWith(...args),
		`Expected a call with (${args.join(", ")}).`,
	);
}

describe("update controller method tests", () => {
	let sandbox: sinon.SinonSandbox;

	beforeEach(() => {
		sandbox = sinon.createSandbox();
	});

	afterEach(() => {
		sandbox.restore();
	});

	it("if backup fails, project is not cleaned", async () => {
		const testInjector = createTestInjector();
		const projectBackupService = testInjector.resolve("projectBackupService");
		const projectCleanupService = testInjector.resolve("projectCleanupService");
		const updateController = testInjector.resolve("updateController");

		projectBackupService.shouldFail(true);

		let cleanCalled = false;
		projectCleanupService.clean = () => {
			cleanCalled = true;
		};

		let hasError = false;
		await updateController
			.update({
				projectDir: projectFolder,
				version: "3.3.0",
			})
			.catch(() => {
				hasError = true;
			});

		assert.equal(projectBackupService._backups.length, 1);

		const backup = projectBackupService._backups[0];

		assert.isTrue(
			hasError,
			"expected updateController.update to throw an error",
		);
		assert.isTrue(
			backup._meta.createCalled,
			"expected backup.create() to have been called",
		);
		assert.isFalse(cleanCalled, "clean called even though backup failed");
		assert.isTrue(
			backup._meta.removeCalled,
			"expected backup.remove() to have been called",
		);
	});

	it("handles exact versions", async () => {
		const testInjector = createTestInjector();
		const updateController = testInjector.resolve("updateController");
		const pluginsService =
			testInjector.resolve<IPluginsService>("pluginsService");

		const stub = sinon.stub(pluginsService, "addToPackageJson");

		await updateController.update({
			projectDir: projectFolder,
			version: "8.0.1234",
		});

		assertCalled(stub, "@nativescript/core", "8.0.1234");
		assertCalled(stub, "@nativescript/webpack", "8.0.1234");
		assertCalled(stub, "@nativescript/types", "8.0.1234");
		assertCalled(stub, "@nativescript/ios", "8.0.1234");
		assertCalled(stub, "@nativescript/android", "8.0.1234");
	});

	it("handles range versions", async () => {
		const testInjector = createTestInjector();
		const updateController = testInjector.resolve("updateController");
		const pluginsService =
			testInjector.resolve<IPluginsService>("pluginsService");

		const stub = sinon.stub(pluginsService, "addToPackageJson");

		await updateController.update({
			projectDir: projectFolder,
			version: "~8.0.1234",
		});

		assertCalled(stub, "@nativescript/core", "~8.0.1234");
		assertCalled(stub, "@nativescript/webpack", "~8.0.1234");
		assertCalled(stub, "@nativescript/types", "~8.0.1234");
		assertCalled(stub, "@nativescript/ios", "~8.0.1234");
		assertCalled(stub, "@nativescript/android", "~8.0.1234");
	});

	it("handles range versions", async () => {
		const testInjector = createTestInjector();
		const updateController = testInjector.resolve("updateController");
		const pluginsService =
			testInjector.resolve<IPluginsService>("pluginsService");

		const stub = sinon.stub(pluginsService, "addToPackageJson");

		await updateController.update({
			projectDir: projectFolder,
			version: "^8.0.1234",
		});

		assertCalled(stub, "@nativescript/core", "^8.0.1234");
		assertCalled(stub, "@nativescript/webpack", "^8.0.1234");
		assertCalled(stub, "@nativescript/types", "^8.0.1234");
		assertCalled(stub, "@nativescript/ios", "^8.0.1234");
		assertCalled(stub, "@nativescript/android", "^8.0.1234");
	});

	it("handles latest tag versions", async () => {
		const testInjector = createTestInjector();
		const updateController = testInjector.resolve("updateController");
		const pluginsService =
			testInjector.resolve<IPluginsService>("pluginsService");

		const stub = sinon.stub(pluginsService, "addToPackageJson");

		await updateController.update({
			projectDir: projectFolder,
			version: "latest",
		});

		assertCalled(stub, "@nativescript/core", "~8.0.4567");
		assertCalled(stub, "@nativescript/webpack", "~8.0.4567");
		assertCalled(stub, "@nativescript/types", "~8.0.4567");
		assertCalled(stub, "@nativescript/ios", "~8.0.4567");
		assertCalled(stub, "@nativescript/android", "~8.0.4567");
	});

	it("handles existing tag versions", async () => {
		const testInjector = createTestInjector();
		const updateController = testInjector.resolve("updateController");
		const pluginsService =
			testInjector.resolve<IPluginsService>("pluginsService");

		const stub = sinon.stub(pluginsService, "addToPackageJson");

		await updateController.update({
			projectDir: projectFolder,
			version: "next",
		});

		assertCalled(stub, "@nativescript/core", "8.0.0-next");
		assertCalled(stub, "@nativescript/webpack", "8.0.0-next");
		assertCalled(stub, "@nativescript/types", "8.0.0-next");
		assertCalled(stub, "@nativescript/ios", "8.0.0-next");
		assertCalled(stub, "@nativescript/android", "8.0.0-next");
	});

	it("handles non-existing tag versions", async () => {
		const testInjector = createTestInjector();
		const updateController = testInjector.resolve("updateController");
		const pluginsService =
			testInjector.resolve<IPluginsService>("pluginsService");

		const stub = sinon.stub(pluginsService, "addToPackageJson");

		await updateController.update({
			projectDir: projectFolder,
			version: "nonexistent",
		});

		assert(stub.notCalled);
	});

	it("handles partially existing tag versions", async () => {
		const testInjector = createTestInjector();
		const updateController = testInjector.resolve("updateController");
		const pluginsService =
			testInjector.resolve<IPluginsService>("pluginsService");

		const stub = sinon.stub(pluginsService, "addToPackageJson");

		await updateController.update({
			projectDir: projectFolder,
			version: "JSC",
		});

		assert(stub.calledOnce);
		assertCalled(stub, "@nativescript/ios", "6.5.4-jsc");
	});

	it("handles no version - falls back to latest", async () => {
		const testInjector = createTestInjector();
		const updateController = testInjector.resolve("updateController");
		const pluginsService =
			testInjector.resolve<IPluginsService>("pluginsService");

		const stub = sinon.stub(pluginsService, "addToPackageJson");

		await updateController.update({
			projectDir: projectFolder,
		});

		assertCalled(stub, "@nativescript/core", "~8.0.4567");
		assertCalled(stub, "@nativescript/webpack", "~8.0.4567");
		assertCalled(stub, "@nativescript/types", "~8.0.4567");
		assertCalled(stub, "@nativescript/ios", "~8.0.4567");
		assertCalled(stub, "@nativescript/android", "~8.0.4567");
	});

	describe("the CLI dependency", () => {
		function withoutCli(testInjector: IInjector) {
			const projectData = testInjector.resolve("projectData");
			delete projectData.devDependencies.nativescript;
		}

		it("is added when the project does not have it", async () => {
			const testInjector = createTestInjector();
			withoutCli(testInjector);
			const pluginsService =
				testInjector.resolve<IPluginsService>("pluginsService");
			const stub = sinon.stub(pluginsService, "addToPackageJson");

			await testInjector
				.resolve("updateController")
				.update({ projectDir: projectFolder, version: "latest" });

			assertCalled(stub, "nativescript", "~8.0.4567", true);
		});

		it("is updated with the other packages", async () => {
			const testInjector = createTestInjector();
			const pluginsService =
				testInjector.resolve<IPluginsService>("pluginsService");
			const stub = sinon.stub(pluginsService, "addToPackageJson");

			await testInjector
				.resolve("updateController")
				.update({ projectDir: projectFolder, version: "latest" });

			assertCalled(stub, "nativescript", "~8.0.4567", true);
		});

		it("is never set older than the running CLI", async () => {
			const testInjector = createTestInjector();
			testInjector.register("staticConfig", { version: "9.1.0" });
			const pluginsService =
				testInjector.resolve<IPluginsService>("pluginsService");
			const stub = sinon.stub(pluginsService, "addToPackageJson");

			await testInjector
				.resolve("updateController")
				.update({ projectDir: projectFolder, version: "latest" });

			assertCalled(stub, "nativescript", "~9.1.0", true);
		});

		it("makes an otherwise up to date project need an update", async () => {
			const testInjector = createTestInjector();
			const projectData = testInjector.resolve("projectData");
			projectData.dependencies = {};
			projectData.devDependencies = {};

			const updateController = testInjector.resolve("updateController");
			assert.isTrue(
				await updateController.shouldUpdate({ projectDir: projectFolder }),
			);
		});
	});

	const updateWithInstalledCli = async (
		installedCliVersion: string,
		options: {
			defineConfig?: boolean;
			interactive?: boolean;
			answer?: boolean;
			usesDefineConfig?: boolean;
		} = {},
	) => {
		const testInjector = createTestInjector();
		testInjector.resolve("fs").readJson = (filePath: string) =>
			filePath.endsWith(path.join("nativescript", "package.json"))
				? { version: installedCliVersion }
				: {};
		const install = sinon.stub(
			testInjector.resolve("packageManager"),
			"install",
		);
		const wrap = sinon.stub(
			testInjector.resolve("projectConfigService"),
			"wrapConfigInDefineConfig",
		);
		testInjector.resolve("projectConfigService").canWrapConfigInDefineConfig =
			() => !options.usesDefineConfig;
		const confirm = sinon
			.stub(testInjector.resolve("prompter"), "confirm")
			.resolves(!!options.answer);

		setIsInteractive(() => !!options.interactive);
		try {
			await testInjector.resolve("updateController").update({
				projectDir: projectFolder,
				version: "latest",
				defineConfig: options.defineConfig,
			});
		} finally {
			setIsInteractive();
		}

		return {
			install,
			wrap,
			confirm,
			output: testInjector.resolve("logger").output,
			warnings: testInjector.resolve("logger").warnOutput,
		};
	};

	it("installs the dependencies, then switches the config to defineConfig when asked to", async () => {
		const { install, wrap, confirm } = await updateWithInstalledCli(
			"8.0.4567",
			{ defineConfig: true, interactive: true },
		);

		assertCalled(install, projectFolder, projectFolder);
		assert(
			wrap.calledAfter(install),
			"expected the config rewrite after the install",
		);
		assertCalled(wrap, projectFolder);
		assert(confirm.notCalled);
	});

	it("asks before switching the config in a terminal", async () => {
		const accepted = await updateWithInstalledCli("8.0.4567", {
			interactive: true,
			answer: true,
		});
		assert(accepted.confirm.calledOnce);
		assert.isFalse((<any>accepted.confirm.firstCall.args)[1]());
		assertCalled(accepted.wrap, projectFolder);

		const declined = await updateWithInstalledCli("8.0.4567", {
			interactive: true,
			answer: false,
		});
		assert(declined.confirm.calledOnce);
		assert(declined.wrap.notCalled);
	});

	it("only mentions the option when there is no terminal", async () => {
		const { wrap, confirm, output } = await updateWithInstalledCli("8.0.4567");

		assert(confirm.notCalled);
		assert(wrap.notCalled);
		assert.include(output, "ns update --define-config");
	});

	it("neither asks nor mentions the option when the config uses defineConfig or the option is off", async () => {
		for (const options of [
			{ usesDefineConfig: true },
			{ defineConfig: false },
		]) {
			for (const interactive of [true, false]) {
				const { wrap, confirm, output } = await updateWithInstalledCli(
					"8.0.4567",
					{ ...options, interactive },
				);

				assert(confirm.notCalled);
				assert(wrap.notCalled);
				assert.notInclude(output, "--define-config");
			}
		}
	});

	it("leaves the config alone when the installed CLI is older than the running one", async () => {
		const asked = await updateWithInstalledCli("7.9.0", { interactive: true });
		assert(asked.confirm.notCalled);
		assert(asked.wrap.notCalled);

		const forced = await updateWithInstalledCli("7.9.0", {
			defineConfig: true,
		});
		assert(forced.wrap.notCalled);
		assert.include(forced.warnings, "was not changed");
	});

	it("fails pointing at the backup when the install fails", async () => {
		const testInjector = createTestInjector();
		sinon
			.stub(testInjector.resolve("packageManager"), "install")
			.rejects(new Error("ETARGET"));
		const wrap = sinon.stub(
			testInjector.resolve("projectConfigService"),
			"wrapConfigInDefineConfig",
		);

		const error = await testInjector
			.resolve("updateController")
			.update({ projectDir: projectFolder, version: "latest" })
			.then(
				(): Error => undefined,
				(err: Error) => err,
			);

		assert.include(error?.message, ".migration_backup");
		assert(wrap.notCalled);
	});

	it("keeps node_modules when the running CLI is installed in the project", async () => {
		const cliRoot = path.resolve(__dirname, "..", "..");
		const testInjector = createTestInjector();
		testInjector.resolve("fs").realpath = (filePath: string) =>
			filePath === path.join(projectFolder, "node_modules")
				? path.dirname(cliRoot)
				: filePath;
		const clean = sinon.stub(
			testInjector.resolve("projectCleanupService"),
			"clean",
		);

		await testInjector
			.resolve("updateController")
			.update({ projectDir: projectFolder, version: "latest" });

		assert.notInclude(clean.firstCall.args[0], "node_modules");
	});

	it("removes node_modules when the running CLI is installed elsewhere", async () => {
		const testInjector = createTestInjector();
		const clean = sinon.stub(
			testInjector.resolve("projectCleanupService"),
			"clean",
		);

		await testInjector
			.resolve("updateController")
			.update({ projectDir: projectFolder, version: "latest" });

		assert.include(clean.firstCall.args[0], "node_modules");
	});
});
