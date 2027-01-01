import * as net from "net";
import { Sdb } from "../../../lib/common/mobile/tizen/sdb";
import { injector } from "../../../lib/common/yok";
import * as stubs from "../../stubs";

export const SERIAL = "10.0.0.5:26101";

/** Records what `sdb` is asked, without `-s <target>`, and answers with the first match. */
export function fakeSdb(replies: [RegExp, string | (() => string)][]) {
	const calls: string[] = [];
	const childProcess = {
		spawnFromEvent: async (_command: string, args: string[]) => {
			const line = (args[0] === "-s" ? args.slice(2) : args).join(" ");
			calls.push(line);
			const reply = replies.find(([pattern]) => pattern.test(line))?.[1] ?? "";
			return {
				stdout: typeof reply === "string" ? reply : reply(),
				stderr: "",
				exitCode: 0,
			};
		},
	};
	process.env.SDB = process.execPath;
	return {
		calls,
		childProcess: <any>childProcess,
		sdb: new Sdb(<any>childProcess, new stubs.LoggerStub(), SERIAL),
	};
}

/** Speaks the protocol of a debug build, like `tizen/host/src/dev.rs` of the runtime. */
export async function fakeApp(key: () => string, output: string[] = []) {
	const files = new Map<string, string>();
	const commands: string[] = [];
	const server = net.createServer((socket) => {
		let data = Buffer.alloc(0);
		let known = false;
		const line = () => {
			const end = data.indexOf("\n");
			if (end < 0) {
				return undefined;
			}
			const text = data.subarray(0, end).toString();
			data = data.subarray(end + 1);
			return text;
		};
		socket.on("error", () => {});
		socket.on("data", (chunk) => {
			data = Buffer.concat([data, chunk as Buffer]);
			while (true) {
				const before = data;
				const command = line();
				if (command === undefined) {
					return;
				}
				if (!known) {
					known = command === key();
					socket.write(known ? "ok\n" : "failed another build\n");
					continue;
				}
				const [, name, size, file] =
					command.match(/^(\w+)(?: (\d+))? ?(.*)$/) ?? [];
				if (name === "put") {
					if (data.length < Number(size)) {
						data = before;
						return;
					}
					files.set(file, data.subarray(0, Number(size)).toString());
					data = data.subarray(Number(size));
				}
				if (name === "clear") {
					[...files.keys()]
						.filter((f) => f.startsWith("app/"))
						.forEach((f) => files.delete(f));
				}
				if (name === "delete") {
					files.delete(file);
				}
				commands.push(command);
				if (name === "get") {
					const content = files.get(file);
					socket.write(
						content === undefined
							? "failed no such file\n"
							: `ok ${Buffer.byteLength(content)}\n${content}`,
					);
					continue;
				}
				if (name === "logs") {
					socket.end(output.map((l) => `${l}\n`).join(""));
					return;
				}
				socket.write(file === "denied" ? "failed read-only\n" : "ok\n");
			}
		});
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const { port } = server.address() as net.AddressInfo;
	return {
		files,
		commands,
		forward: `${SERIAL} \ttcp:${port} \ttcp:18271\n`,
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

/** The CLI's profile folder, where the key is, and its options. */
export function withProfileDir(dir: string): () => void {
	const resolve = injector.resolve;
	injector.resolve = <any>(
		((name: string, ...rest: any[]) =>
			name === "settingsService"
				? { getProfileDir: () => dir }
				: name === "options"
					? {}
					: resolve.call(injector, name, ...rest))
	);
	return () => {
		injector.resolve = resolve;
	};
}

export async function failure(action: Promise<unknown>): Promise<string> {
	try {
		await action;
	} catch (e) {
		return (e as Error).message;
	}
	throw new Error("It didn't fail.");
}
