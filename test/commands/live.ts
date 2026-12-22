import { EventEmitter } from "events";
import * as path from "path";
import { assert } from "chai";
import {
	argsAfterCommand,
	LiveCommand,
	liveCliArgs,
	npxCommand,
} from "../../lib/commands/live";
import { Yok } from "../../lib/common/yok";
import { registerCommand } from "../../lib/common/services/command-definition-adapter";
import { runInInjectionContext } from "../../lib/common/di";

interface Spawned {
	command: string;
	args: string[];
	cwd: string;
	hideArgsInTrace: boolean;
}

interface Exit {
	code: number | null;
	signal?: NodeJS.Signals;
	error?: string;
}

function createTestInjector(
	exit: Exit,
	opts: {
		path?: string;
		pathExists?: boolean;
		existing?: string[];
		whileRunning?: () => void;
	} = {},
) {
	const spawned: Spawned[] = [];
	const sigintListeners: number[] = [];
	const killed: string[] = [];
	const testInjector = new Yok();
	testInjector.register("childProcess", {
		spawn: (
			command: string,
			args: string[],
			options: { cwd: string; hideArgsInTrace: boolean },
		) => {
			const { cwd, hideArgsInTrace } = options;
			spawned.push({ command, args, cwd, hideArgsInTrace });
			sigintListeners.push(process.listenerCount("SIGINT"));
			const child = Object.assign(new EventEmitter(), {
				kill: (signal: string) => killed.push(signal),
			});
			setImmediate(() => {
				opts.whileRunning?.();
				if (exit.error) {
					child.emit("error", new Error(exit.error));
				} else {
					child.emit("close", exit.code, exit.signal ?? null);
				}
			});
			return child;
		},
	});
	testInjector.register("fs", {
		exists: (file: string) =>
			(opts.pathExists !== false && file === path.resolve(opts.path || ".")) ||
			(opts.existing ?? []).includes(file),
	});
	testInjector.register("errors", {
		fail: (message: string) => {
			throw new Error(message);
		},
		failWithHelp: (message: string) => {
			throw new Error(message);
		},
	});
	testInjector.register("options", {
		path: opts.path,
		options: { path: { type: "string", alias: "p" } },
	});
	runInInjectionContext(testInjector, () => registerCommand(LiveCommand));
	return { testInjector, spawned, sigintListeners, killed };
}

async function runLive(
	argv: string[],
	exit: Exit,
	opts: {
		path?: string;
		existing?: string[];
		whileRunning?: () => void;
	} = {},
) {
	process.argv = ["node", "ns", ...argv];
	const injected = createTestInjector(exit, opts);
	await injected.testInjector.resolveCommand("live").execute(argv.slice(1));
	return injected;
}

const npxPrefix = ["--yes", "@nativescript/edge-cli@latest"];

describe("live command", () => {
	const originalArgv = process.argv;

	afterEach(() => {
		process.argv = originalArgv;
		process.exitCode = undefined;
	});

	it("runs the live CLI's `live` through npx with the flags after `live`", async () => {
		const { spawned } = await runLive(["live", "--desktop", "--new"], {
			code: 0,
		});

		assert.deepEqual(spawned, [
			{
				command: process.platform === "win32" ? "npx.cmd" : "npx",
				args: [...npxPrefix, "live", "--desktop", "--new"],
				cwd: process.cwd(),
				hideArgsInTrace: true,
			},
		]);
		assert.isUndefined(process.exitCode);
	});

	it("opts out of analytics, which would send the forwarded flags' values", () => {
		const { testInjector } = createTestInjector({ code: 0 });

		assert.isTrue(testInjector.resolveCommand("live").disableAnalytics);
	});

	it("forwards a subcommand to the live CLI as its command", async () => {
		const { spawned } = await runLive(["live", "samples", "globe"], {
			code: 0,
		});

		assert.deepEqual(spawned[0].args, [...npxPrefix, "samples", "globe"]);
	});

	it("passes on the live CLI's exit code without failing", async () => {
		await runLive(["live", "--ios"], { code: 3 });

		assert.equal(process.exitCode, 3);
	});

	it("treats a child stopped by SIGINT as a clean stop", async () => {
		await runLive(["live", "--desktop"], { code: null, signal: "SIGINT" });

		assert.isUndefined(process.exitCode);
	});

	it("fails when another signal stops the live CLI", async () => {
		await runLive(["live", "--desktop"], { code: null, signal: "SIGTERM" });

		assert.equal(process.exitCode, 143);
	});

	for (const { isTTY, kills } of [
		{ isTTY: true, kills: [] as string[] },
		{ isTTY: undefined, kills: ["SIGINT"] },
	]) {
		it(`${isTTY ? "leaves SIGINT to the terminal" : "passes SIGINT on without a terminal"}`, async () => {
			const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
			Object.defineProperty(process.stdin, "isTTY", {
				value: isTTY,
				configurable: true,
			});
			const before = process.listeners("SIGINT");
			try {
				const { killed } = await runLive(
					["live"],
					{ code: 0 },
					{
						whileRunning: () =>
							process
								.listeners("SIGINT")
								.filter((listener) => !before.includes(listener))
								.forEach((listener) => listener("SIGINT")),
					},
				);
				assert.deepEqual(killed, kills);
			} finally {
				if (original) {
					Object.defineProperty(process.stdin, "isTTY", original);
				} else {
					delete (process.stdin as { isTTY?: boolean }).isTTY;
				}
			}
		});
	}

	it("handles SIGINT only while the live CLI runs", async () => {
		const before = process.listenerCount("SIGINT");
		const { sigintListeners } = await runLive(["live", "--desktop"], {
			code: 0,
		});

		assert.deepEqual(sigintListeners, [before + 1]);
		assert.equal(process.listenerCount("SIGINT"), before);
	});

	it("runs in the --path folder and doesn't forward --path", async () => {
		const dir = path.resolve("some-folder");
		const { spawned } = await runLive(
			["live", "--path", "some-folder", "samples"],
			{ code: 0 },
			{ path: "some-folder" },
		);

		assert.equal(spawned[0].cwd, dir);
		assert.deepEqual(spawned[0].args, [...npxPrefix, "samples"]);
	});

	it("fails without running anything when the --path folder doesn't exist", async () => {
		process.argv = ["node", "ns", "live", "--path", "missing"];
		const { testInjector, spawned } = createTestInjector(
			{ code: 0 },
			{ path: "missing", pathExists: false },
		);

		let error: Error | undefined;
		try {
			await testInjector.resolveCommand("live").execute([]);
		} catch (e) {
			error = e;
		}

		assert.equal(
			error?.message,
			`The folder ${path.resolve("missing")} doesn't exist.`,
		);
		assert.deepEqual(spawned, []);
	});

	it("leaves the forwarded arguments out of the error when npx can't start", async () => {
		let error: Error | undefined;
		try {
			await runLive(["live", "secret", "--token", "secret"], {
				code: null,
				error: "spawn npx ENOENT",
			});
		} catch (e) {
			error = e;
		}

		assert.equal(
			error?.message,
			"Couldn't run npx: spawn npx ENOENT. Check that npm is installed and on your PATH.",
		);
	});

	it("runs npm's npx-cli.js with this Node when it's beside it", async () => {
		const cli = path.join(
			path.dirname(process.execPath),
			"node_modules",
			"npm",
			"bin",
			"npx-cli.js",
		);
		const { spawned } = await runLive(
			["live", "--no-open"],
			{ code: 0 },
			{ existing: [cli] },
		);

		assert.equal(spawned[0].command, process.execPath);
		assert.deepEqual(spawned[0].args, [cli, ...npxPrefix, "live", "--no-open"]);
	});
});

