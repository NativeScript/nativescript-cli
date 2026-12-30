import * as fs from "fs";
import * as path from "path";
import { assert, expect } from "chai";
import { Yok } from "../../../yok";
import { IInjector } from "../../../definitions/yok";
import {
	ErrorsStub,
	LoggerStub,
	PerformanceService,
	ProjectConfigServiceStub,
	ProjectHelperStub,
	writePluginWithHooks,
} from "../../../../../test/stubs";
import * as FileSystemLib from "../../../file-system";
import * as ChildProcessLib from "../../../child-process";
import { IHooksService } from "../../../declarations";
import { HooksService } from "../../../services/hooks-service";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";

function createTestInjector(opts?: { projectDir?: string }): IInjector {
	const testInjector = new Yok();
	testInjector.register("fs", FileSystemLib.FileSystem);
	testInjector.register("childProcess", ChildProcessLib.ChildProcess);
	testInjector.register("injector", testInjector);
	testInjector.register("config", {});
	testInjector.register("logger", LoggerStub);
	testInjector.register("errors", ErrorsStub);
	testInjector.register("options", { hooks: true });
	testInjector.register("staticConfig", {
		CLIENT_NAME: "tns",
		VERSION: "1.0.0",
	});
	testInjector.register("projectConfigService", ProjectConfigServiceStub);
	testInjector.register(
		"projectHelper",
		new ProjectHelperStub("", opts && opts.projectDir),
	);
	testInjector.register("performanceService", PerformanceService);
	testInjector.register("hooksService", HooksService);

	return testInjector;
}

