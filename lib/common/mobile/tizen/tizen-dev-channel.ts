import * as crypto from "crypto";
import * as fs from "fs";
import * as net from "net";
import * as path from "path";
import { ISettingsService } from "../../declarations";
import { sleep } from "../../helpers";
import { injector } from "../../yok";
import { Sdb } from "./sdb";

/** The port of the development server in debug builds, see `tizen/host/src/dev.rs` of the runtime. */
const PORT = 18271;
const REPLY_TIMEOUT = 15_000;

/** The app isn't running, or not listening yet. */
export class NotRunningError extends Error {}

/** The secret that lets only this computer connect to the debug builds it installs. */
export function devKey(): string {
	const file = path.join(
		injector.resolve<ISettingsService>("settingsService").getProfileDir(),
		"tizen-dev-key",
	);
	if (!fs.existsSync(file)) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, crypto.randomBytes(16).toString("hex"), {
			mode: 0o600,
		});
	}
	return fs.readFileSync(file, "utf8").trim();
}

export class DevConnection {
	private received = Buffer.alloc(0);
	private closed = false;
	private wake: () => void = () => {};

	constructor(private socket: net.Socket) {
		socket.on("data", (chunk: Buffer) => {
			this.received = Buffer.concat([this.received, chunk]);
			this.wake();
		});
		socket.on("error", () => {});
		socket.on("close", () => {
			this.closed = true;
			this.wake();
		});
	}

	/** Returns what follows `ok` in the answer. */
	public async send(command: string, content?: Buffer): Promise<string> {
		this.socket.write(`${command}\n`);
		if (content) {
			this.socket.write(content);
		}
		const reply = await this.line(REPLY_TIMEOUT);
		if (reply === undefined) {
			throw new NotRunningError("The app closed the connection.");
		}
		const [, result, rest] = reply.match(/^(\w+) ?(.*)$/) ?? [];
		if (result !== "ok") {
			throw new Error(`${command.split(" ")[0]}: ${rest ?? reply}`);
		}
		return rest;
	}

	public async get(file: string): Promise<Buffer> {
		const size = parseInt(await this.send(`get ${file}`), 10);
		const content = await this.take(
			() => (this.received.length >= size ? size : undefined),
			REPLY_TIMEOUT,
		);
		if (!content) {
			throw new NotRunningError("The app closed the connection.");
		}
		return content;
	}

	/** Calls `onLine` with the app's output until it ends. */
	public async follow(onLine: (line: string) => void): Promise<void> {
		this.socket.write("logs\n");
		let line: string | undefined;
		while ((line = await this.line()) !== undefined) {
			onLine(line);
		}
	}

	public close(): void {
		this.socket.destroy();
	}

	private async line(timeout?: number): Promise<string | undefined> {
		const line = await this.take(() => {
			const end = this.received.indexOf("\n");
			return end < 0 ? undefined : end + 1;
		}, timeout);
		return line?.subarray(0, -1).toString("utf8");
	}

	/** Reads until `length` returns how many bytes to take. */
	private async take(
		length: () => number | undefined,
		timeout?: number,
	): Promise<Buffer | undefined> {
		const timer = timeout && setTimeout(() => this.close(), timeout);
		try {
			let size: number | undefined;
			while ((size = length()) === undefined) {
				if (this.closed) {
					return undefined;
				}
				await new Promise<void>((resolve) => (this.wake = resolve));
			}
			const taken = this.received.subarray(0, size);
			this.received = this.received.subarray(size);
			return taken;
		} finally {
			clearTimeout(timer || undefined);
		}
	}
}

export class TizenDevChannel {
	constructor(private sdb: Sdb) {}

	public async connect(): Promise<DevConnection> {
		const port = await this.sdb.forward(PORT);
		const socket = net.connect({ host: "127.0.0.1", port });
		const connection = new DevConnection(socket);
		try {
			await connection.send(devKey());
			return connection;
		} catch (e) {
			connection.close();
			if (e instanceof NotRunningError) {
				throw e;
			}
			throw new Error(
				"The running app is a release build, or another computer installed it. Uninstall it from the TV.",
			);
		}
	}

	/** Waits for an app that is starting. */
	public async connectWithin(timeout: number): Promise<DevConnection> {
		const deadline = Date.now() + timeout;
		while (true) {
			try {
				return await this.connect();
			} catch (e) {
				if (!(e instanceof NotRunningError) || Date.now() > deadline) {
					throw e;
				}
				await sleep(200);
			}
		}
	}
}