describe("argsAfterCommand", () => {
	const options = {
		path: { type: "string", alias: "p", hasSensitiveValue: true },
		log: { type: "string", hasSensitiveValue: false },
		json: { type: "boolean", hasSensitiveValue: false },
	};

	it("keeps flags and their values exactly as typed", () => {
		assert.deepEqual(
			argsAfterCommand(
				[
					"node",
					"ns",
					"live",
					"--no-open",
					"--token",
					"abc",
					"--from",
					"snow-globe",
					"--analytics",
					"false",
					"--json",
				],
				options,
			),
			[
				"--no-open",
				"--token",
				"abc",
				"--from",
				"snow-globe",
				"--analytics",
				"false",
				"--json",
			],
		);
	});

	it("skips global options before the command, even one whose value is `live`", () => {
		assert.deepEqual(
			argsAfterCommand(
				["node", "ns", "--json", "--path", "live", "live", "--desktop"],
				options,
			),
			["--desktop"],
		);
	});
});

describe("liveCliArgs", () => {
	it("drops every spelling of --path", () => {
		assert.deepEqual(
			liveCliArgs([
				"--path",
				"a",
				"-p",
				"b",
				"--path=c",
				"-p=d",
				"-p/tmp/e",
				"--new",
			]),
			["live", "--new"],
		);
	});

	it("forwards everything after `--` as is", () => {
		assert.deepEqual(liveCliArgs(["samples", "-p", "a", "--", "--path", "b"]), [
			"samples",
			"--",
			"--path",
			"b",
		]);
	});
});

describe("npxCommand", () => {
	it("falls back to npx.cmd on Windows and npx elsewhere", () => {
		assert.deepEqual(
			npxCommand("C:\\node\\node.exe", "win32", () => false),
			["npx.cmd"],
		);
		assert.deepEqual(
			npxCommand("/usr/bin/node", "linux", () => false),
			["npx"],
		);
	});

	it("runs npx-cli.js from beside an npx.cmd on PATH on Windows", () => {
		const existing = [
			"C:\\Users\\me\\AppData\\Roaming\\npm\\npx.cmd",
			"C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\npm\\bin\\npx-cli.js",
		];
		assert.deepEqual(
			npxCommand(
				"C:\\volta\\node.exe",
				"win32",
				(file) => existing.includes(file),
				'C:\\Windows;"C:\\Users\\me\\AppData\\Roaming\\npm"',
			),
			["C:\\volta\\node.exe", existing[1]],
		);
	});

	it("returns an absolute npx-cli.js for a relative PATH entry", () => {
		const cli = path.win32.resolve(
			"tools\\npm\\node_modules\\npm\\bin\\npx-cli.js",
		);
		const existing = ["tools\\npm\\npx.cmd", cli];
		assert.deepEqual(
			npxCommand(
				"C:\\volta\\node.exe",
				"win32",
				(file) => existing.includes(file),
				"tools\\npm",
			),
			["C:\\volta\\node.exe", cli],
		);
	});
});
