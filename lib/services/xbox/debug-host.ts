import * as fs from "fs";

/**
 * The Xbox host's debug flag: the byte after this marker in NativeScriptXbox.exe. The runtime
 * ships the exe as a release host; a debug stage's copy is set, so the runtime loads modules
 * from the Vite dev server, like a Windows app's devtools DLL in Debug.
 */
const DEBUG_HOST_MARKER = Buffer.from("NSXBOX:DEBUGHOST", "ascii");

function slotOffset(image: Buffer): number {
	const at = image.indexOf(DEBUG_HOST_MARKER);
	if (at < 0 || image.indexOf(DEBUG_HOST_MARKER, at + 1) >= 0) {
		return -1;
	}
	return at + DEBUG_HOST_MARKER.length;
}

/** Whether the host exe has the debug flag (Xbox runtimes after 0.1.0-alpha.4). */
export function hasDebugHostSlot(exe: string): boolean {
	try {
		return slotOffset(fs.readFileSync(exe)) >= 0;
	} catch {
		return false;
	}
}

/** Sets the host exe's debug flag in place. False when the exe has no flag. */
export function markDebugHost(exe: string, debug: boolean): boolean {
	const image = fs.readFileSync(exe);
	const offset = slotOffset(image);
	if (offset < 0) {
		return false;
	}
	const value = debug ? 1 : 0;
	if (image[offset] !== value) {
		image[offset] = value;
		fs.writeFileSync(exe, image);
	}
	return true;
}
