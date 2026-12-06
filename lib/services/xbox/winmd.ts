import * as fs from "fs";

/**
 * Reads the runtime classes a WinRT component declares from its .winmd (ECMA-335 metadata in a PE
 * file). A UWP app has to list every class it activates (or reads statics from) in its manifest
 * (`windows.activatableClass.inProcessServer`), so the CLI registers every public runtime class a
 * staged component declares.
 *
 * Only the TypeDef and TypeRef tables are read: a runtime class is a public, non-interface TypeDef
 * whose base type is neither System.Enum, System.ValueType, System.MulticastDelegate (delegates)
 * nor System.Attribute.
 */
export function readWinmdRuntimeClasses(winmdPath: string): string[] {
	return runtimeClasses(fs.readFileSync(winmdPath));
}

const NON_CLASS_BASES = new Set([
	"System.Enum",
	"System.ValueType",
	"System.MulticastDelegate",
	"System.Attribute",
]);

// ECMA-335 II.22 table ids used for row sizes.
const T = {
	Module: 0x00,
	TypeRef: 0x01,
	TypeDef: 0x02,
	Field: 0x04,
	MethodDef: 0x06,
	ModuleRef: 0x1a,
	TypeSpec: 0x1b,
	AssemblyRef: 0x23,
};

const TD_VISIBILITY_MASK = 0x7;
const TD_PUBLIC = 0x1;
const TD_INTERFACE = 0x20;

export function runtimeClasses(buf: Buffer): string[] {
	const metadata = metadataOffset(buf);
	if (buf.readUInt32LE(metadata) !== 0x424a5342) {
		throw new Error("not ECMA-335 metadata (bad BSJB signature)");
	}
	const versionLength = buf.readUInt32LE(metadata + 12);
	let p = metadata + 16 + versionLength + 2; // + flags
	const streamCount = buf.readUInt16LE(p);
	p += 2;
	const streams: Record<string, number> = {};
	for (let i = 0; i < streamCount; i++) {
		const offset = buf.readUInt32LE(p);
		p += 8; // offset, size
		const end = buf.indexOf(0, p);
		const name = buf.toString("ascii", p, end);
		p = (end + 4) & ~3; // name is null-terminated, padded to 4
		streams[name] = metadata + offset;
	}
	const tables = streams["#~"] ?? streams["#-"];
	const strings = streams["#Strings"];
	if (tables === undefined || strings === undefined) {
		throw new Error("metadata has no #~ or #Strings stream");
	}

	const heapSizes = buf.readUInt8(tables + 6);
	// 64-bit mask of present tables, read as two halves
	const validLow = buf.readUInt32LE(tables + 8);
	const validHigh = buf.readUInt32LE(tables + 12);
	const rows: number[] = new Array(64).fill(0);
	p = tables + 24;
	for (let t = 0; t < 64; t++) {
		if ((t < 32 ? validLow >>> t : validHigh >>> (t - 32)) & 1) {
			rows[t] = buf.readUInt32LE(p);
			p += 4;
		}
	}

	const strIdx = heapSizes & 1 ? 4 : 2;
	const guidIdx = heapSizes & 2 ? 4 : 2;
	const idx = (t: number) => (rows[t] < 0x10000 ? 2 : 4);
	const coded = (tagBits: number, ts: number[]) =>
		Math.max(...ts.map((t) => rows[t])) < 1 << (16 - tagBits) ? 2 : 4;
	const resolutionScope = coded(2, [T.Module, T.ModuleRef, T.AssemblyRef, T.TypeRef]);
	const typeDefOrRef = coded(2, [T.TypeDef, T.TypeRef, T.TypeSpec]);

	const moduleRow = 2 + strIdx + 3 * guidIdx;
	const typeRefRow = resolutionScope + 2 * strIdx;
	const typeDefRow = 4 + 2 * strIdx + typeDefOrRef + idx(T.Field) + idx(T.MethodDef);
	const typeRefStart = p + rows[T.Module] * moduleRow;
	const typeDefStart = typeRefStart + rows[T.TypeRef] * typeRefRow;

	const read = (at: number, size: number) =>
		size === 2 ? buf.readUInt16LE(at) : buf.readUInt32LE(at);
	const str = (at: number) => {
		const start = strings + read(at, strIdx);
		return buf.toString("utf8", start, buf.indexOf(0, start));
	};
	const fullName = (namespaceAt: number, nameAt: number) => {
		const ns = str(namespaceAt);
		return ns ? `${ns}.${str(nameAt)}` : str(nameAt);
	};
	const typeRefName = (row: number) => {
		const at = typeRefStart + (row - 1) * typeRefRow + resolutionScope;
		return fullName(at + strIdx, at);
	};

	const classes: string[] = [];
	for (let r = 0; r < rows[T.TypeDef]; r++) {
		const at = typeDefStart + r * typeDefRow;
		const flags = buf.readUInt32LE(at);
		const extendsCoded = read(at + 4 + 2 * strIdx, typeDefOrRef);
		if (
			(flags & TD_VISIBILITY_MASK) !== TD_PUBLIC ||
			flags & TD_INTERFACE ||
			extendsCoded === 0 // <Module>
		) {
			continue;
		}
		const tag = extendsCoded & 3;
		const baseRow = extendsCoded >> 2;
		if (tag === 1 && NON_CLASS_BASES.has(typeRefName(baseRow))) {
			continue;
		}
		classes.push(fullName(at + 4 + strIdx, at + 4));
	}
	return classes.sort();
}

/** File offset of the metadata root, from the PE's CLI header (data directory 14). */
function metadataOffset(buf: Buffer): number {
	const pe = buf.readUInt32LE(0x3c);
	if (buf.readUInt32LE(pe) !== 0x00004550) {
		throw new Error("not a PE file");
	}
	const sectionCount = buf.readUInt16LE(pe + 6);
	const optionalSize = buf.readUInt16LE(pe + 20);
	const optional = pe + 24;
	const magic = buf.readUInt16LE(optional);
	const dataDirectories = optional + (magic === 0x20b ? 112 : 96);
	const sections = optional + optionalSize;
	const toOffset = (rva: number) => {
		for (let i = 0; i < sectionCount; i++) {
			const s = sections + i * 40;
			const virtualAddress = buf.readUInt32LE(s + 12);
			const size = Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16));
			if (rva >= virtualAddress && rva < virtualAddress + size) {
				return rva - virtualAddress + buf.readUInt32LE(s + 20);
			}
		}
		throw new Error(`RVA 0x${rva.toString(16)} is outside every section`);
	};
	const cliHeader = toOffset(buf.readUInt32LE(dataDirectories + 14 * 8));
	return toOffset(buf.readUInt32LE(cliHeader + 8));
}
