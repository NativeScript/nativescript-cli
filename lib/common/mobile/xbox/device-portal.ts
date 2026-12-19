import * as fs from "fs";
import * as https from "https";
import * as path from "path";
import * as crypto from "crypto";

/**
 * A console in Dev Mode, reached over Windows Device Portal (HTTPS, port 11443 by default).
 * Set by the environment so no address or password is ever typed into a terminal:
 *   NS_XBOX_HOST      address (host or host:port)
 *   NS_XBOX_USER      Device Portal user name (Dev Home → Remote Access Settings)
 *   NS_XBOX_PASSWORD  its password
 */
export interface IXboxConnection {
	host: string;
	port: number;
	user?: string;
	password?: string;
}

export function xboxConnectionFromEnv(
	env: NodeJS.ProcessEnv = process.env,
): IXboxConnection | null {
	const address = env.NS_XBOX_HOST?.trim();
	if (!address) {
		return null;
	}
	const [host, port] = address.replace(/^https?:\/\//, "").split(":");
	return {
		host,
		port: parseInt(port, 10) || 11443,
		user: env.NS_XBOX_USER,
		password: env.NS_XBOX_PASSWORD,
	};
}

export interface IXboxPackage {
	PackageFullName: string;
	PackageFamilyName: string;
	PackageRelativeId: string;
	Name: string;
	Version?: { Major: number; Minor: number; Build: number; Revision: number };
}

const b64 = (value: string) => Buffer.from(value, "utf8").toString("base64");

/**
 * The Device Portal REST calls `ns run xbox` needs: loose-folder upload and registration,
 * launching and stopping, and reading the app's LocalState (its console log).
 * The console serves a self-signed certificate, so it is not verified; requests only go to the
 * address configured in NS_XBOX_HOST.
 */
export class DevicePortal {
	private cookies: Record<string, string> = {};
	private agent = new https.Agent({
		rejectUnauthorized: false,
		keepAlive: true,
		maxSockets: 4,
	});

	constructor(public readonly connection: IXboxConnection) {}

	public async machineName(): Promise<string> {
		const res = await this.json<{ ComputerName: string }>(
			"GET",
			"/api/os/machinename",
		);
		return res.ComputerName;
	}

	public async osInfo(): Promise<{ OsVersion: string; Platform?: string }> {
		return this.json("GET", "/api/os/info");
	}

	public async packages(): Promise<IXboxPackage[]> {
		const res = await this.json<{ InstalledPackages: IXboxPackage[] }>(
			"GET",
			"/api/app/packagemanager/packages",
		);
		return res.InstalledPackages ?? [];
	}

	/** The installed package whose identity name is `appId`. */
	public async packageFor(appId: string): Promise<IXboxPackage | null> {
		return (
			(await this.packages()).find(
				(p) => p.PackageFullName.split("_")[0] === appId,
			) ?? null
		);
	}

	/** Writes one file under D:\DevelopmentFiles (`devicePath` like `LooseApps\id\app`). */
	public async uploadFile(
		localFile: string,
		deviceDir: string,
		fileName = path.basename(localFile),
	): Promise<void> {
		const boundary = `----nsxbox${crypto.randomBytes(8).toString("hex")}`;
		const head = Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
		);
		const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
		const body = Buffer.concat([head, fs.readFileSync(localFile), tail]);
		const query = `knownfolderid=DevelopmentFiles&packagefullname=&path=${encodeURIComponent(`\\${deviceDir}`)}&filename=${encodeURIComponent(fileName)}`;
		await this.request("POST", `/api/filesystem/apps/file?${query}`, body, {
			"Content-Type": `multipart/form-data; boundary=${boundary}`,
		});
	}

	/** Creates a folder under D:\DevelopmentFiles (and its parents). */
	public async ensureFolder(deviceDir: string): Promise<void> {
		const parts = deviceDir.split("\\").filter(Boolean);
		for (let i = 1; i <= parts.length; i++) {
			const parent = parts.slice(0, i - 1).join("\\");
			const name = parts[i - 1];
			const query = `knownfolderid=DevelopmentFiles&packagefullname=&path=${encodeURIComponent(`\\${parent}`)}&newfoldername=${encodeURIComponent(name)}`;
			await this.request("POST", `/api/filesystem/apps/folder?${query}`).catch(
				(): undefined => undefined,
			);
		}
	}

	/** A file under D:\DevelopmentFiles (null if it isn't there). */
	public async downloadFile(deviceDir: string, fileName: string): Promise<Buffer | null> {
		const query = `knownfolderid=DevelopmentFiles&packagefullname=&path=${encodeURIComponent(`\\${deviceDir}`)}&filename=${encodeURIComponent(fileName)}`;
		try {
			return await this.request("GET", `/api/filesystem/apps/file?${query}`);
		} catch {
			return null;
		}
	}

	/** Files under D:\DevelopmentFiles\<deviceDir>, recursively, relative to it (`\`-separated). */
	public async listFiles(deviceDir: string): Promise<string[]> {
		const query = `knownfolderid=DevelopmentFiles&packagefullname=&path=${encodeURIComponent(`\\${deviceDir}`)}`;
		let items: { Name: string; Type: number }[];
		try {
			items = JSON.parse((await this.request("GET", `/api/filesystem/apps/files?${query}`)).toString("utf8")).Items ?? [];
		} catch {
			return [];
		}
		const files: string[] = [];
		for (const item of items) {
			// FILE_ATTRIBUTE_DIRECTORY
			if (item.Type & 0x10) {
				for (const sub of await this.listFiles(`${deviceDir}\\${item.Name}`)) {
					files.push(`${item.Name}\\${sub}`);
				}
			} else {
				files.push(item.Name);
			}
		}
		return files;
	}

	public async deleteFile(deviceDir: string, fileName: string): Promise<void> {
		const query = `knownfolderid=DevelopmentFiles&packagefullname=&path=${encodeURIComponent(`\\${deviceDir}`)}&filename=${encodeURIComponent(fileName)}`;
		await this.request("DELETE", `/api/filesystem/apps/file?${query}`).catch(
			(): undefined => undefined,
		);
	}

	/** Registers the loose app in D:\DevelopmentFiles\LooseApps\<folder> and waits for it to finish. */
	public async registerLooseFolder(folder: string): Promise<void> {
		await this.request(
			"POST",
			`/api/app/packagemanager/register?folder=${encodeURIComponent(b64(folder))}`,
		);
		await this.waitForDeployment();
	}

	public async uninstall(packageFullName: string): Promise<void> {
		await this.request(
			"DELETE",
			`/api/app/packagemanager/package?package=${encodeURIComponent(packageFullName)}`,
		);
	}

	public async launch(pkg: IXboxPackage, appEntry = "App"): Promise<void> {
		const praid = pkg.PackageRelativeId || `${pkg.PackageFamilyName}!${appEntry}`;
		try {
			await this.request(
				"POST",
				`/api/taskmanager/app?appid=${encodeURIComponent(b64(praid))}&package=${encodeURIComponent(b64(pkg.PackageFullName))}`,
				Buffer.alloc(0),
			);
		} catch (e) {
			// 0x8004090A: the console shows "Sign in to start this app"
			if (/-2147219190/.test((e as Error).message)) {
				throw new Error(
					"No one is signed in on the console. Sign in with the controller, then run again.",
				);
			}
			throw e;
		}
	}

	public async stop(packageFullName: string): Promise<void> {
		await this.request(
			"DELETE",
			`/api/taskmanager/app?package=${encodeURIComponent(b64(packageFullName))}`,
		).catch((): undefined => undefined);
	}

	public async isRunning(packageFullName: string): Promise<boolean> {
		const res = await this.json<{ Processes: { PackageFullName?: string }[] }>(
			"GET",
			"/api/resourcemanager/processes",
		);
		return (res.Processes ?? []).some(
			(p) => p.PackageFullName === packageFullName,
		);
	}

	/** A file in the app's LocalState (null if it isn't there yet). */
	public async readLocalState(
		packageFullName: string,
		fileName: string,
	): Promise<Buffer | null> {
		const query = `knownfolderid=LocalAppData&packagefullname=${encodeURIComponent(packageFullName)}&filename=${encodeURIComponent(fileName)}&path=${encodeURIComponent("\\LocalState")}`;
		try {
			return await this.request("GET", `/api/filesystem/apps/file?${query}`);
		} catch {
			return null;
		}
	}

	public async deleteLocalState(
		packageFullName: string,
		fileName: string,
	): Promise<void> {
		const query = `knownfolderid=LocalAppData&packagefullname=${encodeURIComponent(packageFullName)}&filename=${encodeURIComponent(fileName)}&path=${encodeURIComponent("\\LocalState")}`;
		await this.request("DELETE", `/api/filesystem/apps/file?${query}`).catch(
			(): undefined => undefined,
		);
	}

	private async waitForDeployment(timeoutMs = 10 * 60 * 1000): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 1000));
			let state: { Success?: boolean; Code?: number; CodeText?: string; Reason?: string };
			try {
				state = await this.json("GET", "/api/app/packagemanager/state");
			} catch (e) {
				// 204 while the deployment is still running
				if ((e as any)?.statusCode === 204) continue;
				throw e;
			}
			if (!state) continue;
			if (state.Success === false || (state.Code && state.Code !== 0)) {
				throw new Error(
					`The console rejected the app: ${state.Reason ?? state.CodeText ?? state.Code}`,
				);
			}
			return;
		}
		throw new Error("Timed out waiting for the console to register the app.");
	}

	private async json<T>(method: string, apiPath: string): Promise<T> {
		const body = await this.request(method, apiPath);
		return (body.length ? JSON.parse(body.toString("utf8")) : null) as T;
	}

	/**
	 * Device Portal wants an X-CSRF-Token header (the CSRF-Token cookie of an earlier response)
	 * on every write; a GET first collects it.
	 */
	private async request(
		method: string,
		apiPath: string,
		body?: Buffer,
		headers: Record<string, string> = {},
	): Promise<Buffer> {
		if (method !== "GET" && !this.cookies["CSRF-Token"]) {
			await this.send("GET", "/api/os/machinename").catch((): undefined => undefined);
		}
		return this.send(method, apiPath, body, headers);
	}

	private send(
		method: string,
		apiPath: string,
		body?: Buffer,
		headers: Record<string, string> = {},
	): Promise<Buffer> {
		const { host, port, user, password } = this.connection;
		const allHeaders: Record<string, string | number> = { ...headers };
		if (user) {
			allHeaders.Authorization = `Basic ${Buffer.from(`${user}:${password ?? ""}`).toString("base64")}`;
		}
		const cookie = Object.entries(this.cookies)
			.map(([k, v]) => `${k}=${v}`)
			.join("; ");
		if (cookie) allHeaders.Cookie = cookie;
		if (this.cookies["CSRF-Token"]) {
			allHeaders["X-CSRF-Token"] = this.cookies["CSRF-Token"];
		}
		// writes need a length even when empty (411 otherwise)
		if (body || method !== "GET") allHeaders["Content-Length"] = body?.length ?? 0;

		return new Promise((resolve, reject) => {
			const req = https.request(
				{ host, port, path: apiPath, method, headers: allHeaders, agent: this.agent },
				(res) => {
					for (const c of res.headers["set-cookie"] ?? []) {
						const [pair] = c.split(";");
						const i = pair.indexOf("=");
						if (i > 0) this.cookies[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
					}
					const chunks: Buffer[] = [];
					res.on("data", (d: Buffer) => chunks.push(d));
					res.on("end", () => {
						const data = Buffer.concat(chunks);
						const status = res.statusCode ?? 0;
						if (status === 204 && method === "GET" && apiPath.endsWith("/state")) {
							const err: any = new Error("deployment in progress");
							err.statusCode = 204;
							reject(err);
						} else if (status >= 200 && status < 300) {
							resolve(data);
						} else {
							const err: any = new Error(
								`Device Portal ${method} ${apiPath.split("?")[0]} failed (${status}): ${data.toString("utf8").slice(0, 300)}`,
							);
							err.statusCode = status;
							reject(err);
						}
					});
				},
			);
			req.on("error", reject);
			// a console that's off or asleep never answers the TCP handshake: fail fast on connect,
			// but give uploads and installs (connected, just slow) the long timeout below
			req.on("socket", (socket) => {
				if (!socket.connecting) return;
				const timer = setTimeout(
					() => req.destroy(new Error(`couldn't connect to ${host}:${port} (is the console on, with Device Portal enabled?)`)),
					10 * 1000,
				);
				socket.once("connect", () => clearTimeout(timer));
				socket.once("close", () => clearTimeout(timer));
			});
			req.setTimeout(5 * 60 * 1000, () => req.destroy(new Error("Device Portal request timed out")));
			if (body) req.write(body);
			req.end();
		});
	}
}
