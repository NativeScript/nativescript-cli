import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import * as tls from "tls";
import { fileURLToPath, pathToFileURL } from "url";
import * as _ from "lodash";
import * as semver from "semver";
import {
	FlattenMap,
	TraceMap,
	originalPositionFor,
} from "@jridgewell/trace-mapping";
import { stringReplaceAll } from "../common/helpers";
import { NODE_MODULES_FOLDER_NAME, PlatformTypes } from "../constants";
import { IProjectData, IProjectDataService } from "../definitions/project";
import { IPlatformsDataService } from "../definitions/platform";
import { IFileSystem } from "../common/declarations";
import { IInjector } from "../common/definitions/yok";
import { injector } from "../common/yok";
import { IOptions } from "../declarations";
import { getViteDistRelativeDir } from "./bundler/vite-dist-dir";
import {
	decodeDataUrl,
	findFrameLocations,
	getSourceMappingUrl,
	getUrlPort,
	getViteFsFilePath,
	ILogFrameLocation,
	WeightedLru,
} from "./log-source-map-helpers";

interface ILocalMapEntry {
	stamp: string;
	/** The separate file the map is, or would be, read from. */
	mapPath: string | null;
	/** Null when `mapPath` was missing. */
	mapStamp: string | null;
	map: TraceMap | null;
}

interface IDevServer extends Mobile.ILogSourceMapDevServer {
	/** What an https server's certificate is verified against; null without one. */
	ca: Buffer | null;
}

/** A dev server request for a URL from a device log. */
interface IDevServerTarget {
	/** The same resource on loopback. */
	url: string;
	/** The URL as the device logged it. */
	deviceUrl: string;
	tlsOptions: https.RequestOptions | null;
}

interface IRemapContext {
	platform: string;
	isAndroid: boolean;
	projectDir: string;
	appPath: string;
	/** Local directories holding the files the device runs under `app/`. */
	generatedRoots: string[];
	legacyFormat: boolean;
	key: string;
}

const FETCH_TIMEOUT_MS = 3000;
const PREPARE_BUDGET_MS = 5000;
const MAX_FETCH_BYTES = 256 * 1024 * 1024;
const MISSING_FILE_RECHECK_MS = 2000;
// Vite serves a module's current code whatever its `?t=` stamp. A URL with a
// hot-update stamp or a pre-bundle's `?v=` hash names one version, so its first
// fetch is kept; a module without one changes under the same URL once the app
// restarts after an edit.
const UNSTAMPED_MODULE_TTL_MS = 10000;
const FAILED_REMOTE_LOAD_TTL_MS = 5000;
const LOCAL_ADDRESSES_TTL_MS = 30000;
const ALWAYS_LOCAL_HOSTS = new Set([
	"localhost",
	"127.0.0.1",
	"::1",
	"0.0.0.0",
	// The host as an Android emulator sees it.
	"10.0.2.2",
]);

export class LogSourceMapService implements Mobile.ILogSourceMapService {
	private static FILE_PREFIX_REPLACEMENT = "file: ";
	private static MEMOIZE_FUNCTION_RANDOM_KEY_FOR_JOIN = "__some_random_value__";
	private getProjectData: (projectDir: string) => IProjectData;
	private getRuntimeVersion: (projectDir: string, platform: string) => string;

	private localMaps = new WeightedLru<string, ILocalMapEntry>(
		64,
		512 * 1024 * 1024,
	);
	// Keyed by the URL fetched from the dev server, query included: every hot
	// update is a new URL with its own module text and map.
	private remoteMaps = new WeightedLru<
		string,
		{ map: TraceMap | null; loadedAt: number }
	>(1000, 256 * 1024 * 1024);
	private remoteLoads = new Map<string, Promise<void>>();
	private devServers = new Map<number, IDevServer>();
	private deviceFiles = new Map<
		string,
		{ localPath: string | null; checkedAt: number }
	>();
	private displaySources = new Map<string, string>();
	private contexts = new Map<string, IRemapContext>();
	private localAddresses: { values: Set<string>; readAt: number } = null;

	private get $platformsDataService(): IPlatformsDataService {
		return this.$injector.resolve<IPlatformsDataService>(
			"platformsDataService",
		);
	}

