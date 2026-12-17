import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
	CONFIG_ENV_VARIABLE,
	CONFIG_NAME_VARIABLE,
	loadConfig,
	mergeConfig,
} from "../lib/nativescript-config";

describe("nativescript-config", () => {
	describe("mergeConfig", () => {
		it("merges objects deeply and concatenates arrays", () => {
			assert.deepStrictEqual(
				mergeConfig<any>(
					{ id: "a", android: { v8Flags: "--a", flags: ["x"] }, ios: {} },
					{ android: { flags: ["y"], codeCache: true }, id: undefined },
				),
				{
					id: "a",
					android: { v8Flags: "--a", flags: ["x", "y"], codeCache: true },
					ios: {},
				},
			);
		});

		it("does not change its arguments", () => {
			const defaults = { android: { v8Flags: "--a" } };
			mergeConfig<any>(defaults, { android: { v8Flags: "--b" } });

			assert.deepStrictEqual(defaults, { android: { v8Flags: "--a" } });
		});

		it("refuses callbacks", () => {
			assert.throws(
				() => mergeConfig<any>({}, (() => ({})) as any),
				/not callbacks/,
			);
		});
	});

	describe("loadConfig", () => {
		let projectDir: string;

		let savedConfigName: string;

		beforeEach(() => {
			projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-load-config-"));
			savedConfigName = process.env[CONFIG_NAME_VARIABLE];
			delete process.env[CONFIG_NAME_VARIABLE];
		});

		afterEach(() => {
			fs.rmSync(projectDir, { recursive: true, force: true });
			delete process.env[CONFIG_ENV_VARIABLE];
			if (savedConfigName === undefined) {
				delete process.env[CONFIG_NAME_VARIABLE];
			} else {
				process.env[CONFIG_NAME_VARIABLE] = savedConfigName;
			}
		});

		const writeConfig = (content: string) =>
			fs.writeFileSync(
				path.join(projectDir, "nativescript.config.ts"),
				content,
			);

		it("composes a config a package in the project ships", () => {
			const pluginDir = path.join(projectDir, "node_modules", "some-plugin");
			fs.mkdirSync(pluginDir, { recursive: true });
			fs.writeFileSync(
				path.join(pluginDir, "package.json"),
				JSON.stringify({ name: "some-plugin", main: "index.js" }),
			);
			fs.writeFileSync(
				path.join(pluginDir, "index.js"),
				`const { defineConfig } = require("nativescript");
module.exports.pluginConfig = (env) => ({
	android: { v8Flags: env.platform === "android" ? "--plugin" : "--none" },
	defined: typeof defineConfig,
});`,
			);
			writeConfig(`import { defineConfig, mergeConfig } from 'nativescript';
import { pluginConfig } from 'some-plugin';

export default defineConfig((env) =>
  mergeConfig({ id: 'io.test.app', release: env.release }, pluginConfig(env)),
);`);

			assert.deepStrictEqual(
				loadConfig({
					projectDir,
					env: { command: "run", platform: "android", release: true },
				}),
				{
					id: "io.test.app",
					release: true,
					android: { v8Flags: "--plugin" },
					defined: "function",
				} as any,
			);
		});

		it("calls the callback with the invocation that started the process", () => {
			process.env[CONFIG_ENV_VARIABLE] = JSON.stringify({
				command: "build",
				platform: "ios",
				release: true,
				env: { a: 1 },
			});
			writeConfig(`import { defineConfig } from 'nativescript';
export default defineConfig((env) => ({ env }));`);

			assert.deepStrictEqual(
				loadConfig({ projectDir, env: { release: false } }) as any,
				{
					env: {
						command: "build",
						platform: "ios",
						release: false,
						env: { a: 1 },
						projectDir,
					},
				},
			);
		});

		it("gives files required inside the callback the running CLI's helpers", () => {
			const cliDir = path.join(projectDir, "node_modules", "nativescript");
			fs.mkdirSync(cliDir, { recursive: true });
			fs.writeFileSync(
				path.join(cliDir, "index.js"),
				`throw new Error("loaded a second CLI");`,
			);
			fs.writeFileSync(
				path.join(projectDir, "fragment.js"),
				`const { defineConfig } = require("nativescript");
module.exports = defineConfig({ id: "io.test.fragment" });`,
			);
			writeConfig(`import { defineConfig } from 'nativescript';
export default defineConfig(() => require('./fragment'));`);

			assert.deepStrictEqual(loadConfig({ projectDir }), {
				id: "io.test.fragment",
			});
		});

		it("reads the config NATIVESCRIPT_CONFIG_NAME names", () => {
			writeConfig(`export default { id: 'io.test.default' };`);
			fs.writeFileSync(
				path.join(projectDir, "alt.ts"),
				`export default { id: 'io.test.alt' };`,
			);
			const idFor = (name: string) => {
				process.env[CONFIG_NAME_VARIABLE] = name;
				return loadConfig({ projectDir }).id;
			};

			assert.equal(idFor("alt"), "io.test.alt");
			assert.equal(idFor("alt.ts"), "io.test.alt");
			assert.equal(idFor(path.join(projectDir, "alt")), "io.test.alt");
			assert.equal(idFor("missing"), "io.test.default");
			assert.equal(idFor("false"), "io.test.default");
		});

		it("refuses a callback returning a promise", () => {
			writeConfig(`export default async () => ({ id: 'io.test.app' });`);

			assert.throws(() => loadConfig({ projectDir }), /synchronously/);
		});

		it("returns undefined without a config", () => {
			assert.isUndefined(loadConfig({ projectDir }));
		});
	});
});
