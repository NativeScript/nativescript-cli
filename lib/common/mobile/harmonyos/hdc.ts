import { ChildProcess } from "child_process";
import { IChildProcess } from "../../declarations";
import { requireDevEco } from "./deveco";

/** `hdc` always exits with 0, failures are only in its output. */
const FAILURE = /^(\[Fail\].*|error: .*)/im;

const TIMEOUT = 60_000;

export class HdcError extends Error {
	constructor(
		message: string,
		public readonly output: string,
	) {
		super(message);
	}
}

export class Hdc {
	constructor(
		private $childProcess: IChildProcess,
		private $logger: ILogger,
		public readonly target?: string,
	) {}

	public for(target: string): Hdc {
		return new Hdc(this.$childProcess, this.$logger, target);
	}

	public async tryRun(args: string[], timeout = TIMEOUT): Promise<string> {
		const result = await this.$childProcess.spawnFromEvent(
			this.executable,
			this.args(args),
			"close",
			{},
			{ throwError: false, timeout },
		);
		const output = `${result.stdout}${result.stderr}`.replace(/\r/g, "");
		this.$logger.trace(`hdc ${args.join(" ")}\n${output}`);
		return output;
	}

	public async run(args: string[], timeout?: number): Promise<string> {
		const output = await this.tryRun(args, timeout);
		const failure = output.match(FAILURE);
		if (failure) {
			throw new HdcError(failure[1].trim(), output);
		}
		return output;
	}

	public shell(command: string): Promise<string> {
		return this.run(["shell", command]);
	}

	public spawn(args: string[]): ChildProcess {
		return this.$childProcess.spawn(this.executable, this.args(args), {
			stdio: ["ignore", "pipe", "ignore"],
		});
	}

	private get executable(): string {
		return process.env.HDC || requireDevEco().hdc;
	}

	private args(args: string[]): string[] {
		return this.target ? ["-t", this.target, ...args] : args;
	}
}

export function quote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}