	constructor(
		private $fs: IFileSystem,
		private $projectDataService: IProjectDataService,
		private $injector: IInjector,
		private $options: IOptions,
		private $devicePlatformsConstants: Mobile.IDevicePlatformsConstants,
		private $logger: ILogger,
	) {
		this.getProjectData = _.memoize(
			this.$projectDataService.getProjectData.bind(this.$projectDataService),
		);
		this.getRuntimeVersion = _.memoize(this.getRuntimeVersionCore, (...args) =>
			args.join(LogSourceMapService.MEMOIZE_FUNCTION_RANDOM_KEY_FOR_JOIN),
		);
	}

	public async setSourceMapConsumerForFile(filePath: string): Promise<void> {
		const resolved = path.resolve(filePath);
		this.localMaps.deleteWhere(
			(localPath, entry) =>
				localPath === resolved || entry.mapPath === resolved,
		);
		// A transferred file can appear in a root searched before the one a
		// device URL resolved to.
		this.deviceFiles.clear();
	}

	public setDevServer(
		port: number,
		server: Mobile.ILogSourceMapDevServer | null,
	): void {
		this.remoteMaps.deleteWhere((url) => getPort(url) === port);
		for (const url of [...this.remoteLoads.keys()]) {
			if (getPort(url) === port) {
				this.remoteLoads.delete(url);
			}
		}
		this.displaySources.clear();
		if (server) {
			this.devServers.set(port, {
				...server,
				ca: server.https ? this.readDevServerCa(port, server.certPath) : null,
			});
		} else {
			this.devServers.delete(port);
		}
	}

	public prepareOriginalFileLocations(
		platform: string,
		messageData: string,
		loggingOptions: Mobile.IDeviceLogOptions,
	): Promise<void> | null {
		try {
			if (
				!messageData ||
				!loggingOptions?.projectDir ||
				!this.devServers.size ||
				messageData.indexOf("http") === -1
			) {
				return null;
			}

			const loads: Promise<void>[] = [];
			for (const line of messageData.split("\n")) {
				for (const frame of findFrameLocations(line)) {
					const target = this.getDevServerTarget(frame.url);
					if (target && !this.isRemoteMapFresh(target.url)) {
						loads.push(this.loadRemoteMap(target));
					}
				}
			}
			if (!loads.length) {
				return null;
			}

			let timer: NodeJS.Timeout;
			const budget = new Promise<void>((resolve) => {
				timer = setTimeout(resolve, PREPARE_BUDGET_MS);
				timer.unref?.();
			});
			return Promise.race([Promise.all(loads), budget]).then(
				() => clearTimeout(timer),
				() => clearTimeout(timer),
			);
		} catch (err) {
			this.$logger.trace(`Unable to prepare source maps for a log: ${err}`);
			return null;
		}
	}

	public replaceWithOriginalFileLocations(
		platform: string,
		messageData: string,
		loggingOptions: Mobile.IDeviceLogOptions,
	): string {
		if (!messageData || !loggingOptions || !loggingOptions.projectDir) {
			return messageData;
		}

		let context: IRemapContext;
		try {
			context = this.getContext(platform, loggingOptions.projectDir);
		} catch (err) {
			this.$logger.trace(`Unable to remap device log locations: ${err}`);
			return messageData;
		}

		let outputData = "";
		for (const rawLine of messageData.split("\n")) {
			if (rawLine !== "") {
				outputData += `${this.remapLine(rawLine, context)}\n`;
			}
		}

		return outputData;
	}

	private remapLine(rawLine: string, context: IRemapContext): string {
		let frames: ILogFrameLocation[];
		try {
			frames = findFrameLocations(rawLine);
		} catch (err) {
			return rawLine;
		}

		let output = "";
		let copiedUpTo = 0;
		for (const frame of frames) {
			let original: string = null;
			try {
				original = this.getOriginalLocation(frame, context);
			} catch (err) {
				this.$logger.trace(`Unable to remap ${frame.url}: ${err}`);
			}
			if (!original) {
				continue;
			}

			let { start, end } = frame;
			if (context.legacyFormat) {
				if (context.isAndroid) {
					if (rawLine[start - 1] === "(" && rawLine[end] === ")") {
						start--;
						end++;
					}
				} else if (rawLine[end] === ":") {
					end++;
				}
			}

			output += rawLine.slice(copiedUpTo, start) + original;
			copiedUpTo = end;
		}

		return copiedUpTo ? output + rawLine.slice(copiedUpTo) : rawLine;
	}

