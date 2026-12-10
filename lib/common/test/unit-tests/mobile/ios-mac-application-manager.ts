import { assert } from "chai";
import * as crypto from "crypto";
import { IOSMacApplicationManager } from "../../../mobile/ios/mac/ios-mac-application-manager";
import { Yok } from "../../../yok";
import { CommonLoggerStub, HooksServiceStub } from "../stubs";

const bundlePath = "/project/platforms/ios/build/mac/Demo.app/Wrapper/Demo.app";
const appId = "org.example.demo";

interface ISpawnCall {
	command: string;
	args: string[];
}

function createApplicationManager(opts: {
	pgrepOutputs?: string[];
	bundleIds?: Record<string, string>;
	signatureValid?: boolean;
	certificate?: string;
}) {
	const calls: ISpawnCall[] = [];
	const pgrepOutputs = [...(opts.pgrepOutputs ?? [])];
	const injector = new Yok();
	injector.register("logger", CommonLoggerStub);
	injector.register("hooksService", HooksServiceStub);
	injector.register("options", { justlaunch: true });
	injector.register("deviceLogProvider", {
		setProjectNameForDevice: (): void => undefined,
		setProjectDirForDevice: (): void => undefined,
		setApplicationPidForDevice: (): void => undefined,
	});
	injector.register("tempService", {
		mkdirSync: async () => "/tmp/codesign",
	});
	injector.register("fs", {
		exists: (filePath: string) =>
			filePath === "/tmp/codesign/certificate0" && !!opts.certificate,
		readFile: () => Buffer.from(opts.certificate),
	});
	injector.register("plistParser", {
		parseFile: async (plistPath: string) => {
			const id = opts.bundleIds?.[plistPath];
			if (!id) {
				throw new Error(`ENOENT: ${plistPath}`);
			}
			return { CFBundleIdentifier: id };
		},
	});
	injector.register("childProcess", {
		spawnFromEvent: async (command: string, args: string[]) => {
			calls.push({ command, args });
			if (command === "pgrep") {
				return { stdout: pgrepOutputs.shift() ?? "", exitCode: 0 };
			}
			if (command === "codesign" && args[0] === "--verify") {
				return { exitCode: opts.signatureValid ? 0 : 1 };
			}
			return { stdout: "", exitCode: 0 };
		},
	});

	const device = {
		wrapperPath: "/project/platforms/ios/build/mac/Demo.app",
		applicationBundlePath: bundlePath,
		executableName: "Demo",
		deviceInfo: { identifier: "mac-udid" },
		destroyDebugSocket: async (): Promise<void> => undefined,
	};
	const applicationManager: IOSMacApplicationManager = injector.resolve(
		IOSMacApplicationManager,
		{ device },
	);
	const logger: CommonLoggerStub = injector.resolve("logger");
	return { applicationManager, calls, logger };
}

const appData = { appId, projectName: "Demo", projectDir: "/project" };

describe("IOSMacApplicationManager", () => {
	describe("stopApplication", () => {
		it("only stops processes whose bundle is this app", async () => {
			const ours = "/private/var/folders/x/Demo.app/Wrapper/Demo.app";
			const other = "/Applications/Other.app/Wrapper/Demo.app";
			const { applicationManager, calls } = createApplicationManager({
				pgrepOutputs: [`101 ${ours}/Demo\n202 ${other}/Demo --flag\n`, ""],
				bundleIds: {
					[`${ours}/Info.plist`]: appId,
					[`${other}/Info.plist`]: "com.other.demo",
				},
			});

			await applicationManager.stopApplication(appData);

			const kills = calls.filter((call) => call.command === "kill");
			assert.deepEqual(kills, [{ command: "kill", args: ["-TERM", "101"] }]);
		});

		it("finds bundles whose path contains spaces", async () => {
			const ours = "/Users/me/My Apps/Demo.app/Wrapper/Demo.app";
			const { applicationManager, calls } = createApplicationManager({
				pgrepOutputs: [`303 ${ours}/Demo\n`, ""],
				bundleIds: { [`${ours}/Info.plist`]: appId },
			});

			await applicationManager.stopApplication(appData);

			assert.deepEqual(calls.find((call) => call.command === "kill")?.args, [
				"-TERM",
				"303",
			]);
		});
	});

	describe("startApplication", () => {
		it("re-signs a bundle whose seal sync broke, before launching it", async () => {
			const { applicationManager, calls } = createApplicationManager({
				signatureValid: false,
				certificate: "leaf-certificate",
			});

			await applicationManager.startApplication(appData);

			const identity = crypto
				.createHash("sha1")
				.update("leaf-certificate")
				.digest("hex");
			const signIndex = calls.findIndex(
				(call) => call.command === "codesign" && call.args[0] === "--force",
			);
			assert.deepEqual(calls[signIndex].args, [
				"--force",
				"--sign",
				identity,
				"--preserve-metadata=identifier,entitlements,flags,runtime",
				bundlePath,
			]);
			assert.isBelow(
				signIndex,
				calls.findIndex((call) => call.command === "open"),
			);
		});

		it("registers the wrapper with LaunchServices right before launching", async () => {
			const { applicationManager, calls } = createApplicationManager({
				signatureValid: false,
				certificate: "leaf-certificate",
			});

			await applicationManager.startApplication(appData);

			const commands = calls.map((call) => call.command);
			const registerIndex = commands.findIndex((command) =>
				command.endsWith("/lsregister"),
			);
			assert.deepEqual(calls[registerIndex].args, [
				"-f",
				"/project/platforms/ios/build/mac/Demo.app",
			]);
			assert.equal(commands[registerIndex + 1], "open");
		});

		it("leaves a valid signature alone", async () => {
			const { applicationManager, calls } = createApplicationManager({
				signatureValid: true,
			});

			await applicationManager.startApplication(appData);

			assert.deepEqual(
				calls
					.filter((call) => call.command === "codesign")
					.map((call) => call.args[0]),
				["--verify"],
			);
		});

		it("warns and still launches when there is no certificate to re-sign with", async () => {
			const { applicationManager, calls, logger } = createApplicationManager({
				signatureValid: false,
			});

			await applicationManager.startApplication(appData);

			assert.include(logger.output, "has no signing certificate");
			assert.isFalse(
				calls.some(
					(call) => call.command === "codesign" && call.args[0] === "--force",
				),
			);
			assert.isTrue(calls.some((call) => call.command === "open"));
		});
	});
});
