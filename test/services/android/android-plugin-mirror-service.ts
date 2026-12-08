import { assert } from "chai";
import * as path from "path";
import { mkdtempSync, statSync, utimesSync } from "fs";
import { tmpdir } from "os";
import { Yok } from "../../../lib/common/yok";
import { FileSystem } from "../../../lib/common/file-system";
import { provide } from "../../../lib/common/di";
import { AndroidPluginMirrorService } from "../../../lib/contracts/internal/android-plugin-mirror-service";
import { AndroidPluginMirrorServiceImpl } from "../../../lib/services/android/android-plugin-mirror-service";
import { NativeFileHashesMemo } from "../../../lib/contracts/internal/native-file-hashes-memo";
import { NativeFileHashesMemoImpl } from "../../../lib/services/native-file-hashes-memo";
import { IFileSystem } from "../../../lib/common/declarations";
import { IAndroidPluginMirror } from "../../../lib/definitions/android-plugin-migrator";
import * as stubs from "../../stubs";

describe("androidPluginMirrorService", () => {
	let fs: IFileSystem;
	let mirrorService: AndroidPluginMirrorService;
	let packageDir: string;
	let mirrorsRoot: string;
	let mirror: IAndroidPluginMirror;

	const upstream = (...parts: string[]) => path.join(packageDir, ...parts);
	const mirrored = (...parts: string[]) =>
		path.join(mirror.mirrorDir, ...parts);
	const mtimeOf = (file: string) => statSync(file).mtime.getTime();
	const setMtime = (file: string, seconds: number) =>
		utimesSync(file, seconds, seconds);

	beforeEach(() => {
		const injector = new Yok();
		injector.register("injector", injector);
		injector.register("fs", FileSystem);
		injector.register("logger", stubs.LoggerStub);
		injector.register([
			provide(NativeFileHashesMemo, NativeFileHashesMemoImpl),
			provide(AndroidPluginMirrorService, AndroidPluginMirrorServiceImpl),
		]);
		fs = injector.resolve("fs");
		mirrorService = injector.get(AndroidPluginMirrorService);

		const root = mkdtempSync(path.join(tmpdir(), "plugin-mirror-"));
		packageDir = path.join(root, "node_modules", "@foo", "plugin-x");
		mirrorsRoot = path.join(root, "platforms", "android", ".ns-plugins");
		mirror = {
			pluginName: "@foo/plugin-x",
			packageDir,
			mirrorDir: path.join(mirrorsRoot, "foo_plugin_x"),
			excludedNativeFiles: ["plugin_x.aar"],
		};

		fs.writeJson(upstream("package.json"), { name: "@foo/plugin-x" });
		fs.writeFile(upstream("README.md"), "not mirrored");
		fs.writeFile(upstream("platforms", "android", "include.gradle"), "a");
		fs.writeFile(upstream("platforms", "android", "libs", "x.jar"), "jar");
		fs.writeFile(upstream("platforms", "android", "plugin_x.aar"), "stale");
		fs.writeFile(upstream("platforms", "ios", "Podfile"), "not mirrored");
		for (const file of [
			upstream("package.json"),
			upstream("platforms", "android", "include.gradle"),
			upstream("platforms", "android", "libs", "x.jar"),
		]) {
			setMtime(file, 1_000_000);
		}
	});

	it("copies package.json and platforms/android, keeping upstream mtimes", () => {
		assert.deepStrictEqual(mirrorService.syncMirrors(mirrorsRoot, [mirror]), [
			"@foo/plugin-x",
		]);

		assert.deepStrictEqual(fs.readJson(mirrored("package.json")), {
			name: "@foo/plugin-x",
		});
		assert.equal(
			fs.readText(mirrored("platforms", "android", "include.gradle")),
			"a",
		);
		assert.equal(
			fs.readText(mirrored("platforms", "android", "libs", "x.jar")),
			"jar",
		);
		assert.equal(
			mtimeOf(mirrored("platforms", "android", "libs", "x.jar")),
			1_000_000_000,
		);
		assert.isFalse(fs.exists(mirrored("README.md")));
		assert.isFalse(fs.exists(mirrored("platforms", "ios")));
		assert.isFalse(fs.exists(mirrored("platforms", "android", "plugin_x.aar")));
	});

	it("only rewrites files whose upstream content changed", () => {
		mirrorService.syncMirrors(mirrorsRoot, [mirror]);
		fs.writeFile(
			mirrored("platforms", "android", "include.gradle"),
			"rewritten by the CLI",
		);
		setMtime(upstream("package.json"), 2_000_000);

		assert.deepStrictEqual(
			mirrorService.syncMirrors(mirrorsRoot, [mirror]),
			[],
		);
		assert.equal(mtimeOf(mirrored("package.json")), 1_000_000_000);
		assert.equal(
			fs.readText(mirrored("platforms", "android", "include.gradle")),
			"rewritten by the CLI",
		);

		fs.writeFile(upstream("platforms", "android", "include.gradle"), "b");
		setMtime(upstream("platforms", "android", "include.gradle"), 3_000_000);

		assert.deepStrictEqual(mirrorService.syncMirrors(mirrorsRoot, [mirror]), [
			"@foo/plugin-x",
		]);
		assert.equal(
			fs.readText(mirrored("platforms", "android", "include.gradle")),
			"b",
		);
		assert.equal(
			mtimeOf(mirrored("platforms", "android", "include.gradle")),
			3_000_000_000,
		);
		assert.equal(
			mtimeOf(mirrored("platforms", "android", "libs", "x.jar")),
			1_000_000_000,
		);
	});

	it("restores a mirrored file that was deleted", () => {
		mirrorService.syncMirrors(mirrorsRoot, [mirror]);
		fs.deleteFile(mirrored("platforms", "android", "libs", "x.jar"));

		assert.deepStrictEqual(mirrorService.syncMirrors(mirrorsRoot, [mirror]), [
			"@foo/plugin-x",
		]);
		assert.equal(
			fs.readText(mirrored("platforms", "android", "libs", "x.jar")),
			"jar",
		);
	});

	it("deletes files removed upstream but keeps files the CLI added", () => {
		mirrorService.syncMirrors(mirrorsRoot, [mirror]);
		fs.writeFile(mirrored("platforms", "android", "foo_plugin_x.aar"), "built");
		fs.deleteDirectory(upstream("platforms", "android", "libs"));

		assert.deepStrictEqual(mirrorService.syncMirrors(mirrorsRoot, [mirror]), [
			"@foo/plugin-x",
		]);
		assert.isFalse(fs.exists(mirrored("platforms", "android", "libs")));
		assert.equal(
			fs.readText(mirrored("platforms", "android", "foo_plugin_x.aar")),
			"built",
		);
	});

	it("recopies a file whose content changed without changing its size or mtime", () => {
		mirrorService.syncMirrors(mirrorsRoot, [mirror]);
		const includeGradle = upstream("platforms", "android", "include.gradle");
		fs.writeFile(includeGradle, "b");
		setMtime(includeGradle, 1_000_000);

		const changed = mirrorService.syncMirrors(mirrorsRoot, [mirror]);

		assert.deepStrictEqual(changed, ["@foo/plugin-x"]);
		assert.equal(
			fs.readText(mirrored("platforms", "android", "include.gradle")),
			"b",
		);
	});

	it("follows a file that turned into a directory upstream", () => {
		const config = upstream("platforms", "android", "assets", "config");
		fs.writeFile(config, "file");
		mirrorService.syncMirrors(mirrorsRoot, [mirror]);
		fs.deleteFile(config);
		fs.writeFile(path.join(config, "settings.json"), "{}");

		assert.deepStrictEqual(mirrorService.syncMirrors(mirrorsRoot, [mirror]), [
			"@foo/plugin-x",
		]);
		assert.equal(
			fs.readText(
				mirrored("platforms", "android", "assets", "config", "settings.json"),
			),
			"{}",
		);
	});

	it("follows a directory that turned into a file upstream", () => {
		const config = upstream("platforms", "android", "assets", "config");
		fs.writeFile(path.join(config, "settings.json"), "{}");
		mirrorService.syncMirrors(mirrorsRoot, [mirror]);
		fs.deleteDirectory(config);
		fs.writeFile(config, "file");

		assert.deepStrictEqual(mirrorService.syncMirrors(mirrorsRoot, [mirror]), [
			"@foo/plugin-x",
		]);
		assert.equal(
			fs.readText(mirrored("platforms", "android", "assets", "config")),
			"file",
		);
	});

	describe("an interrupted sync", () => {
		const interruptSync = () => {
			const copyFile = fs.copyFile;
			fs.copyFile = function (source: string, destination: string) {
				if (path.basename(source) === "zzz.txt") {
					throw new Error("interrupted");
				}
				return copyFile.call(this, source, destination);
			};
			fs.writeFile(upstream("platforms", "android", "zzz.txt"), "z");
			try {
				assert.throws(
					() => mirrorService.syncMirrors(mirrorsRoot, [mirror]),
					"interrupted",
				);
			} finally {
				fs.copyFile = copyFile;
			}
		};
		const assertRecovers = () => {
			assert.deepStrictEqual(mirrorService.syncMirrors(mirrorsRoot, [mirror]), [
				"@foo/plugin-x",
			]);
			assert.deepStrictEqual(
				mirrorService.syncMirrors(mirrorsRoot, [mirror]),
				[],
			);
		};
		let config: string;

		beforeEach(() => {
			config = upstream("platforms", "android", "assets", "config");
		});

		it("recovers when a file turned into a directory upstream", () => {
			fs.writeFile(config, "file");
			mirrorService.syncMirrors(mirrorsRoot, [mirror]);
			fs.deleteFile(config);
			fs.writeFile(path.join(config, "settings.json"), "{}");
			interruptSync();

			assertRecovers();

			assert.equal(
				fs.readText(
					mirrored("platforms", "android", "assets", "config", "settings.json"),
				),
				"{}",
			);
		});

		it("recovers when a directory turned into a file upstream", () => {
			fs.writeFile(path.join(config, "settings.json"), "{}");
			mirrorService.syncMirrors(mirrorsRoot, [mirror]);
			fs.deleteDirectory(config);
			fs.writeFile(config, "file");
			interruptSync();

			assertRecovers();

			assert.equal(
				fs.readText(mirrored("platforms", "android", "assets", "config")),
				"file",
			);
		});

		it("does not leave files behind that upstream removed before the next sync", () => {
			mirrorService.syncMirrors(mirrorsRoot, [mirror]);
			const extra = upstream("platforms", "android", "libs", "extra.aar");
			fs.writeFile(extra, "extra");
			interruptSync();
			fs.deleteFile(extra);

			assertRecovers();

			assert.isFalse(
				fs.exists(mirrored("platforms", "android", "libs", "extra.aar")),
			);
		});
	});

	describe("onChanged", () => {
		let changed: string[];
		const onChanged = ({ pluginName }: IAndroidPluginMirror) => {
			changed.push(pluginName);
		};

		beforeEach(() => {
			changed = [];
		});

		it("is called once the files of a changed mirror are in place", () => {
			mirrorService.syncMirrors(mirrorsRoot, [mirror], (syncedMirror) => {
				onChanged(syncedMirror);
				assert.equal(
					fs.readText(mirrored("platforms", "android", "include.gradle")),
					"a",
				);
			});

			assert.deepStrictEqual(changed, ["@foo/plugin-x"]);
		});

		it("is not called for an unchanged mirror", () => {
			mirrorService.syncMirrors(mirrorsRoot, [mirror]);

			mirrorService.syncMirrors(mirrorsRoot, [mirror], onChanged);

			assert.deepStrictEqual(changed, []);
		});

		it("is called again after it failed", () => {
			assert.throws(
				() =>
					mirrorService.syncMirrors(mirrorsRoot, [mirror], () => {
						throw new Error("failed");
					}),
				"failed",
			);

			assert.deepStrictEqual(
				mirrorService.syncMirrors(mirrorsRoot, [mirror], onChanged),
				["@foo/plugin-x"],
			);
			assert.deepStrictEqual(changed, ["@foo/plugin-x"]);
		});
	});

	it("removes the mirrors of plugins that are gone", () => {
		mirrorService.syncMirrors(mirrorsRoot, [mirror]);
		assert.isTrue(fs.exists(mirror.mirrorDir));

		mirrorService.syncMirrors(mirrorsRoot, []);

		assert.isFalse(fs.exists(mirror.mirrorDir));
		assert.isTrue(fs.exists(packageDir));
	});

	describe("a mirror directory another package used", () => {
		const builtAar = () => mirrored("platforms", "android", "foo_plugin_x.aar");
		const otherPackage = () => {
			const otherPackageDir = path.join(
				path.dirname(path.dirname(packageDir)),
				"@bar",
				"plugin-x",
			);
			fs.writeJson(path.join(otherPackageDir, "package.json"), {
				name: "@bar/plugin-x",
			});
			fs.writeFile(
				path.join(otherPackageDir, "platforms", "android", "include.gradle"),
				"b",
			);
			return otherPackageDir;
		};

		it("drops the files the CLI added for the previous package", () => {
			mirrorService.syncMirrors(mirrorsRoot, [mirror]);
			fs.writeFile(builtAar(), "built for @foo/plugin-x");
			mirror = {
				pluginName: "@bar/plugin-x",
				packageDir: otherPackage(),
				mirrorDir: mirror.mirrorDir,
			};

			assert.deepStrictEqual(mirrorService.syncMirrors(mirrorsRoot, [mirror]), [
				"@bar/plugin-x",
			]);

			assert.isFalse(fs.exists(builtAar()));
			assert.isFalse(fs.exists(mirrored("platforms", "android", "libs")));
			assert.equal(
				fs.readText(mirrored("platforms", "android", "include.gradle")),
				"b",
			);
		});

		it("is reset when it does not record which package it holds", () => {
			fs.writeFile(builtAar(), "built by an unknown package");
			fs.writeJson(mirrored(".ns-mirror.json"), { files: {} });

			mirrorService.syncMirrors(mirrorsRoot, [mirror]);

			assert.isFalse(fs.exists(builtAar()));
			assert.equal(
				fs.readText(mirrored("platforms", "android", "include.gradle")),
				"a",
			);
		});

		it("keeps the files the CLI added while the package stays the same", () => {
			mirrorService.syncMirrors(mirrorsRoot, [mirror]);
			fs.writeFile(builtAar(), "built");

			assert.deepStrictEqual(
				mirrorService.syncMirrors(mirrorsRoot, [mirror]),
				[],
			);

			assert.equal(fs.readText(builtAar()), "built");
		});
	});

	it("never writes into the package", () => {
		const before = fs.enumerateFilesInDirectorySync(packageDir).map((file) => ({
			file,
			content: fs.readText(file),
			mtime: mtimeOf(file),
		}));

		mirrorService.syncMirrors(mirrorsRoot, [mirror]);
		fs.writeFile(mirrored("platforms", "android", "include.gradle"), "x");
		mirrorService.syncMirrors(mirrorsRoot, [mirror]);

		const after = fs.enumerateFilesInDirectorySync(packageDir).map((file) => ({
			file,
			content: fs.readText(file),
			mtime: mtimeOf(file),
		}));
		assert.deepStrictEqual(after, before);
	});
});
