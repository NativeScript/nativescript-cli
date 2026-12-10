import * as path from "path";
import { createHash } from "crypto";
import { inject } from "../../common/di";
import { FileSystem } from "../../contracts/file-system";
import { AndroidPluginMirrorService } from "../../contracts/internal/android-plugin-mirror-service";
import { NativeFileHashesMemo } from "../../contracts/internal/native-file-hashes-memo";
import { Logger } from "../../contracts/logger";
import { IAndroidPluginMirror } from "../../definitions/android-plugin-migrator";
import { PACKAGE_JSON_FILE_NAME, PLATFORMS_DIR_NAME } from "../../constants";

interface IMirroredFile {
	sha1: string;
}

interface IMirrorManifest {
	/**
	 * The npm package the mirror holds. Mirror directories are named after
	 * aar names, which another package can take over.
	 */
	pluginName?: string;
	files: { [relativePath: string]: IMirroredFile };
}

const MIRROR_MANIFEST_FILE_NAME = ".ns-mirror.json";
const NATIVE_DIR = `${PLATFORMS_DIR_NAME}/android`;

/**
 * Keeps CLI-owned copies of plugins' Android files so prepare and build never
 * write into node_modules.
 *
 * The manifest records the upstream content of every copied file. Mirror
 * files are compared against it rather than against their own content because
 * the CLI rewrites some of them (include.gradle) and adds its own (the built
 * aar). Copies keep the upstream mtime, and files whose upstream content is
 * unchanged are never rewritten, so Gradle's path and mtime based inputs stay
 * up to date across syncs.
 *
 * A mirror has no manifest while a sync is changing it, so one that was
 * interrupted is started over.
 */
export class AndroidPluginMirrorServiceImpl implements AndroidPluginMirrorService {
	private fs = inject(FileSystem);
	private logger = inject(Logger);
	private nativeFileHashesMemo = inject(NativeFileHashesMemo);

	public syncMirrors(
		mirrorsRoot: string,
		mirrors: IAndroidPluginMirror[],
		onChanged?: (mirror: IAndroidPluginMirror) => void,
	): string[] {
		this.removeUnknownMirrors(mirrorsRoot, mirrors);

		return mirrors
			.filter((mirror) => this.syncMirror(mirror, onChanged))
			.map((mirror) => mirror.pluginName);
	}

	private removeUnknownMirrors(
		mirrorsRoot: string,
		mirrors: IAndroidPluginMirror[],
	): void {
		if (!this.fs.exists(mirrorsRoot)) {
			return;
		}

		const knownDirs = new Set(
			mirrors.map((mirror) => path.resolve(mirror.mirrorDir)),
		);
		for (const entry of this.fs.readDirectory(mirrorsRoot)) {
			const entryPath = path.join(mirrorsRoot, entry);
			if (!knownDirs.has(path.resolve(entryPath))) {
				this.logger.trace(`Removing unused plugin mirror ${entryPath}`);
				this.fs.deleteDirectory(entryPath);
			}
		}
	}

