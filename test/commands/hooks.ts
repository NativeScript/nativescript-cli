import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { stripColors } from "../../lib/color";
import {
	hooksInstallCommandDefinition,
	hooksListCommandDefinition,
} from "../../lib/commands/hooks/hooks";
import { hooksAddCommandDefinition } from "../../lib/commands/hooks/hooks-add";
import {
	hooksLockCommandDefinition,
	hooksVerifyCommandDefinition,
} from "../../lib/commands/hooks/hooks-lock";
import { FileSystem } from "../../lib/common/file-system";
import { setIsInteractive } from "../../lib/common/helpers";
import { createCommandFromDefinition } from "../../lib/common/services/command-definition-adapter";
import { Yok } from "../../lib/common/yok";
import {
	ErrorsStub,
	LoggerStub,
	ProjectConfigServiceStub,
	writePluginWithHooks,
} from "../stubs";

describe("hooks commands", () => {
	let projectDir: string;
	let config: any;
	let packaged: { directory: string }[];
	let choose: (titles: string[]) => number[];

	const runCommand = async (definition: any, ...args: string[]) => {
		const injector = new Yok();
		injector.register("logger", LoggerStub);
		injector.register("errors", ErrorsStub);
		injector.register("options", {});
		injector.register("fs", FileSystem);
		injector.register("projectData", {
			projectDir,
			nsConfig: config,
			initializeProjectData: (): void => undefined,
		});
		injector.register("nodeModulesDependenciesBuilder", {
			getProductionDependencies: () => packaged,
		});
		injector.register("pluginsService", {
			getAllInstalledPlugins: async () =>
				["one", "two"].map((name) => ({
					fullPath: path.join(projectDir, "node_modules", name),
				})),
		});
		injector.register(
			"projectConfigService",
			config.callback
				? { addToArray: async () => false }
				: ProjectConfigServiceStub.initWithConfig(config),
		);
		injector.register("prompter", {
			promptForChoice: async (_message: string, choices: any[]) =>
				choose(choices.map(({ title }) => title)).map(
					(index) => choices[index].value,
				),
		});

		await createCommandFromDefinition(definition, <any>injector).execute(args);
		const { output, warnOutput } = injector.resolve("logger");
		return { output: stripColors(output), warnings: warnOutput };
	};
	const run = async (definition: any, ...args: string[]) =>
		(await runCommand(definition, ...args)).output;
	const getError = async (definition: any, ...args: string[]) => {
		const error = await run(definition, ...args).then(
			(): void => undefined,
			(err) => err,
		);
		assert.isDefined(error, "the command didn't fail");
		return error.message;
	};
	const readLock = () =>
		JSON.parse(
			fs.readFileSync(path.join(projectDir, "nativescript-lock.json"), "utf8"),
		);

	beforeEach(() => {
		projectDir = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "ns-hooks-command-")),
		);
		fs.writeFileSync(
			path.join(projectDir, "package.json"),
			JSON.stringify({ dependencies: { one: "*", two: "*", plain: "*" } }),
		);
		fs.writeFileSync(path.join(projectDir, "nativescript.config.js"), "");
		writePluginWithHooks(projectDir, "one", [
			{ type: "before-prepare", script: "before.js", inject: true },
			{ type: "after-prepare", script: "after.js", inject: true },
		]);
		writePluginWithHooks(projectDir, "two", [
			{ type: "before-prepare", script: "hook.js", inject: true },
		]);
		writePluginWithHooks(projectDir, "plain", []);
		config = {};
		packaged = [];
		choose = () => assert.fail("prompted");
		setIsInteractive(() => true);
	});

	afterEach(() => {
		setIsInteractive();
		fs.rmSync(projectDir, { recursive: true, force: true });
	});

	describe("list", () => {
		it("shows whether each hook runs", async () => {
			config = { hooks: [{ from: "one", types: ["after-prepare"] }] };

			const output = await run(hooksListCommandDefinition);

			assert.match(output, /one\s*│ before-prepare │ before.js │ disabled/);
			assert.match(output, /one\s*│ after-prepare\s*│ after.js\s*│ enabled/);
			assert.match(output, /two\s*│ before-prepare │ hook.js\s*│ doesn't run/);
			assert.include(output, "ns hooks add");
		});

		it("shows listed plugins that no package.json has", async () => {
			writePluginWithHooks(path.join(projectDir, "libs"), "nested", [
				{ type: "after-watch", script: "watch.js" },
			]);
			config = {
				hooks: [{ from: "./libs/node_modules/nested" }, { from: "gone" }],
			};

			const { output, warnings } = await runCommand(hooksListCommandDefinition);

			assert.match(output, /nested\s*│ after-watch\s*│ watch.js\s*│ enabled/);
			assert.include(warnings, "Could not find gone");
		});
	});

	describe("add", () => {
		it("adds every hook of the named plugins and shows their scripts", async () => {
			const output = await run(hooksAddCommandDefinition, "one", "two");

			assert.deepEqual(config.hooks, [{ from: "one" }, { from: "two" }]);
			assert.include(
				output,
				path.join(projectDir, "node_modules/one/after.js"),
			);
		});

		it("adds the chosen hooks", async () => {
			config = { hooks: [{ from: "plain" }] };
			choose = (titles) => {
				assert.deepEqual(titles, [
					"one: before-prepare (before.js)",
					"one: after-prepare (after.js)",
					"two: before-prepare (hook.js)",
				]);
				return [1, 2];
			};

			await run(hooksAddCommandDefinition);

			assert.deepEqual(config.hooks, [
				{ from: "plain" },
				{ from: "one", types: ["after-prepare"] },
				{ from: "two" },
			]);
		});

		it("offers scripts of the same type as one choice", async () => {
			writePluginWithHooks(projectDir, "two", [
				{ type: "before-prepare", script: "a.js" },
				{ type: "before-prepare", script: "b.js" },
				{ type: "after-prepare", script: "c.js" },
			]);
			config = { hooks: [{ from: "one" }] };
			choose = (titles) => {
				assert.deepEqual(titles, [
					"two: before-prepare (a.js, b.js)",
					"two: after-prepare (c.js)",
				]);
				return [0];
			};

			const output = await run(hooksAddCommandDefinition);

			assert.deepEqual(config.hooks, [
				{ from: "one" },
				{ from: "two", types: ["before-prepare"] },
			]);
			assert.include(output, "a.js");
			assert.include(output, "b.js");
			assert.notInclude(output, "c.js");
		});

		it("uses the path of a plugin its name doesn't find", async () => {
			const directory = writePluginWithHooks(
				path.join(projectDir, "libs"),
				"nested",
				[{ type: "after-watch", script: "watch.js" }],
			);
			packaged = [{ directory }];
			choose = (titles) => [
				titles.findIndex((title) => title.startsWith("nested")),
			];

			await run(hooksAddCommandDefinition);

			assert.deepEqual(config.hooks, [{ from: "./libs/node_modules/nested" }]);
			assert.include(await run(hooksListCommandDefinition), "enabled");
		});

		it("changes nothing when none is chosen", async () => {
			choose = () => [];

			await run(hooksAddCommandDefinition);

			assert.deepEqual(config, {});
		});

		it("asks for names when it can't prompt", async () => {
			setIsInteractive(() => false);

			assert.include(
				await getError(hooksAddCommandDefinition),
				"Name the plugins",
			);
		});

		it("refuses plugins it can't add, without adding the others", async () => {
			config = { hooks: [{ from: "two" }] };

			for (const [name, message] of [
				["gone", "not installed"],
				["plain", "has no hooks"],
				["two", "already in hooks"],
			]) {
				assert.include(
					await getError(hooksAddCommandDefinition, "one", name),
					message,
				);
			}
			assert.deepEqual(config.hooks, [{ from: "two" }]);
		});

		it("prints what to add to a config it can't edit", async () => {
			config = { callback: true };

			assert.include(
				await getError(hooksAddCommandDefinition, "one"),
				'{"from":"one"}',
			);
		});
	});

	describe("lock and verify", () => {
		it("cover the enabled hooks and the plugins without an entry", async () => {
			config = { hooks: [{ from: "one", types: ["after-prepare"] }] };

			await run(hooksLockCommandDefinition);

			assert.deepEqual(
				readLock().map(({ name, hooks }: any) => [
					name,
					hooks.map(({ script }: any) => script),
				]),
				[
					["one", ["after.js"]],
					["two", ["hook.js"]],
				],
			);
			assert.include(await run(hooksVerifyCommandDefinition), "verified");

			fs.writeFileSync(
				path.join(projectDir, "node_modules/two/hook.js"),
				"changed",
			);
			assert.include(
				await getError(hooksVerifyCommandDefinition),
				"failed verification",
			);
		});

		it("only cover the enabled hooks with autoHooks: false", async () => {
			config = { cli: { autoHooks: false }, hooks: [{ from: "two" }] };

			await run(hooksLockCommandDefinition);

			assert.deepEqual(
				readLock().map(({ name }: any) => name),
				["two"],
			);
		});

		it("fail when a listed plugin isn't installed", async () => {
			config = { hooks: [{ from: "gone" }] };

			assert.include(await getError(hooksLockCommandDefinition), "gone");
			assert.include(await getError(hooksVerifyCommandDefinition), "gone");
		});

		it("verify needs a lock file", async () => {
			assert.include(
				await getError(hooksVerifyCommandDefinition),
				"There is no nativescript-lock.json",
			);
		});
	});

	describe("install", () => {
		const isInstalled = (name: string) =>
			fs.existsSync(path.join(projectDir, "hooks/before-prepare", name));

		it("installs into the project, except for plugins the config decides on", async () => {
			const initCwd = process.env.INIT_CWD;
			config = { hooks: [{ from: "one", types: [] }] };

			const output = await run(hooksInstallCommandDefinition);

			assert.isTrue(isInstalled("two.js"));
			assert.isFalse(isInstalled("one.js"));
			assert.include(output, "Installed the hooks of two.");
			assert.equal(process.env.INIT_CWD, initCwd);
		});

		it("installs nothing with autoHooks: false", async () => {
			config = { cli: { autoHooks: false } };

			await run(hooksInstallCommandDefinition);

			assert.isFalse(fs.existsSync(path.join(projectDir, "hooks")));
		});

		it("installs nothing when verification fails", async () => {
			fs.writeFileSync(
				path.join(projectDir, "nativescript-lock.json"),
				JSON.stringify([]),
			);

			assert.include(
				await getError(hooksInstallCommandDefinition),
				"failed verification",
			);
			assert.isFalse(fs.existsSync(path.join(projectDir, "hooks")));
		});
	});
});
