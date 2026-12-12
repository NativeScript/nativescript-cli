import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";

/**
 * Writes a sealed `app.nsbundle`, the format the runtime opens at startup
 * (windows-runtime `runtime/src/source_protect.rs`; `nsbundle_pack` writes the same on Windows).
 * Doing it here lets any OS build a source-protected Xbox release.
 *
 * Layout, little-endian:
 *   "NSB1" | version u8 (1) | key_mode u8 | 2 reserved | key_check [16] | entry_count u32
 *   entry_count x (path_len u16 | path utf8 | blob_offset u64 | blob_len u64 | nonce [12])
 *   blobs
 * Each file is AES-256-GCM sealed (ciphertext then 16-byte tag) with a random nonce and its path
 * as AAD. key_check is the tag of an empty message under a zero nonce with "nsbundle-keycheck" as
 * AAD. key_mode 1 means the host supplies the key (`runtime_set_bundle_key`).
 */
export const KEY_MODE_CUSTOM = 1;

const MAGIC = Buffer.from("NSB1", "ascii");
const VERSION = 1;
const KEY_CHECK_AAD = Buffer.from("nsbundle-keycheck", "ascii");

function seal(key: Buffer, nonce: Buffer, aad: Buffer, plaintext: Buffer): Buffer {
	const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
	cipher.setAAD(aad);
	const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
	return Buffer.concat([body, cipher.getAuthTag()]);
}

/**
 * Seals `files` (paths relative to the app folder, `/`-separated) into `output` with `key`
 * (32 bytes).
 */
export function writeBundle(
	appDir: string,
	files: string[],
	output: string,
	key: Buffer,
): void {
	if (key.length !== 32) {
		throw new Error("The bundle key must be 32 bytes.");
	}
	const sorted = [...files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	const entries: Buffer[] = [];
	const blobs: Buffer[] = [];
	let offset = BigInt(0);
	for (const rel of sorted) {
		const name = Buffer.from(rel, "utf8");
		if (name.length > 0xffff) {
			throw new Error(`Path too long for app.nsbundle: ${rel}`);
		}
		const nonce = crypto.randomBytes(12);
		const blob = seal(key, nonce, name, fs.readFileSync(path.join(appDir, rel)));
		const entry = Buffer.alloc(2 + name.length + 8 + 8 + 12);
		let p = entry.writeUInt16LE(name.length, 0);
		p += name.copy(entry, p);
		p = entry.writeBigUInt64LE(offset, p);
		p = entry.writeBigUInt64LE(BigInt(blob.length), p);
		nonce.copy(entry, p);
		entries.push(entry);
		blobs.push(blob);
		offset += BigInt(blob.length);
	}
	const header = Buffer.alloc(4 + 1 + 1 + 2 + 16 + 4);
	MAGIC.copy(header, 0);
	header.writeUInt8(VERSION, 4);
	header.writeUInt8(KEY_MODE_CUSTOM, 5);
	seal(key, Buffer.alloc(12), KEY_CHECK_AAD, Buffer.alloc(0)).copy(header, 8);
	header.writeUInt32LE(sorted.length, 24);
	fs.writeFileSync(output, Buffer.concat([header, ...entries, ...blobs]));
}

/** Marker before the host exe's 32-byte key slot (`BUNDLE_KEY_SLOT` in xbox/host/src/main.rs). */
const KEY_SLOT_MARKER = Buffer.from("NSXBOX:BUNDLEKEY", "ascii");

/** Writes `key` into the host exe's key slot, which it hands to the runtime before startup. */
export function patchHostKey(exe: string, key: Buffer): void {
	const image = fs.readFileSync(exe);
	const at = image.indexOf(KEY_SLOT_MARKER);
	if (at < 0) {
		throw new Error(
			`${path.basename(exe)} has no bundle key slot: this Xbox runtime is too old for source protection.`,
		);
	}
	if (image.indexOf(KEY_SLOT_MARKER, at + 1) >= 0) {
		throw new Error(`${path.basename(exe)} has more than one bundle key slot.`);
	}
	key.copy(image, at + KEY_SLOT_MARKER.length);
	fs.writeFileSync(exe, image);
}
