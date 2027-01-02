import * as net from "net";
import { IChildProcess } from "../../declarations";
import { requireTizenStudio } from "./tizen-studio";

const TIMEOUT = 30_000;

/** What `app_launcher` calls the commands of Samsung TVs. */
const APP_LAUNCHER_OPTIONS = { applist: "-l", execute: "-s", kill: "-k" };

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as net.AddressInfo;
			server.close(() => resolve(port));
		});
	});
}

/** Most commands exit with 0 when they fail, so callers look at the output. */
export class Sdb {
	/** Samsung TVs have none. */
	public hasShell = false;

	constructor(
		private $childProcess: IChildProcess,
		private $logger: ILogger,
		public readonly target?: string,
	) {}

	public for(target: string): Sdb {
		return new Sdb(this.$childProcess, this.$logger, target);
	}

	public async run(args: string[], timeout = TIMEOUT): Promise<string> {
		const result = await this.$childProcess.spawnFromEvent(
			process.env.SDB || requireTizenStudio().sdb,
			this.target ? ["-s", this.target, ...args] : args,
			"close",
			{},
			{ throwError: false, timeout },
		);
		const output = `${result.stdout}${result.stderr}`
			.replace(/\r/g, "")
			.replace(/^WARNING: Your data are to be sent .*\n?/gm, "");
		this.$logger.trace(`sdb ${args.join(" ")}\n${output}`);
		return output;
	}

	public command(
		name: keyof typeof APP_LAUNCHER_OPTIONS,
		...args: string[]
	): Promise<string> {
		const command = this.hasShell
			? ["app_launcher", APP_LAUNCHER_OPTIONS[name]]
			: ["0", name];
		return this.run(["shell", ...command, ...args]);
	}

	/** The local port that reaches `remote` of the device's own address. */
	public async forward(remote: number): Promise<number> {
		const existing = (await this.run(["forward", "--list"]))
			.split("\n")
			.map((line) => line.trim().split(/\s+/))
			.find(
				([serial, , to]) => serial === this.target && to === `tcp:${remote}`,
			);
		if (existing) {
			return parseInt(existing[1].slice("tcp:".length), 10);
		}
		const local = await freePort();
		const output = await this.run(["forward", `tcp:${local}`, `tcp:${remote}`]);
		if (/error/i.test(output)) {
			throw new Error(output.trim());
		}
		return local;
	}
}
