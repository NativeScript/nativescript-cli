import { assert } from "chai";
import { Yok } from "../lib/common/yok";
import { CommandDispatcher } from "../lib/common/dispatchers";
import { setIsInteractive } from "../lib/common/helpers";
import { IInjector } from "../lib/common/definitions/yok";

interface ITestState {
	settings: Record<string, unknown>;
	autoCompletionEnabled: boolean;
	commandsRun: string[];
	options: { json?: boolean };
}

const createDispatcher = (
	state: ITestState,
): { dispatcher: CommandDispatcher; injector: IInjector } => {
	const injector = new Yok();
	injector.register("logger", { trace: (): void => undefined });
	injector.register("injector", injector);
	injector.register("cancellation", {});
	injector.register("commandsService", {
		runCommand: async (name: string): Promise<void> => {
			state.commandsRun.push(name);
		},
	});
	injector.register("staticConfig", {});
	injector.register("sysInfo", {});
	injector.register("options", state.options);
	injector.register("versionsService", {});
	injector.register("packageManager", {});
	injector.register("terminalSpinnerService", {});
	injector.register("userSettingsService", {
		getSettingValue: async (name: string): Promise<unknown> =>
			state.settings[name],
		saveSetting: async (name: string, value: unknown): Promise<void> => {
			state.settings[name] = value;
		},
	});
	injector.register("autoCompletionService", {
		isAutoCompletionEnabled: (): boolean => state.autoCompletionEnabled,
	});
	injector.register("commandDispatcher", CommandDispatcher);
	return {
		dispatcher: injector.resolve("commandDispatcher") as CommandDispatcher,
		injector,
	};
};

const offer = (dispatcher: CommandDispatcher, commandName: string) =>
	(dispatcher as any).offerAutoCompletionOnce(commandName) as Promise<void>;

describe("autocompletion offer on first run", () => {
	let state: ITestState;

	beforeEach(() => {
		state = {
			settings: {},
			autoCompletionEnabled: false,
			commandsRun: [],
			options: {},
		};
		setIsInteractive(() => true);
	});

	afterEach(() => {
		setIsInteractive(undefined);
	});

	it("offers once and never again", async () => {
		const { dispatcher } = createDispatcher(state);
		await offer(dispatcher, "create");
		await offer(dispatcher, "run");
		assert.deepStrictEqual(state.commandsRun, ["autocomplete"]);
		assert.isTrue(state.settings.AutoCompletionOffered as boolean);
	});

	it("does not offer when completion is already enabled, but remembers it", async () => {
		state.autoCompletionEnabled = true;
		const { dispatcher } = createDispatcher(state);
		await offer(dispatcher, "create");
		assert.deepStrictEqual(state.commandsRun, []);
		assert.isTrue(state.settings.AutoCompletionOffered as boolean);
	});

	it("does not offer or record anything when not interactive", async () => {
		setIsInteractive(() => false);
		const { dispatcher } = createDispatcher(state);
		await offer(dispatcher, "create");
		assert.deepStrictEqual(state.commandsRun, []);
		assert.deepStrictEqual(state.settings, {});
	});

	it("does not offer when --json is passed", async () => {
		state.options.json = true;
		const { dispatcher } = createDispatcher(state);
		await offer(dispatcher, "devices");
		assert.deepStrictEqual(state.commandsRun, []);
		assert.deepStrictEqual(state.settings, {});
	});

	for (const commandName of [
		"autocomplete",
		"autocomplete|enable",
		"dev-generate-help",
	]) {
		it(`does not offer for '${commandName}'`, async () => {
			const { dispatcher } = createDispatcher(state);
			await offer(dispatcher, commandName);
			assert.deepStrictEqual(state.commandsRun, []);
			assert.deepStrictEqual(state.settings, {});
		});
	}

	it("lets the command run when the offer fails", async () => {
		const { dispatcher, injector } = createDispatcher(state);
		injector.resolve<any>("userSettingsService").getSettingValue =
			async (): Promise<unknown> => {
				throw new Error("settings unreadable");
			};
		await offer(dispatcher, "create");
		assert.deepStrictEqual(state.commandsRun, []);
	});
});