	private getOriginalLocation(
		frame: ILogFrameLocation,
		context: IRemapContext,
	): string | null {
		const map = this.getMapForUrl(frame.url, context);
		if (!map) {
			return null;
		}

		const position = originalPositionFor(map, {
			line: frame.line,
			column: frame.column,
		});
		if (!position.source || position.line === null) {
			return null;
		}

		const sourceFile = this.getDisplaySource(position.source, context);
		return `${LogSourceMapService.FILE_PREFIX_REPLACEMENT}${sourceFile}:${position.line}:${position.column + 1}`;
	}

	private getMapForUrl(url: string, context: IRemapContext): TraceMap | null {
		if (url.startsWith("file:")) {
			const localPath = this.getLocalFileForDeviceUrl(url, context);
			return localPath ? this.getLocalMap(localPath) : null;
		}

		const devServerUrl = this.toDevServerUrl(url);
		return (devServerUrl && this.remoteMaps.get(devServerUrl)?.map) || null;
	}

	/**
	 * The local copy of the file a device runs as `file://…/app/<path>`: the
	 * platform's app folder, or the Vite staging directory it is copied from.
	 */
	private getLocalFileForDeviceUrl(
		url: string,
		context: IRemapContext,
	): string | null {
		const key = `${context.key}\0${url}`;
		const cached = this.deviceFiles.get(key);
		if (
			cached &&
			(cached.localPath
				? isFile(cached.localPath)
				: Date.now() - cached.checkedAt < MISSING_FILE_RECHECK_MS)
		) {
			return cached.localPath;
		}

		let devicePath: string;
		try {
			devicePath = decodeURIComponent(new URL(url).pathname);
		} catch (err) {
			return null;
		}

		const marker = `/${this.$options.hostProjectModuleName}/`;
		let localPath: string = null;
		for (
			let index = devicePath.indexOf(marker);
			index !== -1 && !localPath;
			index = devicePath.indexOf(marker, index + 1)
		) {
			const relativePath = devicePath.slice(index + marker.length);
			localPath = context.generatedRoots
				.map((root) => path.join(root, relativePath))
				.find(isFile);
		}

		if (this.deviceFiles.size > 10000) {
			this.deviceFiles.clear();
		}
		this.deviceFiles.set(key, {
			localPath: localPath || null,
			checkedAt: Date.now(),
		});
		return localPath || null;
	}

	private getLocalMap(localPath: string): TraceMap | null {
		const stamp = getFileStamp(localPath);
		if (!stamp) {
			return null;
		}
		const cached = this.localMaps.get(localPath);
		if (
			cached &&
			cached.stamp === stamp &&
			(!cached.mapPath || getFileStamp(cached.mapPath) === cached.mapStamp)
		) {
			return cached.map;
		}

		const entry: ILocalMapEntry = {
			stamp,
			mapPath: null,
			mapStamp: null,
			map: null,
		};
		let weight = 1;
		try {
			const code = fs.readFileSync(localPath, "utf8");
			const directive = getSourceMappingUrl(code);
			let text: string = null;
			let mapUrl: string;
			if (directive?.startsWith("data:")) {
				text = decodeDataUrl(directive);
				mapUrl = pathToFileURL(localPath).href;
			} else {
				mapUrl = directive
					? new URL(directive, pathToFileURL(localPath)).href
					: pathToFileURL(`${localPath}.map`).href;
				if (mapUrl.startsWith("file:")) {
					entry.mapPath = fileURLToPath(mapUrl);
					// Stamped before the read, so a write in between is seen next time.
					entry.mapStamp = getFileStamp(entry.mapPath);
					if (entry.mapStamp) {
						text = fs.readFileSync(entry.mapPath, "utf8");
					}
				}
			}
			if (text !== null) {
				entry.map = createTraceMap(text, mapUrl);
				weight = text.length;
			}
		} catch (err) {
			this.$logger.trace(
				`Unable to load the source map of ${localPath}: ${err}`,
			);
		}

		this.localMaps.set(localPath, entry, weight);
		return entry.map;
	}

