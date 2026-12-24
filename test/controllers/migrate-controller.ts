import * as path from "path";
import { assert } from "chai";
import * as stubs from "../stubs";
import * as yok from "../../lib/common/yok";
import { MigrateController } from "../../lib/controllers/migrate-controller";

const projectDir = "test";

interface IPackageJson {
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
}

function setup(packageJson: IPackageJson) {
	const warnings: string[] = [];
	const pkg = {
		dependencies: { ...packageJson.dependencies },
		devDependencies: { ...packageJson.devDependencies },
	};
	const projectData = {
		projectDir,
		appDirectoryPath: path.join(projectDir, "app"),
		get dependencies() {
			return pkg.dependencies;
		},
		get devDependencies() {
			return pkg.devDependencies;
		},
	};

	const injector = new yok.Yok();
	injector.register("injector", injector);
	injector.register("fs", stubs.FileSystemStub);
	injector.register("logger", {
		trace() {},
		info() {},
		warn: (message: string) => warnings.push(message),
	});
	injector.register("errors", stubs.ErrorsStub);
	injector.register("pluginsService", {
		addToPackageJson(name: string, version: string, isDev: boolean) {
			delete pkg.dependencies[name];
			delete pkg.devDependencies[name];
			(isDev ? pkg.devDependencies : pkg.dependencies)[name] = version;
		},
		removeFromPackageJson(name: string) {
			delete pkg.dependencies[name];
			delete pkg.devDependencies[name];
		},
	});
	injector.register("packageInstallationManager", {
		getInstalledDependencyVersion: async (name: string) =>
			pkg.dependencies[name] ?? pkg.devDependencies[name],
	});
	for (const name of [
		"platformCommandHelper",
		"platformsDataService",
		"packageManager",
		"pacoteService",
		"projectDataService",
		"projectConfigService",
		"options",
		"resources",
		"settingsService",
		"staticConfig",
		"terminalSpinnerService",
		"projectCleanupService",
		"projectBackupService",
		"childProcess",
	]) {
		injector.register(name, {});
	}

	const controller: any = injector.resolve(MigrateController);
	controller.spinner = { clear() {}, render() {} };

	return {
		pkg,
		warnings,
		migrate: () =>
			controller.migrateDependencies(projectData, ["android", "ios"], false),
	};
}

describe("migrate controller", () => {
	it("moves core, types and the runtimes to 9.2", async () => {
		const { pkg, migrate } = setup({
			dependencies: { "@nativescript/core": "~8.9.0" },
			devDependencies: {
				"@nativescript/types": "~8.9.0",
				"@nativescript/ios": "~8.9.0",
				"@nativescript/android": "~8.9.0",
			},
		});

		await migrate();

		assert.equal(pkg.dependencies["@nativescript/core"], "~9.2.0");
		assert.equal(pkg.devDependencies["@nativescript/types"], "~9.2.0");
		assert.equal(pkg.devDependencies["@nativescript/ios"], "~9.2.0");
		assert.equal(pkg.devDependencies["@nativescript/android"], "~9.2.0");
	});

	it("replaces the Vue 2 packages when moving to nativescript-vue 3", async () => {
		const { pkg, warnings, migrate } = setup({
			dependencies: { "nativescript-vue": "~2.9.0" },
			devDependencies: {
				"nativescript-vue-template-compiler": "~2.9.0",
				"nativescript-vue-devtools": "~1.5.0",
				vue: "2.6.12",
				"vue-loader": "~15.4.0",
			},
		});

		await migrate();

		assert.equal(pkg.dependencies["nativescript-vue"], "~3.1.0");
		assert.notProperty(
			pkg.devDependencies,
			"nativescript-vue-template-compiler",
		);
		assert.notProperty(pkg.devDependencies, "nativescript-vue-devtools");
		assert.notProperty(pkg.devDependencies, "vue");
		assert.notProperty(pkg.devDependencies, "vue-loader");
		assert.isTrue(warnings.some((warning) => warning.includes("Vue 3")));
	});

	it("only bumps nativescript-vue in apps already on Vue 3", async () => {
		const { pkg, warnings, migrate } = setup({
			dependencies: { "nativescript-vue": "~3.0.0", vue: "^3.5.0" },
			devDependencies: {},
		});

		await migrate();

		assert.equal(pkg.dependencies["nativescript-vue"], "~3.1.0");
		assert.equal(pkg.dependencies.vue, "^3.5.0");
		assert.isEmpty(warnings);
	});
});