	private syncMirror(
		mirror: IAndroidPluginMirror,
		onChanged?: (mirror: IAndroidPluginMirror) => void,
	): boolean {
		const manifestPath = path.join(mirror.mirrorDir, MIRROR_MANIFEST_FILE_NAME);
		let previous = this.readManifest(manifestPath);
		let changed = false;
		const beginChange = () => {
			if (!changed) {
				this.fs.deleteFile(manifestPath);
				changed = true;
			}
		};
		// Files the CLI added (the built aar) are not in the manifest, so a
		// mirror taken over by another package would keep them.
		if (
			previous.pluginName !== mirror.pluginName &&
			this.fs.exists(mirror.mirrorDir)
		) {
			this.logger.trace(
				`Resetting plugin mirror ${mirror.mirrorDir} for ${mirror.pluginName}.`,
			);
			beginChange();
			this.fs.deleteDirectory(mirror.mirrorDir);
			previous = { files: {} };
		}

		const next: IMirrorManifest = {
			pluginName: mirror.pluginName,
			files: {},
		};
		const excluded = new Set(
			(mirror.excludedNativeFiles ?? []).map(
				(file) => `${NATIVE_DIR}/${toPosix(file)}`,
			),
		);
		const upstreamFiles = this.getUpstreamFiles(mirror.packageDir).filter(
			(relativePath) => !excluded.has(relativePath),
		);

		// Before copying, so a path that turned from a file into a directory (or
		// back) upstream is free when its replacement is copied.
		const upstream = new Set(upstreamFiles);
		for (const relativePath of Object.keys(previous.files)) {
			if (!upstream.has(relativePath)) {
				beginChange();
				this.deleteMirroredFile(mirror.mirrorDir, relativePath);
			}
		}

		for (const relativePath of upstreamFiles) {
			const source = path.join(mirror.packageDir, relativePath);
			const destination = path.join(mirror.mirrorDir, relativePath);
			const known = previous.files[relativePath];
			// Always hashed: some installers give every file the same fixed mtime, so a
			// same-size edit (a version bump in include.gradle) would look unchanged.
			const sha1 = this.getSha1(source);
			if (relativePath !== PACKAGE_JSON_FILE_NAME) {
				this.nativeFileHashesMemo.remember(source, sha1);
			}

			if (!known || known.sha1 !== sha1 || !this.fs.exists(destination)) {
				beginChange();
				const stat = this.fs.getFsStats(source);
				this.fs.deleteFile(destination);
				this.fs.copyFile(source, destination);
				// Read-only stores (pnpm, Nix, Bazel) ship 0444 files; the CLI rewrites
				// some mirrored files and replaces others on the next sync.
				this.fs.chmod(destination, stat.mode | 0o200);
				this.fs.utimes(destination, stat.atime, stat.mtime);
			}

			next.files[relativePath] = { sha1 };
		}

		if (changed) {
			onChanged?.(mirror);
		}

		const manifestContent = JSON.stringify(next, null, "\t");
		if (
			!this.fs.exists(manifestPath) ||
			this.fs.readText(manifestPath) !== manifestContent
		) {
			this.fs.writeFile(manifestPath, manifestContent);
		}

		return changed;
	}

	private getUpstreamFiles(packageDir: string): string[] {
		const files: string[] = [];
		if (this.fs.exists(path.join(packageDir, PACKAGE_JSON_FILE_NAME))) {
			files.push(PACKAGE_JSON_FILE_NAME);
		}

		const nativeDir = path.join(packageDir, NATIVE_DIR);
		if (this.fs.exists(nativeDir)) {
			for (const file of this.fs.enumerateFilesInDirectorySync(nativeDir)) {
				files.push(toPosix(path.relative(packageDir, file)));
			}
		}

		return files.sort();
	}

	private deleteMirroredFile(mirrorDir: string, relativePath: string): void {
		const filePath = path.join(mirrorDir, relativePath);
		this.fs.deleteFile(filePath);

		const root = path.resolve(mirrorDir);
		let dir = path.dirname(path.resolve(filePath));
		while (
			dir !== root &&
			dir.startsWith(root) &&
			this.fs.exists(dir) &&
			this.fs.isEmptyDir(dir)
		) {
			this.fs.deleteDirectory(dir);
			dir = path.dirname(dir);
		}
	}

	private readManifest(manifestPath: string): IMirrorManifest {
		try {
			if (this.fs.exists(manifestPath)) {
				const manifest = this.fs.readJson(manifestPath);
				if (manifest && manifest.files) {
					return manifest;
				}
			}
		} catch (err) {
			this.logger.trace(
				`Ignoring unreadable plugin mirror manifest ${manifestPath}: ${err}`,
			);
		}

		return { files: {} };
	}

	private getSha1(filePath: string): string {
		return createHash("sha1").update(this.fs.readFile(filePath)).digest("hex");
	}
}

function toPosix(filePath: string): string {
	return filePath.split(path.sep).join("/");
}