	private loadRemoteMap(target: IDevServerTarget): Promise<void> {
		const { url } = target;
		let load = this.remoteLoads.get(url);
		if (!load) {
			// A load dropped by `setDevServer` belongs to a server that is gone.
			const store = (map: TraceMap | null, weight: number) => {
				if (this.remoteLoads.get(url) === load) {
					this.remoteLoads.delete(url);
					this.remoteMaps.set(url, { map, loadedAt: Date.now() }, weight);
				}
			};
			load = this.fetchRemoteMap(target).then(
				(loaded) => store(loaded?.map ?? null, loaded?.weight ?? 1),
				(err) => {
					this.$logger.trace(`Unable to load the source map of ${url}: ${err}`);
					store(null, 1);
				},
			);
			this.remoteLoads.set(url, load);
		}
		return load;
	}

	private isRemoteMapFresh(url: string): boolean {
		const entry = this.remoteMaps.get(url);
		if (!entry) {
			return false;
		}
		const age = Date.now() - entry.loadedAt;
		if (!entry.map) {
			return age < FAILED_REMOTE_LOAD_TTL_MS;
		}
		return /[?&][tv]=[^&]+/.test(url) || age < UNSTAMPED_MODULE_TTL_MS;
	}

	private async fetchRemoteMap(
		target: IDevServerTarget,
	): Promise<{ map: TraceMap; weight: number } | null> {
		const { url } = target;
		const code = await fetchText(url, target.tlsOptions);
		const directive = getSourceMappingUrl(code);
		if (!directive) {
			return null;
		}

		let text: string;
		let mapUrl: string;
		if (directive.startsWith("data:")) {
			text = decodeDataUrl(directive);
			mapUrl = url;
		} else {
			// Against the device's URL, so the map's server is verified under the
			// host name the device used.
			const resolved = new URL(directive, target.deviceUrl).href;
			if (resolved.startsWith("file:")) {
				text = await fs.promises.readFile(fileURLToPath(resolved), "utf8");
				mapUrl = resolved;
			} else {
				const mapTarget = this.getDevServerTarget(resolved);
				if (!mapTarget) {
					return null;
				}
				mapUrl = mapTarget.url;
				text = await fetchText(mapUrl, mapTarget.tlsOptions);
			}
		}

		return { map: createTraceMap(text, mapUrl), weight: text.length };
	}

	/**
	 * The loopback URL of `url` on a dev server this CLI started. A device
	 * reaches that server through a LAN address, the emulator's host alias or
	 * an `adb reverse` tunnel, so the device's host only has to name this
	 * machine; the request itself always goes to loopback, never to the host
	 * in the log.
	 */
	private toDevServerUrl(url: string): string | null {
		return this.getDevServerTarget(url)?.url ?? null;
	}

	/**
	 * How to fetch `url` from a dev server this CLI started; null when it is
	 * not on one, or is on an https server whose certificate is unknown.
	 */
	private getDevServerTarget(url: string): IDevServerTarget | null {
		if (!this.devServers.size) {
			return null;
		}

		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch (err) {
			return null;
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return null;
		}

		const port = getUrlPort(parsed);
		const server = this.devServers.get(port);
		if (
			!server ||
			(server.https && !server.ca) ||
			!this.isThisMachine(parsed.hostname)
		) {
			return null;
		}

		const scheme = server.https ? "https" : "http";
		return {
			url: `${scheme}://127.0.0.1:${port}${parsed.pathname}${parsed.search}`,
			deviceUrl: url,
			tlsOptions: server.https
				? getTlsOptions(server.ca, parsed.hostname)
				: null,
		};
	}

	private readDevServerCa(
		port: number,
		certPath: string | null,
	): Buffer | null {
		if (!certPath) {
			this.$logger.trace(
				`The https dev server on port ${port} has no NS_HTTPS_CERT to verify it with; its log locations stay unmapped.`,
			);
			return null;
		}
		try {
			return fs.readFileSync(certPath);
		} catch (err) {
			this.$logger.trace(
				`Unable to read the certificate of the https dev server on port ${port}; its log locations stay unmapped: ${err}`,
			);
			return null;
		}
	}

