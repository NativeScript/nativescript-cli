import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as zlib from "zlib";

/**
 * Writes an unsigned MSIX package from a staged app folder (one holding AppxManifest.xml), the
 * way `makeappx pack` does, so a Store package can be built on any OS. Partner Center signs
 * packages submitted to the Store, so no certificate is involved. An unsigned package can't be
 * sideloaded; `ns run xbox` deploys the loose folder instead.
 *
 * An MSIX is a ZIP (an OPC package) with:
 *   - the payload files, each deflated in independent 64 KiB blocks
 *   - AppxManifest.xml
 *   - AppxBlockMap.xml: per file, the SHA-256 and compressed size of each 64 KiB block, which the
 *     installer and the Store use to verify (and update) the package block by block
 *   - [Content_Types].xml: the MIME type of every part
 */
const BLOCK = 64 * 1024;

const CONTENT_TYPES: Record<string, string> = {
	exe: "application/x-msdownload",
	dll: "application/x-msdownload",
	node: "application/x-msdownload",
	winmd: "application/octet-stream",
	pri: "application/octet-stream",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	bmp: "image/bmp",
	ico: "image/vnd.microsoft.icon",
	svg: "image/svg+xml",
	webp: "image/webp",
	js: "application/x-javascript",
	mjs: "application/x-javascript",
	cjs: "application/x-javascript",
	json: "application/json",
	xml: "text/xml",
	html: "text/html",
	css: "text/css",
	txt: "text/plain",
	ttf: "application/x-font-ttf",
	otf: "application/x-font-otf",
	woff: "application/font-woff",
	woff2: "font/woff2",
	wasm: "application/wasm",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	mp4: "video/mp4",
};
const RESERVED = new Set(["appxblockmap.xml", "[content_types].xml", "appxsignature.p7x"]);

interface Entry {
	name: string; // ZIP part name, / separated and percent-encoded
	method: 0 | 8;
	crc: number;
	compressedSize: number;
	size: number;
	offset: number;
}

const CRC_TABLE = (() => {
	const table = new Int32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c;
	}
	return table;
})();

function crc32(data: Buffer, crc = 0): number {
	crc = ~crc;
	for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
	return ~crc >>> 0;
}

/** OPC part names: each segment percent-encoded outside the characters a URI segment allows. */
function partName(rel: string): string {
	return rel
		.split(/[\\/]/)
		.map((segment) =>
			Array.from(Buffer.from(segment, "utf8"))
				.map((b) => {
					const ch = String.fromCharCode(b);
					return /[A-Za-z0-9\-._~!$&'()*+,;=:@]/.test(ch) ? ch : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
				})
				.join(""),
		)
		.join("/");
}

function xmlEscape(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

class ZipWriter {
	private fd: number;
	private offset = 0;
	readonly entries: Entry[] = [];
	// 1980-01-01, as makeappx: the package is reproducible from its contents
	private static readonly DOS_TIME = 0;
	private static readonly DOS_DATE = (0 << 9) | (1 << 5) | 1;

	constructor(file: string) {
		this.fd = fs.openSync(file, "w");
	}

	private write(data: Buffer): void {
		fs.writeSync(this.fd, data);
		this.offset += data.length;
	}

	/** Adds a part; returns the size of its local file header. */
	add(name: string, data: Buffer, compressed: Buffer | null, crc: number): number {
		const nameBytes = Buffer.from(name, "utf8");
		const method: 0 | 8 = compressed ? 8 : 0;
		const body = compressed ?? data;
		const header = Buffer.alloc(30);
		header.writeUInt32LE(0x04034b50, 0);
		header.writeUInt16LE(20, 4);
		header.writeUInt16LE(0, 6);
		header.writeUInt16LE(method, 8);
		header.writeUInt16LE(ZipWriter.DOS_TIME, 10);
		header.writeUInt16LE(ZipWriter.DOS_DATE, 12);
		header.writeUInt32LE(crc, 14);
		header.writeUInt32LE(body.length, 18);
		header.writeUInt32LE(data.length, 22);
		header.writeUInt16LE(nameBytes.length, 26);
		header.writeUInt16LE(0, 28);
		this.entries.push({ name, method, crc, compressedSize: body.length, size: data.length, offset: this.offset });
		this.write(header);
		this.write(nameBytes);
		this.write(body);
		return 30 + nameBytes.length;
	}

	close(): void {
		const start = this.offset;
		for (const e of this.entries) {
			const nameBytes = Buffer.from(e.name, "utf8");
			const header = Buffer.alloc(46);
			header.writeUInt32LE(0x02014b50, 0);
			header.writeUInt16LE(20, 4);
			header.writeUInt16LE(20, 6);
			header.writeUInt16LE(0, 8);
			header.writeUInt16LE(e.method, 10);
			header.writeUInt16LE(ZipWriter.DOS_TIME, 12);
			header.writeUInt16LE(ZipWriter.DOS_DATE, 14);
			header.writeUInt32LE(e.crc, 16);
			header.writeUInt32LE(e.compressedSize, 20);
			header.writeUInt32LE(e.size, 24);
			header.writeUInt16LE(nameBytes.length, 28);
			header.writeUInt32LE(e.offset, 42);
			this.write(header);
			this.write(nameBytes);
		}
		const end = Buffer.alloc(22);
		end.writeUInt32LE(0x06054b50, 0);
		end.writeUInt16LE(this.entries.length, 8);
		end.writeUInt16LE(this.entries.length, 10);
		end.writeUInt32LE(this.offset - start, 12);
		end.writeUInt32LE(start, 16);
		this.write(end);
		fs.closeSync(this.fd);
		if (this.offset > 0xffffffff || this.entries.length > 0xffff) {
			throw new Error("The package is too large (ZIP64 isn't supported).");
		}
	}
}

/** Deflates `data` as independent 64 KiB blocks; returns the stream and each block's hash and size. */
function deflateBlocks(data: Buffer): { compressed: Buffer; blocks: { hash: string; size: number }[] } {
	const parts: Buffer[] = [];
	const blocks: { hash: string; size: number }[] = [];
	for (let at = 0; at < data.length; at += BLOCK) {
		const block = data.subarray(at, at + BLOCK);
		const last = at + BLOCK >= data.length;
		// a full flush ends each block byte-aligned with no back-references into the next
		const part = zlib.deflateRawSync(block, {
			level: 6,
			finishFlush: last ? zlib.constants.Z_FINISH : zlib.constants.Z_FULL_FLUSH,
		});
		parts.push(part);
		blocks.push({ hash: crypto.createHash("sha256").update(block).digest("base64"), size: part.length });
	}
	return { compressed: Buffer.concat(parts), blocks };
}

function listFiles(dir: string, prefix = ""): string[] {
	const files: string[] = [];
	for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) files.push(...listFiles(dir, rel));
		else if (entry.isFile()) files.push(rel);
	}
	return files;
}

