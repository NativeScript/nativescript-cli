import { assert } from "chai";
import { Yok } from "../../lib/common/yok";
import { createCommandFromDefinition } from "../../lib/common/services/command-definition-adapter";
import {
	configGetCommandDefinition,
	configListCommandDefinition,
} from "../../lib/commands/config";

const createCommand = (definition: any, options: any) => {
	const injector = new Yok();
	const envs: any[] = [];
	const logged: any[] = [];
	injector.register("options", options);
	injector.register("logger", {
		info: (value: any) => logged.push(value),
		trace: (): void => undefined,
	});
	injector.register("errors", {
		fail: (message: string) => {
			throw new Error(message);
		},
		failWithHelp: (message: string) => {
			throw new Error(message);
		},
	});
	injector.register("projectConfigService", {
		readConfig: (_projectDir: string, readOptions: any) => {
			envs.push(readOptions.env);
			return { android: { id: "a" }, runtimeOptions: { jit: false } };
		},
	});

	return {
		command: createCommandFromDefinition(definition, <any>injector),
		envs,
		logged,
	};
};

describe("config commands", () => {
	it("evaluates the config for --platform", async () => {
		const { command, envs, logged } = createCommand(
			configGetCommandDefinition,
			{ platform: "iOS" },
		);

		await command.execute(["runtimeOptions.jit"]);

		assert.deepStrictEqual(envs, [{ platform: "ios" }]);
		assert.deepStrictEqual(logged, [false]);
	});

	it("evaluates the config for no platform when a key names one", async () => {
		const { command, envs } = createCommand(configGetCommandDefinition, {});

		await command.execute(["android"]);

		assert.deepStrictEqual(envs, [{ platform: undefined }]);
	});

	it("lists the config evaluated for --platform", async () => {
		const { command, envs } = createCommand(configListCommandDefinition, {
			platform: "android",
		});

		await command.execute([]);

		assert.deepStrictEqual(envs, [{ platform: "android" }]);
	});

	it("rejects an unknown --platform", async () => {
		const { command } = createCommand(configGetCommandDefinition, {
			platform: "windows",
		});

		await assert.isRejected(
			command.canExecute(["ios.id"]),
			/Unknown platform windows/,
		);
	});
});
