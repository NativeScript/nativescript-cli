import type { ChildProcess } from "child_process";
import { constants } from "os";
import * as path from "path";
import { Parser } from "yargs/helpers";
import {
	IChildProcess,
	IDashedOption,
	IDictionary,
	IFileSystem,
} from "../common/declarations";
import { Command } from "../common/define-command";
import { inject } from "../common/di";
import { OptionType } from "../common/enums";
import { IOptions } from "../declarations";

const LIVE_CLI_PACKAGE = "@nativescript/edge-cli";

/**
 * The command line after the `live` token the dispatcher matched, as typed.
 * `run`'s arguments can't be used: yargs has already turned `--no-open` into
 * `open: false` and taken flags' values out of them. Parsing again with the
 * CLI's own option types and stopping at the first positional skips global
 * options before the command (`ns --path live live`) the way yargs did.
 */
export function argsAfterCommand(
	argv: string[],
	options: IDictionary<IDashedOption>,
): string[] {
	const boolean: string[] = [];
	const array: string[] = [];
	const alias: Record<string, string | string[]> = {};
	for (const [name, option] of Object.entries(options)) {
		if (name === "_") {
			continue;
		}
		const dashed = name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
		if (option.type === OptionType.Boolean) {
			boolean.push(dashed);
		} else if (option.type === OptionType.Array) {
			array.push(dashed);
		}
		if (option.alias) {
			alias[dashed] = option.alias;
		}
	}
	const rest = argv.slice(2);
	const tail = Parser(rest, {
		boolean,
		array,
		alias,
		configuration: { "halt-at-non-option": true },
	})._;
	const start = rest.length - tail.length;
	if (rest[start]?.toLowerCase() === "live") {
		return rest.slice(start + 1);
	}
	return rest.slice(rest.indexOf("live") + 1);
}

/**
 * What to run after `npx --yes <live CLI>`. `--path` and `-p` are this CLI's
 * (they set the working directory) and are dropped, since the live CLI would
 * read their value as a search word or a sample name. After `--` they're
 * positionals to yargs too, so everything from there on is forwarded as is.
 * `-p` takes an attached value when a non-word character follows it
 * (`-p/tmp`, `-p=x`), as yargs-parser reads it. A leading word is one
 * of the live CLI's own commands (`samples`, `submit`, `watch`, ...); it
 * prints its help for a word it doesn't know. Anything else is `live`'s flags.
 */
export function liveCliArgs(args: string[]): string[] {
	const forwarded: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			forwarded.push(...args.slice(i));
			break;
		} else if (arg === "--path" || arg === "-p") {
			i++;
		} else if (!arg.startsWith("--path=") && !/^-p\W/.test(arg)) {
			forwarded.push(arg);
		}
	}
	if (forwarded.length && !forwarded[0].startsWith("-")) {
		return forwarded;
	}
	return ["live", ...forwarded];
}

/**
 * How to run npx without a shell, which would parse the arguments again. On
 * Windows npx is npx.cmd, which Node refuses to spawn without one, so npm's
 * npx-cli.js runs on this Node instead: from beside this Node, where Node's
 * installer puts it, or from beside an npx.cmd on PATH, which is where that
 * shim runs it from. The npx.cmd fallback only works on Node releases from
 * before that refusal.
 */
export function npxCommand(
	execPath: string,
	platform: NodeJS.Platform,
	exists: (file: string) => boolean,
	pathEnv = "",
): string[] {
	const paths = platform === "win32" ? path.win32 : path.posix;
	// Absolute, since a PATH entry can be relative and npx runs in the --path folder.
	const npxCli = (dir: string) =>
		paths.resolve(dir, "node_modules", "npm", "bin", "npx-cli.js");
	const dirs = [paths.dirname(execPath)];
	if (platform === "win32") {
		dirs.push(
			...pathEnv
				.split(";")
				.map((dir) => dir.replace(/"/g, ""))
				.filter((dir) => dir && exists(paths.join(dir, "npx.cmd"))),
		);
	}
	const cli = dirs.map(npxCli).find(exists);
	if (cli) {
		return [execPath, cli];
	}
	return [platform === "win32" ? "npx.cmd" : "npx"];
}

export class LiveCommand extends Command({
	name: "live",
	description:
		"Creates a live project on preview.nativescript.org, opens its browser IDE and runs it on your phone or this computer.",
	// The flags and subcommands belong to the live CLI, which gets the raw command line.
	params: "any",
	allowUnknownOptions: true,
	// Options tracking only redacts declared options, and the forwarded ones
	// (e.g. a token) aren't declared here.
	disableAnalytics: true,
}) {
	private $childProcess = inject<IChildProcess>("childProcess");
	private $fs = inject<IFileSystem>("fs");
	private $options = inject<IOptions>("options");

	public async run(): Promise<void> {
		const cwd = path.resolve(this.$options.path || ".");
		if (!this.$fs.exists(cwd)) {
			this.context.fail(`The folder ${cwd} doesn't exist.`, { help: false });
		}
		const args = liveCliArgs(
			argsAfterCommand(process.argv, this.$options.options),
		);
		const [command, ...prefix] = npxCommand(
			process.execPath,
			process.platform,
			(file) => this.$fs.exists(file),
			process.env.PATH,
		);
		// This CLI's own SIGINT handling exits at once. The terminal sends Ctrl+C
		// to the child too, so wait for it to stop (a desktop host shuts down)
		// instead of returning to the prompt while it still runs. `process.on`
		// is overridden for SIGINT; prependListener isn't.
		// Without a terminal the signal may have been sent to this process alone,
		// so pass it on. With one, a second SIGINT could cut the shutdown short.
		let child: ChildProcess | undefined;
		const onSigint = () => {
			if (!process.stdin.isTTY) {
				child?.kill("SIGINT");
			}
		};
		process.prependListener("SIGINT", onSigint);
		let exit: { code: number | null; signal: NodeJS.Signals | null };
		try {
			exit = await new Promise((resolve, reject) => {
				child = this.$childProcess.spawn(
					command,
					[...prefix, "--yes", `${LIVE_CLI_PACKAGE}@latest`, ...args],
					// The forwarded flags can hold a token.
					{ stdio: "inherit", cwd, hideArgsInTrace: true },
				);
				child.on("error", reject);
				child.on(
					"close",
					(code: number | null, signal: NodeJS.Signals | null) =>
						resolve({ code, signal }),
				);
			});
		} catch (err) {
			this.context.fail(
				// No forwarded arguments: they can hold a token, and this message can
				// end up in logs and error reports.
				`Couldn't run npx: ${err.message}. Check that npm is installed and on your PATH.`,
				{ help: false },
			);
		} finally {
			process.removeListener("SIGINT", onSigint);
		}
		// Ctrl+C is a clean stop; any other signal cut the live CLI short. It has
		// printed its own error for a non-zero exit, so only the code is passed on.
		if (exit.signal && exit.signal !== "SIGINT") {
			process.exitCode = 128 + constants.signals[exit.signal];
		} else if (exit.code) {
			process.exitCode = exit.code;
		}
	}
}