	private isThisMachine(hostname: string): boolean {
		const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
		if (
			ALWAYS_LOCAL_HOSTS.has(host) ||
			host.startsWith("127.") ||
			host.endsWith(".localhost")
		) {
			return true;
		}

		if (
			!this.localAddresses ||
			Date.now() - this.localAddresses.readAt > LOCAL_ADDRESSES_TTL_MS
		) {
			const values = new Set<string>();
			for (const entries of Object.values(os.networkInterfaces())) {
				for (const entry of entries || []) {
					values.add(entry.address.toLowerCase());
				}
			}
			const hostName = os.hostname().toLowerCase();
			values.add(hostName);
			values.add(`${hostName.replace(/\.local$/, "")}.local`);
			const envHost = process.env.NS_HMR_HOST?.trim();
			if (envHost) {
				try {
					values.add(
						new URL(`http://${envHost}`).hostname
							.replace(/^\[|\]$/g, "")
							.toLowerCase(),
					);
				} catch (err) {
					// An unparsable NS_HMR_HOST names no host to accept.
				}
			}
			this.localAddresses = { values, readAt: Date.now() };
		}

		return this.localAddresses.values.has(host);
	}

	/**
	 * The original source as the terminal shows it: relative to the project
	 * when it is inside it.
	 */
	private getDisplaySource(source: string, context: IRemapContext): string {
		const key = `${context.key}\0${source}`;
		let display = this.displaySources.get(key);
		if (display === undefined) {
			display = this.getDisplaySourceCore(source, context);
			if (this.displaySources.size > 10000) {
				this.displaySources.clear();
			}
			this.displaySources.set(key, display);
		}
		return display;
	}

