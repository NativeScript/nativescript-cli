import { Hdc } from "../../../lib/common/mobile/harmonyos/hdc";
import * as stubs from "../../stubs";

type Reply = string | ((args: string[]) => string | undefined);

/** Records what `hdc` is asked, without `-t <target>`, and answers with the first match. */
export function fakeHdc(replies: [RegExp, Reply][]) {
	const calls: string[] = [];
	const childProcess = {
		spawnFromEvent: async (_command: string, args: string[]) => {
			const own = args[0] === "-t" ? args.slice(2) : args;
			const line = own.join(" ");
			calls.push(line);
			for (const [pattern, reply] of replies) {
				if (pattern.test(line)) {
					const stdout = typeof reply === "string" ? reply : reply(own);
					if (stdout !== undefined) {
						return { stdout, stderr: "", exitCode: 0 };
					}
				}
			}
			return { stdout: "", stderr: "", exitCode: 0 };
		},
	};
	process.env.HDC = process.execPath;
	return {
		calls,
		childProcess: <any>childProcess,
		hdc: new Hdc(<any>childProcess, new stubs.LoggerStub(), "device-1"),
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
