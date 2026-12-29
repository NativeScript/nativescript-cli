import * as crypto from "crypto";
import * as path from "path";
import type { FileSystem } from "../contracts/file-system";
import type { PluginHook } from "./plugin-hooks";

export const LOCK_FILE_NAME = "nativescript-lock.json";

export interface LockedHook {
	type: string;
	/** Older CLIs wrote lock files without it. */
	script?: string;
	hash: string;
}

export interface LockedPlugin {
	name: string;
	hooks: LockedHook[];
}

export function getHooksLockPath(projectDir: string): string {
	return path.join(projectDir, LOCK_FILE_NAME);
}

/** @returns undefined when the project has no lock file. */
export function readHooksLock(
	fs: FileSystem,
	projectDir: string,
): LockedPlugin[] | undefined {
	const lockPath = getHooksLockPath(projectDir);
	if (!fs.exists(lockPath)) {
		return undefined;
	}

	let lock: unknown;
	try {
		lock = JSON.parse(fs.readText(lockPath));
	} catch {
		lock = undefined;
	}
	if (!Array.isArray(lock)) {
		throw new Error(`Failed to read or parse ${LOCK_FILE_NAME} at ${lockPath}`);
	}

	return lock;
}

export function getHookHash(fs: FileSystem, scriptPath: string): string {
	return crypto
		.createHash("sha256")
		.update(fs.readFile(scriptPath))
		.digest("hex");
}

/** @param hook Must have its `fullPath` set. */
export function checkLockedHook(
	fs: FileSystem,
	lock: LockedPlugin[],
	pluginName: string,
	hook: PluginHook,
): "match" | "changed" | "unlisted" {
	const plugin = lock.find(({ name }) => name === pluginName);
	const locked = (plugin?.hooks ?? []).filter(
		({ type, script }) =>
			type === hook.type && (script === undefined || script === hook.script),
	);
	if (!locked.length) {
		return "unlisted";
	}

	const hash = getHookHash(fs, hook.fullPath);
	return locked.some((candidate) => candidate.hash === hash)
		? "match"
		: "changed";
}
