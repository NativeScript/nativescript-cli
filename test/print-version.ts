import { assert } from "chai";
import { Yok } from "../lib/common/yok";
import { CommandDispatcher } from "../lib/common/dispatchers";

const printVersion = async (latestVersion: string): Promise<string[]> => {
	const output: string[] = [];
	const record = (message: string): void => {
		output.push(message);
	};
	const injector = new Yok();
	injector.register("logger", { info: record });
	injector.register("injector", injector);
	injector.register("cancellation", {});
	injector.register("commandsService", {});
	injector.register("staticConfig", { version: "9.2.0" });
	injector.register("sysInfo", {});
	injector.register("options", { version: true });
	injector.register("versionsService", {
		getNativescriptCliVersion: async () => ({
			currentVersion: "9.2.0",
			latestVersion,
		}),
	});
	injector.register("packageManager", {
		getPackageManagerName: async () => "npm",
	});
	injector.register("terminalSpinnerService", {
		createSpinner: () => ({
			start: (): void => undefined,
			stop: (): void => undefined,
			succeed: record,
			info: record,
			warn: record,
		}),
	});
	injector.register("commandDispatcher", CommandDispatcher);

	const dispatcher: CommandDispatcher = injector.resolve("commandDispatcher");
	await dispatcher.dispatchCommand();
	return output;
};

describe("ns --version", () => {
	it("reports that the CLI is up to date", async () => {
		assert.deepStrictEqual(await printVersion("9.2.0"), [
			"9.2.0",
			"Up to date.",
		]);
	});

	it("reports a newer version", async () => {
		const [version, message] = await printVersion("9.2.1");
		assert.strictEqual(version, "9.2.0");
		assert.include(message, "(9.2.1)");
	});

	it("still prints the version when the latest one is unknown", async () => {
		assert.deepStrictEqual(await printVersion(undefined), [
			"9.2.0",
			"Unable to check for updates.",
		]);
	});
});
