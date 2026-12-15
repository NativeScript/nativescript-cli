import { assert } from "chai";
import * as path from "path";
import { Yok } from "../../lib/common/yok";
import { TypingsCommand } from "../../lib/commands/typings";
import { createCommandFromDefinition } from "../../lib/common/services/command-definition-adapter";

interface ISpawn {
	command: string;
	args: string[];
	env?: NodeJS.ProcessEnv;
	cwd?: string;
}

const projectDir = path.resolve("/project");
const androidTypings = path.join(projectDir, "typings", "android");
const iosTypings = path.join(projectDir, "typings", "ios");
const moduleOutput = [
	"android-declarations.d.ts",
	"global!a.d.ts",
	"global!platform.d.ts",
	"globals.d.ts",
	"index.d.ts",
	"ns!a.d.ts",
	"ns!platform.d.ts",
];
const generator = path.join(
	projectDir,
	"platforms",
	"android",
	"build-tools",
	"dts-generator.jar",
);

function createCommand(opts: {
	options?: { jar?: string[]; aar?: string[]; format?: string };
	generatorHelp?: string;
	androidOutput?: string[];
	iosModules?: boolean;
}) {
	const spawns: ISpawn[] = [];
	const written: Record<string, string> = {};
	const deleted: string[] = [];
	const androidOutput = opts.androidOutput ?? moduleOutput;
	const warnings: string[] = [];
	const injector = new Yok();
	injector.register("errors", {
		fail: (message: string): never => {
			throw new Error(message);
		},
		failWithHelp: (message: string): never => {
			throw new Error(message);
		},
	});
	injector.register("logger", {
		info: (): void => undefined,
		warn: (message: string): void => {
			warnings.push(message);
		},
		trace: (): void => undefined,
	});
	injector.register("options", { ...opts.options });
	injector.register("projectData", {
		projectDir,
		platformsDir: path.join(projectDir, "platforms"),
		initializeProjectData: (): void => undefined,
	});
	injector.register("mobileHelper", {
		isAndroidPlatform: (p: string) => p.toLowerCase() === "android",
		isiOSPlatform: (p: string) => p.toLowerCase() === "ios",
	});
	injector.register("staticConfig", { cliBinPath: "/cli/bin/ns" });
	injector.register("prompter", {});
	injector.register("fs", {
		exists: (file: string) =>
			file === generator ||
			file.startsWith("/libs/") ||
			androidOutput.some((name) => file === path.join(androidTypings, name)) ||
			(opts.iosModules !== false &&
				file === path.join(iosTypings, "x86_64", "index.d.ts")),
		ensureDirectoryExists: (): void => undefined,
		readDirectory: (dir: string) =>
			dir === androidTypings ? [...androidOutput] : ["arm64", "x86_64"],
		writeFile: (file: string, content: string) => {
			written[file] = content;
		},
		deleteFile: (file: string) => {
			deleted.push(file);
		},
	});
	injector.register("childProcess", {
		spawnFromEvent: async (
			command: string,
			args: string[],
			_event: string,
			options: { env?: NodeJS.ProcessEnv; cwd?: string },
		) => {
			spawns.push({ command, args, env: options?.env, cwd: options?.cwd });
		},
		trySpawnFromCloseEvent: async () => ({
			stdout: opts.generatorHelp ?? "",
			stderr: "",
		}),
	});

	const command = createCommandFromDefinition(
		TypingsCommand.definition,
		<any>injector,
	);
	return { command, spawns, written, deleted, warnings };
}

const entry = path.join(androidTypings, "android.d.ts");

