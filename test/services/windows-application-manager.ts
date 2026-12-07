import { assert } from "chai";
import * as path from "path";
import { WindowsApplicationManager } from "../../lib/common/mobile/windows/windows-application-manager";
import * as stubs from "../stubs";

// What Get-AppxPackage reports for the app: family name, install location, IsDevelopmentMode.
const installDir = path.join("C:", "projects", "MyApp", "platforms", "windows", "MyApp", "bin");

function createManager(packageInfo: string) {
	const calls: { script: string; env: NodeJS.ProcessEnv }[] = [];
	const childProcess = <any>{
		spawnFromEvent: async (
			_command: string,
			args: string[],
			_event: string,
			options: { env?: NodeJS.ProcessEnv },
		) => {
			const script = args[args.length - 1];
			calls.push({ script, env: options?.env ?? {} });
			return {
				stdout: script.includes("Get-AppxPackage") ? packageInfo : "",
				stderr: "",
				exitCode: 0,
			};
		},
	};
	const manager = new WindowsApplicationManager(
		<any>new stubs.LoggerStub(),
		<any>new stubs.HooksServiceStub(),
		<any>{ logData: (): void => undefined, setApplicationPidForDevice: (): void => undefined },
		childProcess,
	);
	return { manager, calls };
}

describe("WindowsApplicationManager", () => {
	describe("isRegisteredFrom", () => {
		it("is true for a development registration of that folder", async () => {
			const { manager } = createManager(`MyApp_abc\r\n${installDir}\r\nTrue\r\n`);
			assert.isTrue(await manager.isRegisteredFrom("org.test.myapp", installDir + path.sep));
		});

		it("is false for a package installed from an .msix (a release run)", async () => {
			const { manager } = createManager(
				`MyApp_abc\r\nC:\\Program Files\\WindowsApps\\MyApp_1.0.0.0_x64__abc\r\nFalse\r\n`,
			);
			assert.isFalse(await manager.isRegisteredFrom("org.test.myapp", installDir));
		});

		it("is false for a registration of another folder", async () => {
			const other = path.join("C:", "other", "MyApp", "bin");
			const { manager } = createManager(`MyApp_abc\r\n${other}\r\nTrue\r\n`);
			assert.isFalse(await manager.isRegisteredFrom("org.test.myapp", installDir));
		});

		it("is false when the app isn't installed", async () => {
			const { manager } = createManager("");
			assert.isFalse(await manager.isRegisteredFrom("org.test.myapp", installDir));
		});
	});

	describe("stopApplication", () => {
		it("stops only processes started from the registered exe", async () => {
			const { manager, calls } = createManager(`MyApp_abc\r\n${installDir}\r\nTrue\r\n`);
			await manager.stopApplication({
				appId: "org.test.myapp",
				projectName: "MyApp",
				projectDir: "",
			});

			const stop = calls.find((c) => c.script.includes("Kill()"));
			assert.isOk(stop, "no stop command was run");
			assert.include(stop.script, "$_.Path -eq $exe");
			assert.notInclude(stop.script, "Stop-Process");
			assert.equal(stop.env.NS_EXE_PATH, path.join(installDir, "MyApp.exe"));
		});

		it("stops nothing when the app isn't installed", async () => {
			const { manager, calls } = createManager("");
			await manager.stopApplication({
				appId: "org.test.myapp",
				projectName: "MyApp",
				projectDir: "",
			});

			assert.isUndefined(calls.find((c) => c.script.includes("Kill()")));
		});
	});
});