describe("hooks-service", () => {
	let service: IHooksService;

	it("should run hooks from hooks folder", async () => {
		const projectName = "projectDirectory";
		const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

		const testInjector = createTestInjector({ projectDir: projectPath });

		const script = [
			`module.exports = function ($logger, hookArgs) {`,
			`	return new Promise(function (resolve, reject) {`,
			`		$logger.info("after-prepare hook is running");`,
			`		resolve();`,
			`	});`,
			`};`,
		].join("\n");

		fs.mkdirSync(path.join(projectPath, "hooks"));
		fs.mkdirSync(path.join(projectPath, "hooks/after-prepare"));
		fs.writeFileSync(
			path.join(projectPath, "hooks/after-prepare/hook.js"),
			script,
		);

		service = testInjector.resolve("$hooksService");

		await service.executeAfterHooks("prepare", { hookArgs: {} });

		assert.equal(
			testInjector.resolve("$logger").output,
			"after-prepare hook is running\n",
		);
	});

	it("should run custom hooks from nativescript config", async () => {
		const projectName = "projectDirectory";
		const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

		const testInjector = createTestInjector({ projectDir: projectPath });

		const script = [
			`module.exports = function ($logger, hookArgs) {`,
			`	return new Promise(function (resolve, reject) {`,
			`		$logger.info("custom hook is running");`,
			`		resolve();`,
			`	});`,
			`};`,
		].join("\n");

		fs.mkdirSync(path.join(projectPath, "scripts"));
		fs.writeFileSync(path.join(projectPath, "scripts/custom-hook.js"), script);

		testInjector.register(
			"projectConfigService",
			ProjectConfigServiceStub.initWithConfig({
				hooks: [{ type: "before-prepare", script: "scripts/custom-hook.js" }],
			}),
		);

		service = testInjector.resolve("$hooksService");

		await service.executeBeforeHooks("prepare", { hookArgs: {} });

		assert.equal(
			testInjector.resolve("$logger").output,
			"custom hook is running\n",
		);
	});

	it("skip when missing hook args", async () => {
		const projectName = "projectDirectory";
		const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

		const testInjector = createTestInjector({ projectDir: projectPath });

		const script = [
			`module.exports = function ($logger, $projectData, hookArgs) {`,
			`	return new Promise(function (resolve, reject) {`,
			`		$logger.info("after-prepare hook is running");`,
			`		resolve();`,
			`	});`,
			`};`,
		].join("\n");

		fs.mkdirSync(path.join(projectPath, "hooks"));
		fs.mkdirSync(path.join(projectPath, "hooks/after-prepare"));
		fs.writeFileSync(
			path.join(projectPath, "hooks/after-prepare/hook.js"),
			script,
		);

		service = testInjector.resolve("$hooksService");

		await service.executeAfterHooks("prepare", { hookArgs: {} });

		expect(testInjector.resolve("$logger").warnOutput).to.have.string(
			"invalid arguments",
			"$projectData should be missing",
		);
	});

	it("should run hooks using syntax newer than ES2017", async () => {
		const projectName = "projectDirectory";
		const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

		const testInjector = createTestInjector({ projectDir: projectPath });

		const script = [
			`class Message {`,
			`	text = "after-prepare hook is running";`,
			`}`,
			`module.exports = function ($logger, hookArgs) {`,
			`	const message = new Message();`,
			`	$logger.info(message?.text ?? "fallback");`,
			`};`,
		].join("\n");

		fs.mkdirSync(path.join(projectPath, "hooks"));
		fs.mkdirSync(path.join(projectPath, "hooks/after-prepare"));
		fs.writeFileSync(
			path.join(projectPath, "hooks/after-prepare/hook.js"),
			script,
		);

		service = testInjector.resolve("$hooksService");

		await service.executeAfterHooks("prepare", { hookArgs: {} });

		assert.equal(
			testInjector.resolve("$logger").output,
			"after-prepare hook is running\n",
		);
	});

	it("should run hooks transpiled from a default export", async () => {
		const projectName = "projectDirectory";
		const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

		const testInjector = createTestInjector({ projectDir: projectPath });

		const script = [
			`"use strict";`,
			`Object.defineProperty(exports, "__esModule", { value: true });`,
			`exports.default = function ($logger, hookArgs) {`,
			`	$logger.info("after-prepare hook is running");`,
			`};`,
		].join("\n");

		fs.mkdirSync(path.join(projectPath, "hooks"));
		fs.mkdirSync(path.join(projectPath, "hooks/after-prepare"));
		fs.writeFileSync(
			path.join(projectPath, "hooks/after-prepare/hook.js"),
			script,
		);

		service = testInjector.resolve("$hooksService");

		await service.executeAfterHooks("prepare", { hookArgs: {} });

		assert.equal(
			testInjector.resolve("$logger").output,
			"after-prepare hook is running\n",
		);
	});

	it("should not run in-process hooks that do not export a function", async () => {
		const projectName = "projectDirectory";
		const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

		const testInjector = createTestInjector({ projectDir: projectPath });

		const script = [`module.exports = { name: "not-a-hook" };`].join("\n");

		fs.mkdirSync(path.join(projectPath, "hooks"));
		fs.mkdirSync(path.join(projectPath, "hooks/after-prepare"));
		fs.writeFileSync(
			path.join(projectPath, "hooks/after-prepare/hook.js"),
			script,
		);

		service = testInjector.resolve("$hooksService");

		await service.executeAfterHooks("prepare", { hookArgs: {} });

		expect(testInjector.resolve("$logger").warnOutput).to.have.string(
			"does not export a function",
		);
	});

	describe("in-process detection", () => {
		const shouldExecuteInProcess = (source: string): boolean => {
			const testInjector = createTestInjector();
			const hooksService = testInjector.resolve("$hooksService");
			return (<any>hooksService).shouldExecuteInProcess(source);
		};

		it("detects module.exports assignments alongside modern syntax", () => {
			assert.isTrue(
				shouldExecuteInProcess(
					[
						`class Message { text = "hi"; }`,
						`module.exports = function ($logger) {`,
						`	$logger.info(new Message()?.text ?? "fallback");`,
						`};`,
					].join("\n"),
				),
			);
		});

		it("detects exports.default assignments", () => {
			assert.isTrue(
				shouldExecuteInProcess(
					[
						`"use strict";`,
						`Object.defineProperty(exports, "__esModule", { value: true });`,
						`exports.default = function ($logger) {};`,
					].join("\n"),
				),
			);
		});

		it("ignores scripts without an export assignment", () => {
			assert.isFalse(
				shouldExecuteInProcess(
					[
						`var fs = require("fs");`,
						`fs.writeFileSync("test.txt", "test");`,
					].join("\n"),
				),
			);
		});

		it("ignores nested and unrelated assignments", () => {
			assert.isFalse(
				shouldExecuteInProcess(
					[
						`function register() {`,
						`	module.exports = function () {};`,
						`}`,
						`exports.named = function () {};`,
						`module.other = function () {};`,
					].join("\n"),
				),
			);
		});

		it("does not throw on unparseable sources", () => {
			assert.isFalse(shouldExecuteInProcess(`}{ this is not ((javascript`));
			assert.isFalse(shouldExecuteInProcess(<any>null));
		});
	});

	it("should run non-hook files", async () => {
		const projectName = "projectDirectory";
		const projectPath = mkdtempSync(path.join(tmpdir(), `${projectName}-`));

		const testInjector = createTestInjector({ projectDir: projectPath });

		const script = [
			`var fs = require("fs");`,
			`var path = require("path");`,
			`fs.writeFileSync(path.join(__dirname, "../../js-test.txt"), "test");`,
		].join("\n");

		fs.mkdirSync(path.join(projectPath, "hooks"));
		fs.mkdirSync(path.join(projectPath, "hooks/after-prepare"));
		fs.writeFileSync(
			path.join(projectPath, "hooks/after-prepare/script.js"),
			script,
		);

		service = testInjector.resolve("$hooksService");

		await service.executeAfterHooks("prepare", { hookArgs: {} });

		assert(
			fs.existsSync(path.join(projectPath, "js-test.txt")),
			"javascript file did not run",
		);
	});

	describe("plugin hooks from the config", () => {
		const type = "before-prepare";
		const log = (message: string) =>
			`module.exports = function ($logger) { $logger.info("${message}"); };`;
		let projectDir: string;
		let pluginDir: string;

		const writeFolderHook = (name: string, source: string) => {
			const directory = path.join(projectDir, "hooks", type);
			fs.mkdirSync(directory, { recursive: true });
			fs.writeFileSync(path.join(directory, name), source);
		};
		const create = (config: any) => {
			const testInjector = createTestInjector({ projectDir });
			testInjector.register(
				"projectConfigService",
				ProjectConfigServiceStub.initWithConfig(config),
			);
			const hooksService: IHooksService = testInjector.resolve("hooksService");
			const logger: LoggerStub = testInjector.resolve("logger");
			return {
				logger,
				run: async () => {
					await hooksService.executeBeforeHooks("prepare", { hookArgs: {} });
					return logger.output.split("\n").filter(Boolean);
				},
			};
		};
		const run = (config: any) => create(config).run();

		beforeEach(() => {
			projectDir = fs.realpathSync(
				mkdtempSync(path.join(tmpdir(), "ns-plugin-hooks-")),
			);
			pluginDir = writePluginWithHooks(
				projectDir,
				"plugin",
				[
					{ type, script: "before.js", inject: true },
					{ type: "after-prepare", script: "after.js", inject: true },
				],
				log("plugin"),
			);
		});

		afterEach(() => fs.rmSync(projectDir, { recursive: true, force: true }));

		it("runs the entries in order, after the hooks folder", async () => {
			writeFolderHook("own.js", log("folder"));
			fs.writeFileSync(path.join(projectDir, "own.js"), log("script"));

			assert.deepEqual(
				await run({
					hooks: [{ from: "plugin" }, { type, script: "own.js" }],
				}),
				["folder", "plugin", "script"],
			);
		});

		it("only runs the listed types", async () => {
			assert.isEmpty(
				await run({ hooks: [{ from: "plugin", types: ["after-prepare"] }] }),
			);
		});

		it("lets the entry decide on the file of the plugin in the hooks folder", async () => {
			writeFolderHook(
				"plugin.js",
				'module.exports = require("plugin/before.js");',
			);

			assert.deepEqual(await run({}), ["plugin"]);
			assert.deepEqual(await run({ hooks: [{ from: "plugin" }] }), ["plugin"]);
			assert.isEmpty(await run({ hooks: [{ from: "plugin", types: [] }] }));
		});

		it("lets the entry decide on files for scripts the plugin no longer publishes", async () => {
			fs.writeFileSync(path.join(pluginDir, "old.js"), log("old"));
			writeFolderHook(
				"plugin.js",
				'module.exports = require("plugin/old.js");',
			);

			assert.deepEqual(await run({}), ["old"]);
			assert.isEmpty(await run({ hooks: [{ from: "plugin", types: [] }] }));
		});

		it("runs an entry that merged configs share once, where it is last", async () => {
			fs.writeFileSync(path.join(projectDir, "own.js"), log("script"));
			const shared = { from: "plugin" };

			assert.deepEqual(
				await run({ hooks: [shared, { type, script: "own.js" }, shared] }),
				["script", "plugin"],
			);
		});

		it("ignores the hooks folder with autoHooks: false, and names the project's own files once", async () => {
			writeFolderHook("own.js", log("folder"));
			writeFolderHook(
				"plugin.js",
				'module.exports = require("plugin/before.js");',
			);
			const { logger, run } = create({ cli: { autoHooks: false } });

			await run();
			assert.isEmpty(await run());

			assert.lengthOf(logger.warnOutput.match(/will NOT be executed/g), 1);
			assert.include(logger.warnOutput, "own.js");
			assert.notInclude(logger.warnOutput, "plugin.js");
		});

		it("runs a script without inject as a child process", async () => {
			writePluginWithHooks(
				projectDir,
				"spawned",
				[{ type, script: "write.js" }],
				`require("fs").writeFileSync("ran.txt", String(process.pid));
				module.exports = () => { throw new Error("called"); };`,
			);

			await run({ hooks: [{ from: "spawned" }] });

			assert.notEqual(
				fs.readFileSync(path.join(projectDir, "ran.txt"), "utf8"),
				String(process.pid),
			);
		});

		it("runs without a listed plugin that isn't installed yet", async () => {
			assert.deepEqual(
				await run({ hooks: [{ from: "gone" }, { from: "plugin" }] }),
				["plugin"],
			);
		});

		it("fails when the plugin doesn't have the script", async () => {
			fs.rmSync(path.join(pluginDir, "before.js"));

			await expectRejection(
				run({ hooks: [{ from: "plugin" }] }),
				"has no script at before.js",
			);
		});

		it("doesn't run a script that changed since it was locked", async () => {
			const lock = (plugins: any[]) =>
				fs.writeFileSync(
					path.join(projectDir, "nativescript-lock.json"),
					JSON.stringify(plugins),
				);

			for (const script of ["before.js", "renamed.js"]) {
				lock([{ name: "plugin", hooks: [{ type, script, hash: "other" }] }]);
				const changed = create({ hooks: [{ from: "plugin" }] });
				await expectRejection(changed.run(), "is not the one in");
				assert.isEmpty(changed.logger.output);
			}

			lock([]);
			const unlisted = create({ hooks: [{ from: "plugin" }] });
			assert.deepEqual(await unlisted.run(), ["plugin"]);
			assert.include(unlisted.logger.warnOutput, "ns hooks lock");
		});
	});
});

async function expectRejection(
	promise: Promise<unknown>,
	message: string,
): Promise<void> {
	const error = await promise.then(
		(): void => undefined,
		(err) => err,
	);
	assert.include(error?.message, message);
}
