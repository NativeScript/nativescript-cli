import * as path from "path";
import { NativeFileHashesMemo } from "../contracts/internal/native-file-hashes-memo";

export class NativeFileHashesMemoImpl implements NativeFileHashesMemo {
	private hashes = new Map<string, string>();

	public clear(): void {
		this.hashes.clear();
	}

	public remember(filePath: string, sha1: string): void {
		this.hashes.set(path.resolve(filePath), sha1);
	}

	public take(filePath: string): string | undefined {
		const key = path.resolve(filePath);
		const sha1 = this.hashes.get(key);
		this.hashes.delete(key);
		return sha1;
	}
}
