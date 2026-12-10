import { Contract } from "../../common/di/contract";

/**
 * sha1 hashes of plugins' native files computed earlier in the same prepare,
 * so a later step does not read the same files again. Cleared when a prepare
 * starts; each hash is served once.
 */
@Contract()
export abstract class NativeFileHashesMemo {
	abstract clear(): void;

	abstract remember(filePath: string, sha1: string): void;

	abstract take(filePath: string): string | undefined;
}
