import { assert } from "chai";
import { Yok } from "../../lib/common/yok";
import { VersionsService } from "../../lib/services/versions-service";
import { LoggerStub } from "../stubs";

describe("versionsService", () => {
	it("reports the components of a project whose package.json has no dependencies", async () => {
		const testInjector = new Yok();
		testInjector.register("injector", testInjector);
		testInjector.register("logger", LoggerStub);
		testInjector.register("staticConfig", { version: "9.2.0" });
		testInjector.register("fs", { exists: () => true });
		testInjector.register("packageInstallationManager", {
			getLatestVersion: async () => "9.2.0",
		});
		testInjector.register("pluginsService", {});
		testInjector.register("projectData", {
			projectDir: "/app",
			initializeProjectData: (): void => undefined,
		});
		testInjector.register("projectDataService", {
			getRuntimePackage: (projectDir: string, platform: string) => ({
				name: `@nativescript/${platform}`,
				version: "9.2.0",
			}),
		});
		testInjector.register("terminalSpinnerService", {});
		testInjector.register("versionsService", VersionsService);

		const versionsService: VersionsService =
			testInjector.resolve("versionsService");
		const components = await versionsService.getAllComponentsVersions();

		assert.deepStrictEqual(
			components.map((component) => component.componentName),
			["nativescript", "@nativescript/ios", "@nativescript/android"],
		);
	});
});
