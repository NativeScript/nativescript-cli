import * as path from "path";

/**
 * A generated-code location found in a device log line.
 */
export interface ILogFrameLocation {
	/** Offset of the first character the remapped location replaces. */
	start: number;
	/** Offset just past the last character it replaces. */
	end: number;
	url: string;
	/** 1-based. */
	line: number;
	/** 0-based. */
	column: number;
}

// `<url>:<line>:<column>`, or the `<url>', line: <n>, column: <m>` form of old
// Android runtimes. The URL stops at whitespace, parentheses and quotes, which
// is what separates it from the text around it in every runtime's format. A
// bracketed IPv6 host is taken whole, as its groups can read as `:<n>:<m>`.
const LOCATION_RE =
	/((?:file|https?):\/\/(?:\[[\w.:%~-]*\])?[^\s()'"<>]+?)(?::(\d+):(\d+)(?!\d)|(['"]?), line: (\d+), column: (\d+))/y;
const URL_START_RE = /(?:file|https?):\/\//g;
// Where a URL ends. A location that a later scheme in the same URL would match
// is one the first scheme already reaches, so a URL without a location is
// skipped whole; trying every scheme in it is quadratic on a long line. The
// IPv6 host class above has none of these characters, so it ends there too.
const URL_END_RE = /[\s()'"<>]/g;

// `File: (<url>:<line>:<column>)` carries `v8::Message::GetStartColumn()`,
// which is 0-based; every other location carries a 1-based
// `v8::StackFrame::GetColumn()`.
const ZERO_BASED_COLUMN_PREFIX = "File: (";

export function findFrameLocations(line: string): ILogFrameLocation[] {
	const result: ILogFrameLocation[] = [];
	if (line.indexOf("://") === -1) {
		return result;
	}

	let from = 0;
	for (;;) {
		URL_START_RE.lastIndex = from;
		const start = URL_START_RE.exec(line);
		if (!start) {
			break;
		}
		LOCATION_RE.lastIndex = start.index;
		const match = LOCATION_RE.exec(line);
		if (!match) {
			URL_END_RE.lastIndex = start.index;
			from = URL_END_RE.exec(line)?.index ?? line.length;
			continue;
		}
		from = match.index + match[0].length;
		const [whole, url, colonLine, colonColumn, , fieldLine, fieldColumn] =
			match;
		const lineNumber = Number(colonLine ?? fieldLine);
		const columnNumber = Number(colonColumn ?? fieldColumn);
		const zeroBased =
			colonLine !== undefined &&
			line.endsWith(ZERO_BASED_COLUMN_PREFIX, match.index);
		if (lineNumber < 1) {
			continue;
		}
		result.push({
			start: match.index,
			end: match.index + whole.length,
			url,
			line: lineNumber,
			column: zeroBased ? columnNumber : Math.max(columnNumber - 1, 0),
		});
	}

	return result;
}

/**
 * The port a URL connects to, its scheme's default included.
 */
export function getUrlPort(url: URL): number {
	return Number(url.port || (url.protocol === "https:" ? 443 : 80));
}

/**
 * The file a Vite dev server serves as `/@fs/<path>`, from that URL path,
 * decoded.
 */
export function getViteFsFilePath(
	urlPath: string,
	pathApi: path.PlatformPath = path,
): string {
	const filePath = urlPath.slice("/@fs".length);
	if (pathApi.sep !== "\\") {
		return filePath;
	}
	return pathApi.normalize(
		/^\/[A-Za-z]:/.test(filePath) ? filePath.slice(1) : filePath,
	);
}

const SOURCE_MAPPING_URL = "sourceMappingURL=";

/**
 * The value of the last `//# sourceMappingURL=` or `/*# sourceMappingURL= *\/`
 * directive (`@` in place of `#` too), or null.
 */
export function getSourceMappingUrl(code: string): string | null {
	let index = code.length;
	while ((index = code.lastIndexOf(SOURCE_MAPPING_URL, index - 1)) > 3) {
		const marker = code.slice(index - 4, index);
		const isLineComment = /^\/\/[#@][ \t]$/.test(marker);
		const isBlockComment = /^\/\*[#@][ \t]$/.test(marker);
		if (isLineComment || isBlockComment) {
			const rest = code.slice(index + SOURCE_MAPPING_URL.length);
			const value = isBlockComment
				? /^[^\s*]+/.exec(rest)
				: /^[^\s'"`]+/.exec(rest);
			if (value) {
				return value[0];
			}
		}
		if (index === 0) {
			break;
		}
	}

	return null;
}

/**
 * The text of a `data:` URL, base64 or percent-encoded.
 */
export function decodeDataUrl(dataUrl: string): string {
	const comma = dataUrl.indexOf(",");
	if (!dataUrl.startsWith("data:") || comma === -1) {
		throw new Error("Not a data: URL");
	}
	const meta = dataUrl.slice("data:".length, comma);
	const payload = dataUrl.slice(comma + 1);
	return meta.split(";").includes("base64")
		? Buffer.from(payload, "base64").toString("utf8")
		: decodeURIComponent(payload);
}

/**
 * A least-recently-used cache bounded by entry count and by the summed
 * weight of its values.
 */
export class WeightedLru<K, V> {
	private entries = new Map<K, { value: V; weight: number }>();
	private totalWeight = 0;

	constructor(
		private maxEntries: number,
		private maxWeight: number,
	) {}

	public get(key: K): V | undefined {
		const entry = this.entries.get(key);
		if (!entry) {
			return undefined;
		}
		this.entries.delete(key);
		this.entries.set(key, entry);
		return entry.value;
	}

	public has(key: K): boolean {
		return this.entries.has(key);
	}

	public set(key: K, value: V, weight: number): void {
		this.delete(key);
		this.entries.set(key, { value, weight });
		this.totalWeight += weight;
		for (const [oldestKey] of this.entries) {
			if (
				this.entries.size <= 1 ||
				(this.entries.size <= this.maxEntries &&
					this.totalWeight <= this.maxWeight)
			) {
				break;
			}
			this.delete(oldestKey);
		}
	}

	public delete(key: K): void {
		const entry = this.entries.get(key);
		if (entry) {
			this.totalWeight -= entry.weight;
			this.entries.delete(key);
		}
	}

	public deleteWhere(predicate: (key: K, value: V) => boolean): void {
		for (const [key, entry] of [...this.entries]) {
			if (predicate(key, entry.value)) {
				this.delete(key);
			}
		}
	}
}