describe("typings command", () => {
	const formatVariables = [
		"NS_TYPESCRIPT_DECLARATIONS_FORMAT",
		"TNS_TYPESCRIPT_DECLARATIONS_FORMAT",
	] as const;
	const savedFormat: Record<string, string | undefined> = {};
	beforeEach(() => {
		for (const name of formatVariables) {
			savedFormat[name] = process.env[name];
			delete process.env[name];
		}
	});
	afterEach(() => {
		for (const name of formatVariables) {
			if (savedFormat[name] === undefined) {
				delete process.env[name];
			} else {
				process.env[name] = savedFormat[name];
			}
		}
	});

	it("builds the project with the typings path set when Android gets no libraries", async () => {
		const { command, spawns, written, warnings } = createCommand({});

		await command.execute(["android"]);

		assert.lengthOf(spawns, 1);
		assert.deepEqual(spawns[0].args, ["/cli/bin/ns", "build", "android"]);
		assert.strictEqual(spawns[0].cwd, projectDir);
		assert.strictEqual(
			spawns[0].env.TNS_TYPESCRIPT_DECLARATIONS_PATH,
			androidTypings,
		);
		assert.strictEqual(
			spawns[0].env.NS_TYPESCRIPT_DECLARATIONS_FORMAT,
			"modules",
		);
		assert.isEmpty(written);
		assert.isEmpty(warnings);
	});

	it("passes --format to the build", async () => {
		const { command, spawns } = createCommand({
			options: { format: "moduleglobalcompat" },
		});

		await command.execute(["android"]);

		assert.strictEqual(
			spawns[0].env.NS_TYPESCRIPT_DECLARATIONS_FORMAT,
			"moduleGlobalCompat",
		);
	});

	it("takes the format from NS_ before TNS_TYPESCRIPT_DECLARATIONS_FORMAT", async () => {
		process.env.TNS_TYPESCRIPT_DECLARATIONS_FORMAT = "global";
		const tnsOnly = createCommand({});
		await tnsOnly.command.execute(["android"]);
		assert.strictEqual(
			tnsOnly.spawns[0].env.NS_TYPESCRIPT_DECLARATIONS_FORMAT,
			"global",
		);

		process.env.NS_TYPESCRIPT_DECLARATIONS_FORMAT = "moduleGlobalCompat";
		const both = createCommand({});
		await both.command.execute(["android"]);
		assert.strictEqual(
			both.spawns[0].env.NS_TYPESCRIPT_DECLARATIONS_FORMAT,
			"moduleGlobalCompat",
		);
	});

	it("prefers --format over the environment", async () => {
		process.env.NS_TYPESCRIPT_DECLARATIONS_FORMAT = "global";
		const { command, spawns } = createCommand({
			options: { format: "modules" },
		});

		await command.execute(["android"]);

		assert.strictEqual(
			spawns[0].env.NS_TYPESCRIPT_DECLARATIONS_FORMAT,
			"modules",
		);
	});

	it("rejects --jar or --aar without a file instead of building the project", async () => {
		for (const options of [{ jar: [] as string[] }, { aar: [] as string[] }]) {
			const { command, spawns } = createCommand({ options });
			await assert.isRejected(
				command.execute(["android"]),
				/needs the path of at least one file/,
			);
			assert.isEmpty(spawns);
		}
	});

	it("rejects an unknown --format", async () => {
		const { command, spawns } = createCommand({
			options: { format: "esm" },
		});

		await assert.isRejected(
			command.execute(["android"]),
			/--format takes modules, global, moduleGlobalCompat, not 'esm'/,
		);
		assert.isEmpty(spawns);
	});

	it("warns that a runtime without per-library output types the platform only", async () => {
		const { command, written, warnings } = createCommand({
			androidOutput: ["android-declarations.d.ts", "android.d.ts"],
		});

		await command.execute(["android"]);

		assert.isEmpty(written);
		assert.lengthOf(warnings, 1);
		assert.match(warnings[0], /platform's typings only/);
	});

	it("rejects a --jar value that is not a file", async () => {
		const { command, spawns } = createCommand({
			options: { jar: ["/libs/a.jar", "android"] },
		});

		await assert.isRejected(
			command.execute(["android"]),
			/'android' was given to --jar or --aar but is not a file/,
		);
		assert.isEmpty(spawns);
	});

	it("asks a generator that supports them for ns:native modules per library", async () => {
		const { command, spawns, written, deleted } = createCommand({
			options: { jar: ["/libs/a.jar", "/libs/b.jar"], aar: ["/libs/c.aar"] },
			generatorHelp: "  --ns-native-modules  ...",
			androidOutput: [
				...moduleOutput,
				"android.d.ts",
				"android!a.d.ts",
				"android!old.d.ts",
			],
		});

		await command.execute(["android"]);

		assert.deepEqual(spawns[0].args, [
			"-jar",
			generator,
			"--input",
			"/libs/a.jar",
			"/libs/b.jar",
			"/libs/c.aar",
			"--output",
			androidTypings,
			"--ns-native-modules",
			"--per-library",
		]);
		assert.isEmpty(written);
		assert.deepEqual(
			deleted.sort(),
			[
				"android!a.d.ts",
				"android!old.d.ts",
				"android.d.ts",
				"global!a.d.ts",
				"global!platform.d.ts",
				"globals.d.ts",
			].map((name) => path.join(androidTypings, name)),
		);
	});

	it("writes the global form per library, with android.d.ts over it, for --format global", async () => {
		const { command, spawns, written, deleted } = createCommand({
			options: { jar: ["/libs/a.jar"], format: "global" },
			generatorHelp: "  --ns-native-modules  ...",
			androidOutput: [
				"android!a.d.ts",
				"android!platform.d.ts",
				"android-declarations.d.ts",
				"global!a.d.ts",
				"globals.d.ts",
				"ns!a.d.ts",
			],
		});

		await command.execute(["android"]);

		assert.deepEqual(spawns[0].args.slice(-3), [
			"--output",
			androidTypings,
			"--per-library",
		]);
		assert.deepEqual(written, {
			[entry]:
				'/// <reference path="./android!a.d.ts" />\n/// <reference path="./android!platform.d.ts" />\n',
		});
		assert.deepEqual(deleted.sort(), [
			path.join(androidTypings, "global!a.d.ts"),
			path.join(androidTypings, "globals.d.ts"),
		]);
	});

	it("points the global form's file names at the modules for --format moduleGlobalCompat", async () => {
		const { command, written } = createCommand({
			options: { jar: ["/libs/a.jar"], format: "moduleGlobalCompat" },
			generatorHelp: "  --ns-native-modules  ...",
		});

		await command.execute(["android"]);

		assert.deepEqual(written, {
			[entry]: '/// <reference path="./globals.d.ts" />\n',
			[path.join(androidTypings, "android!a.d.ts")]:
				'/// <reference path="./global!a.d.ts" />\n',
			[path.join(androidTypings, "android!platform.d.ts")]:
				'/// <reference path="./global!platform.d.ts" />\n',
		});
	});

	it("passes only the legacy options to an older generator", async () => {
		const { command, spawns, written, warnings } = createCommand({
			options: { jar: ["/libs/a.jar"] },
			generatorHelp: "Usage: -input <files> -output <dir>",
		});

		await command.execute(["android"]);

		assert.deepEqual(spawns[0].args, [
			"-jar",
			generator,
			"-input",
			"/libs/a.jar",
			"-output",
			androidTypings,
		]);
		assert.isEmpty(written);
		assert.lengthOf(warnings, 1);
		assert.match(warnings[0], /global form only/);
	});

	it("builds iOS with the format and warns when the runtime ignored it", async () => {
		const { command, spawns, warnings } = createCommand({
			options: { format: "moduleGlobalCompat" },
			iosModules: false,
		});

		await command.execute(["ios"]);

		assert.deepEqual(spawns[0].args, ["/cli/bin/ns", "build", "ios"]);
		assert.strictEqual(
			spawns[0].env.TNS_TYPESCRIPT_DECLARATIONS_PATH,
			iosTypings,
		);
		assert.strictEqual(
			spawns[0].env.NS_TYPESCRIPT_DECLARATIONS_FORMAT,
			"moduleGlobalCompat",
		);
		assert.lengthOf(warnings, 1);
		assert.match(warnings[0], /iOS runtime writes the global form only/);
	});

	it("does not warn when iOS wrote the modules", async () => {
		const { command, warnings } = createCommand({});

		await command.execute(["ios"]);

		assert.isEmpty(warnings);
	});

	it("rejects a platform other than android and ios", async () => {
		const { command } = createCommand({});

		await assert.isRejected(
			command.canExecute(["visionos"]),
			/android and ios, not 'visionos'/,
		);
	});

	it("rejects Gradle dependencies for iOS", async () => {
		const { command, spawns } = createCommand({});

		await assert.isRejected(
			command.execute(["ios", "com.google.code.gson:gson"]),
			/only be given when generating Android typings/,
		);
		assert.isEmpty(spawns);
	});
});
