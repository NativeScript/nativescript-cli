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
const generator = path.join(
	projectDir,
	"platforms",
	"android",
	"build-tools",
	"dts-generator.jar",
);

function createCommand(opts: {
	options?: { jar?: string[]; aar?: string[] };
	generatorHelp?: string;
	nsNativeOutput?: boolean;
}) {
	const spawns: ISpawn[] = [];
	const written: Record<string, string> = {};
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
			(opts.nsNativeOutput !== false &&
				file === path.join(androidTypings, "globals.d.ts")),
		ensureDirectoryExists: (): void => undefined,
		writeFile: (file: string, content: string) => {
			written[file] = content;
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
	return { command, spawns, written, warnings };
}

describe("typings command", () => {
	it("builds the project with the typings path set when Android gets no libraries", async () => {
		const { command, spawns, written } = createCommand({});

		await command.execute(["android"]);

		assert.lengthOf(spawns, 1);
		assert.deepEqual(spawns[0].args, ["/cli/bin/ns", "build", "android"]);
		assert.strictEqual(spawns[0].cwd, projectDir);
		assert.strictEqual(
			spawns[0].env.TNS_TYPESCRIPT_DECLARATIONS_PATH,
			androidTypings,
		);
		assert.strictEqual(
			written[path.join(androidTypings, "android.d.ts")],
			'/// <reference path="./globals.d.ts" />\n',
		);
	});

	it("warns that a runtime without ns:native output types the platform only", async () => {
		const { command, spawns, written, warnings } = createCommand({
			nsNativeOutput: false,
		});

		await command.execute(["android"]);

		assert.lengthOf(spawns, 1);
		assert.isEmpty(written);
		assert.lengthOf(warnings, 1);
		assert.match(warnings[0], /platform only/);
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
		const { command, spawns } = createCommand({
			options: { jar: ["/libs/a.jar", "/libs/b.jar"], aar: ["/libs/c.aar"] },
			generatorHelp: "  --ns-native-modules  ...",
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
	});

	it("passes only the legacy options to an older generator", async () => {
		const { command, spawns, written } = createCommand({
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