	private getDisplaySourceCore(source: string, context: IRemapContext): string {
		const { projectDir, appPath } = context;
		let relativePath: string = null;
		let absolutePath: string = null;

		if (source.startsWith("webpack://")) {
			// `webpack:///<path>` or `webpack://<library name>/<path>`; webpack
			// 5 paths are relative to the project, older ones to the app folder.
			const sourcePath = source
				.replace(/^webpack:\/\/[^/]*\//, "")
				.replace(/^(\.\/)+/, "");
			if (
				this.$fs.exists(path.join(projectDir, sourcePath)) ||
				_.startsWith(sourcePath, NODE_MODULES_FOLDER_NAME) ||
				_.startsWith(sourcePath, appPath + "/")
			) {
				relativePath = sourcePath;
			} else {
				relativePath = path.join(appPath, sourcePath);
			}
		} else if (source.startsWith("file:")) {
			absolutePath = fileURLToPath(source);
		} else if (/^https?:\/\//.test(source)) {
			const devServerUrl = this.toDevServerUrl(source);
			if (!devServerUrl) {
				return source;
			}
			const url = new URL(devServerUrl);
			const urlPath = decodeURIComponent(url.pathname);
			absolutePath = urlPath.startsWith("/@fs/")
				? getViteFsFilePath(urlPath)
				: path.join(this.devServers.get(getUrlPort(url)).root, urlPath);
		} else if (path.isAbsolute(source)) {
			absolutePath = source;
		} else {
			relativePath = source;
		}

		if (absolutePath) {
			const fromProject = path.relative(projectDir, absolutePath);
			if (
				!fromProject ||
				fromProject.startsWith("..") ||
				path.isAbsolute(fromProject)
			) {
				return absolutePath;
			}
			relativePath = fromProject;
		}

		relativePath = stringReplaceAll(relativePath, "/", path.sep);
		if (!this.$fs.exists(path.join(projectDir, relativePath))) {
			const { dir, ext, name } = path.parse(relativePath);
			const platformSpecificFile = path.format({
				dir,
				ext,
				name: `${name}.${context.platform}`,
			});
			if (this.$fs.exists(path.join(projectDir, platformSpecificFile))) {
				relativePath = platformSpecificFile;
			}
		}

		return relativePath;
	}

	private getContext(platform: string, projectDir: string): IRemapContext {
		const key = `${platform.toLowerCase()}\0${projectDir}`;
		let context = this.contexts.get(key);
		if (!context) {
			const projectData = this.getProjectData(projectDir);
			const platformName = platform.toLowerCase();
			const runtimeVersion = this.getRuntimeVersion(projectDir, platform);
			const appDestination = this.getAppDestinationDirectoryPath(
				platformName,
				projectData,
			);
			context = {
				platform: platformName,
				isAndroid:
					platformName === this.$devicePlatformsConstants.Android.toLowerCase(),
				projectDir: projectData.projectDir,
				appPath: projectData.getAppDirectoryRelativePath(),
				generatedRoots: [
					appDestination &&
						path.join(appDestination, this.$options.hostProjectModuleName),
					path.join(
						projectData.projectDir,
						getViteDistRelativeDir(platformName),
					),
				].filter(Boolean),
				legacyFormat:
					!!semver.valid(runtimeVersion) &&
					semver.lt(semver.coerce(runtimeVersion), "6.1.0"),
				key,
			};
			this.contexts.set(key, context);
		}
		return context;
	}

	private getRuntimeVersionCore(projectDir: string, platform: string): string {
		let runtimeVersion: string = null;
		try {
			const projectData = this.getProjectData(projectDir);
			const platformData = this.$platformsDataService.getPlatformData(
				platform,
				projectData,
			);
			const runtimeVersionData = this.$projectDataService.getRuntimePackage(
				projectData.projectDir,
				<PlatformTypes>platformData.platformNameLowerCase,
			);
			runtimeVersion = runtimeVersionData && runtimeVersionData.version;
		} catch (err) {
			this.$logger.trace(
				`Unable to get runtime version for project directory: ${projectDir} and platform ${platform}. Error is: `,
				err,
			);
		}

		return runtimeVersion;
	}

	private getAppDestinationDirectoryPath(
		platform: string,
		projectData: IProjectData,
	): string {
		try {
			return this.$platformsDataService.getPlatformData(platform, projectData)
				.appDestinationDirectoryPath;
		} catch (err) {
			return "";
		}
	}
}

function isFile(filePath: string): boolean {
	try {
		return fs.statSync(filePath).isFile();
	} catch (err) {
		return false;
	}
}

/** What tells one version of a file from another, or null without a file. */
function getFileStamp(filePath: string): string | null {
	try {
		const stats = fs.statSync(filePath);
		return stats.isFile() ? `${stats.mtimeMs}:${stats.size}` : null;
	} catch (err) {
		return null;
	}
}

function getPort(url: string): number {
	try {
		return getUrlPort(new URL(url));
	} catch (err) {
		return NaN;
	}
}

function createTraceMap(text: string, mapUrl: string): TraceMap {
	const json = JSON.parse(text);
	// Only positions are read; the embedded sources would just hold memory.
	delete json.sourcesContent;
	for (const section of json.sections || []) {
		delete section?.map?.sourcesContent;
	}
	return new FlattenMap(json, mapUrl);
}

/**
 * Verifies the dev server's certificate against `ca`, under the host name the
 * device connected to, while the request itself goes to loopback.
 */
function getTlsOptions(ca: Buffer, hostname: string): https.RequestOptions {
	const host = hostname.replace(/^\[|\]$/g, "");
	// A CA-issued certificate verifies on its own, without its CA.
	const trust = { ca, allowPartialTrustChain: true };
	// SNI cannot carry an IP address, and Node warns when `servername` is one.
	return net.isIP(host)
		? {
				...trust,
				checkServerIdentity: (_name, cert) =>
					tls.checkServerIdentity(host, cert),
			}
		: { ...trust, servername: host };
}

function fetchText(
	url: string,
	tlsOptions: https.RequestOptions | null,
): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		const target = new URL(url);
		const onResponse = (response: http.IncomingMessage) => {
			if (response.statusCode !== 200) {
				response.resume();
				reject(new Error(`HTTP ${response.statusCode}`));
				return;
			}
			const chunks: Buffer[] = [];
			let size = 0;
			response.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > MAX_FETCH_BYTES) {
					request.destroy(new Error("Response too large"));
				} else {
					chunks.push(chunk);
				}
			});
			response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
			response.on("error", reject);
		};
		const options = { timeout: FETCH_TIMEOUT_MS, agent: false as const };
		const request =
			target.protocol === "https:"
				? https.get(target, { ...options, ...tlsOptions }, onResponse)
				: http.get(target, options, onResponse);
		request.on("timeout", () => request.destroy(new Error("Timed out")));
		request.on("error", reject);
	});
}

injector.register("logSourceMapService", LogSourceMapService);