/** Packs the staged folder `stage` into the unsigned MSIX `output`. */
export function writeMsix(stage: string, output: string): void {
	const files = listFiles(stage).filter((f) => f !== "AppxManifest.xml");
	for (const f of files) {
		if (RESERVED.has(f.toLowerCase())) {
			throw new Error(`${f} is reserved in a package and can't be part of the app.`);
		}
	}
	files.sort();
	files.push("AppxManifest.xml");

	const zip = new ZipWriter(output);
	const blockMap: string[] = [];
	const extensions = new Map<string, string>();
	const overrides: string[] = [];
	try {
		for (const rel of files) {
			const data = fs.readFileSync(path.join(stage, rel));
			const name = partName(rel);
			let lfh: number;
			let blocks: { hash: string; size: number }[] = [];
			if (data.length === 0) {
				lfh = zip.add(name, data, null, 0);
			} else {
				const deflated = deflateBlocks(data);
				blocks = deflated.blocks;
				lfh = zip.add(name, data, deflated.compressed, crc32(data));
			}
			blockMap.push(
				`  <File Name="${xmlEscape(rel.replace(/\//g, "\\"))}" Size="${data.length}" LfhSize="${lfh}">` +
					(blocks.length
						? "\n" + blocks.map((b) => `    <Block Hash="${b.hash}" Size="${b.size}"/>`).join("\n") + "\n  </File>"
						: "</File>"),
			);
			if (rel === "AppxManifest.xml") {
				overrides.push(`<Override PartName="/AppxManifest.xml" ContentType="application/vnd.ms-appx.manifest+xml"/>`);
				continue;
			}
			const base = rel.split("/").pop() as string;
			const dot = base.lastIndexOf(".");
			const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
			if (!ext) {
				overrides.push(`<Override PartName="/${xmlEscape(name)}" ContentType="application/octet-stream"/>`);
			} else if (!extensions.has(ext)) {
				extensions.set(ext, CONTENT_TYPES[ext] ?? "application/octet-stream");
			}
		}

		const map = Buffer.from(
			`<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n` +
				`<BlockMap xmlns="http://schemas.microsoft.com/appx/2010/blockmap" HashMethod="http://www.w3.org/2001/04/xmlenc#sha256">\n` +
				blockMap.join("\n") +
				`\n</BlockMap>\n`,
			"utf8",
		);
		zip.add("AppxBlockMap.xml", map, zlib.deflateRawSync(map), crc32(map));
		overrides.push(`<Override PartName="/AppxBlockMap.xml" ContentType="application/vnd.ms-appx.blockmap+xml"/>`);

		const types = Buffer.from(
			`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
				`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
				[...extensions].map(([ext, type]) => `<Default Extension="${xmlEscape(ext)}" ContentType="${type}"/>`).join("") +
				overrides.join("") +
				`</Types>\n`,
			"utf8",
		);
		zip.add("[Content_Types].xml", types, zlib.deflateRawSync(types), crc32(types));
	} finally {
		zip.close();
	}
}

/** Wraps an .msix in the .msixupload Partner Center takes (a ZIP holding the package). */
export function writeMsixUpload(msix: string, output: string): void {
	const data = fs.readFileSync(msix);
	const zip = new ZipWriter(output);
	try {
		zip.add(partName(path.basename(msix)), data, null, crc32(data));
	} finally {
		zip.close();
	}
}
