import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { FileSystem } from "../../lib/common/file-system";
import {
	getHookHash,
	checkLockedHook,
	readHooksLock,
} from "../../lib/helpers/hooks-lock";
import {
	findPluginsWithHooks,
	getPluginHookStates,
	getPluginHookWarnings,
	HooksSettings,
	parseGeneratedHook,
	readPluginHooks,
	selectPluginHooks,
} from "../../lib/helpers/plugin-hooks";
import { Yok } from "../../lib/common/yok";
import { writePluginWithHooks as writePlugin } from "../stubs";

describe("plugin hooks", () => {
	const injector = new Yok();
	const fileSystem: any = new FileSystem(injector);
	let root: string;
	let projectDir: string;

	const write = (file: string, content: any) => {
		fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
		fs.writeFileSync(
			path.join(root, file),
			typeof content === "string" ? content : JSON.stringify(content),
		);
	};
	const select = (hooks: any[]) =>
		[...selectPluginHooks(fileSystem, projectDir, hooks).values()].map(
			({ plugin, hooks, unknownTypes }) => ({
				plugin: plugin?.name,
				types: hooks.map(({ type }) => type),
				unknownTypes,
			}),
		);

	beforeEach(() => {
		root = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "ns-plugin-hooks-")),
		);
		projectDir = path.join(root, "apps/a");
		write("apps/a/package.json", { name: "a", dependencies: { local: "*" } });
		write("package.json", { name: "root", devDependencies: { shared: "*" } });
		writePlugin(projectDir, "local", [
			{ type: "before-prepare", script: "hooks/before.js", inject: true },
			{ type: "after-prepare", script: "hooks/after", inject: false },
		]);
		writePlugin(root, "shared", [
			{ type: "before-watch", script: "watch.mjs" },
		]);
	});

	afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

	describe("readPluginHooks", () => {
		it("finds scripts published without an extension, and how to run each", () => {
			const directory = path.join(projectDir, "node_modules/local");

			const { name, hooks } = readPluginHooks(fileSystem, directory);

			assert.equal(name, "local");
			assert.deepEqual(
				hooks.map(({ fullPath, inProcess }) => [fullPath, inProcess]),
				[
					[path.join(directory, "hooks/before.js"), true],
					[path.join(directory, "hooks/after.js"), false],
				],
			);
		});

		it("runs an ES module in process whether or not it has inject", () => {
			const [hook] = readPluginHooks(
				fileSystem,
				path.join(root, "node_modules/shared"),
			).hooks;

			assert.isTrue(hook.inProcess);
		});

		it("leaves out entries that aren't hooks", () => {
			write("odd/package.json", {
				name: "odd",
				nativescript: { hooks: [null, { type: "before-prepare" }] },
			});

			assert.isEmpty(readPluginHooks(fileSystem, path.join(root, "odd")).hooks);
		});
	});

	describe("selectPluginHooks", () => {
		it("selects every hook without types, and the listed ones with them", () => {
			assert.deepEqual(
				select([
					{ from: "shared" },
					{ from: "local", types: ["After-Prepare", "after-nope"] },
				]),
				[
					{ plugin: "shared", types: ["before-watch"], unknownTypes: [] },
					{
						plugin: "local",
						types: ["after-prepare"],
						unknownTypes: ["after-nope"],
					},
				],
			);
		});

		it("selects none with an empty list", () => {
			assert.deepEqual(select([{ from: "local", types: [] }]), [
				{ plugin: "local", types: [], unknownTypes: [] },
			]);
		});

		it("uses the last entry for a plugin, also when they name it differently", () => {
			assert.deepEqual(
				select([
					{ from: "local" },
					{ from: "./node_modules/local", types: ["after-prepare"] },
				]),
				[{ plugin: "local", types: ["after-prepare"], unknownTypes: [] }],
			);
		});

		it("keeps an entry whose package isn't installed", () => {
			assert.deepEqual(select([{ from: "gone" }]), [
				{ plugin: undefined, types: [], unknownTypes: [] },
			]);
		});

		it("rejects entries it can't read", () => {
			assert.throws(() => select([{ from: "" }]), /`from`/);
			assert.throws(
				() => select([{ from: "local", types: "before-prepare" }]),
				/`types` of local/,
			);
		});
	});

	describe("parseGeneratedHook", () => {
		it("reads the files @nativescript/hook writes", () => {
			assert.deepEqual(
				parseGeneratedHook('module.exports = require("@scope/a/hooks/b.js");'),
				{ packageName: "@scope/a", script: "hooks/b.js" },
			);
			assert.deepEqual(parseGeneratedHook('require("a/./hooks/b.js");'), {
				packageName: "a",
				script: "hooks/b.js",
			});
			assert.deepEqual(
				parseGeneratedHook('import hook from "a/b.mjs"; export default hook;'),
				{ packageName: "a", script: "b.mjs" },
			);
		});

		it("doesn't take a script of the project's own for one", () => {
			assert.isUndefined(
				parseGeneratedHook("module.exports = () => require('a/b.js')();"),
			);
			assert.isUndefined(
				parseGeneratedHook("module.exports = require('../tools/b.js');"),
			);
			assert.isUndefined(parseGeneratedHook("require('a/b.js');\nrun();"));
		});
	});

	describe("getPluginHookStates", () => {
		const getStates = (config?: HooksSettings) =>
			getPluginHookStates(
				fileSystem,
				projectDir,
				findPluginsWithHooks(fileSystem, projectDir, [], { upwards: true }),
				config,
			).map(({ plugin, hook, status }) => [plugin.name, hook.type, status]);

		it("tells apart what runs, what is left out and what nobody decided on", () => {
			write(
				"apps/a/hooks/before-prepare/local.js",
				'module.exports = require("local/hooks/before.js");',
			);

			assert.deepEqual(getStates(), [
				["local", "before-prepare", "hooks-folder"],
				["local", "after-prepare", "undecided"],
				["shared", "before-watch", "undecided"],
			]);
			assert.deepEqual(getStates({ cli: { autoHooks: false } })[0], [
				"local",
				"before-prepare",
				"undecided",
			]);
			assert.deepEqual(
				getStates({ hooks: [{ from: "local", types: ["after-prepare"] }] }),
				[
					["local", "before-prepare", "disabled"],
					["local", "after-prepare", "enabled"],
					["shared", "before-watch", "undecided"],
				],
			);
		});
	});

	describe("findPluginsWithHooks", () => {
		it("only looks above the project when asked to", () => {
			const find = (packaged: any[], options?: any) =>
				findPluginsWithHooks(fileSystem, projectDir, packaged, options).map(
					({ name }) => name,
				);

			assert.deepEqual(find([]), ["local"]);
			assert.deepEqual(find([], { upwards: true }), ["local", "shared"]);
			assert.deepEqual(
				find([{ directory: path.join(root, "node_modules/shared") }]),
				["local", "shared"],
			);
		});
	});

	describe("getPluginHookWarnings", () => {
		const getWarnings = (config?: HooksSettings) =>
			getPluginHookWarnings(fileSystem, projectDir, [], config);

		it("names the hooks nobody decided on in one warning", () => {
			const warnings = getWarnings();

			assert.lengthOf(warnings, 1);
			assert.include(warnings[0], "local: before-prepare, after-prepare");
		});

		it("has nothing to say once the config decides", () => {
			assert.isEmpty(getWarnings({ hooks: [{ from: "local" }] }));
			assert.isEmpty(getWarnings({ hooks: [{ from: "local", types: [] }] }));
		});

		it("names types the plugin doesn't have", () => {
			const [warning] = getWarnings({
				hooks: [{ from: "local", types: ["after-watch"] }],
			});

			assert.include(warning, "local has no after-watch hook");
			assert.include(warning, "before-prepare, after-prepare");
		});

		it("says when a listed plugin has no hooks", () => {
			writePlugin(projectDir, "plain", []);

			assert.include(
				getWarnings({ hooks: [{ from: "local" }, { from: "plain" }] })[0],
				"has no hooks",
			);
		});

		it("doesn't ask about the version check of @nativescript/core", () => {
			write("apps/a/package.json", {
				devDependencies: { "@nativescript/core": "*" },
			});
			writePlugin(projectDir, "@nativescript/core", [
				{ type: "before-checkForChanges", script: "check.js" },
			]);

			assert.isEmpty(getWarnings());
		});
	});

	describe("the lock file", () => {
		it("matches a hook by its script when a type has several", () => {
			const [before, after] = readPluginHooks(
				fileSystem,
				path.join(projectDir, "node_modules/local"),
			).hooks;
			fs.writeFileSync(after.fullPath, "changed");
			const lock = [
				{
					name: "local",
					hooks: [
						{
							type: before.type,
							script: before.script,
							hash: getHookHash(fileSystem, before.fullPath),
						},
					],
				},
			];
			const check = (hook: any) =>
				checkLockedHook(fileSystem, lock, "local", hook);

			assert.equal(check(before), "match");
			assert.equal(check({ ...before, fullPath: after.fullPath }), "changed");
			assert.equal(check({ ...before, script: "other.js" }), "unlisted");
			assert.equal(check(after), "unlisted");
		});

		it("accepts entries without a script", () => {
			const [before] = readPluginHooks(
				fileSystem,
				path.join(projectDir, "node_modules/local"),
			).hooks;
			const hash = getHookHash(fileSystem, before.fullPath);

			assert.equal(
				checkLockedHook(
					fileSystem,
					[{ name: "local", hooks: [{ type: before.type, hash }] }],
					"local",
					before,
				),
				"match",
			);
		});

		it("is undefined without a file, and fails on one that isn't a lock", () => {
			assert.isUndefined(readHooksLock(fileSystem, projectDir));

			write("apps/a/nativescript-lock.json", "{}");
			assert.throws(
				() => readHooksLock(fileSystem, projectDir),
				/Failed to read/,
			);
		});
	});
});
