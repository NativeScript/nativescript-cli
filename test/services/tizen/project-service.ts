import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assert } from "chai";
import { TizenProjectService } from "../../../lib/services/tizen-project-service";
import { FileSystem } from "../../../lib/common/file-system";
import { injector } from "../../../lib/common/yok";
import { devKey } from "../../../lib/common/mobile/tizen/tizen-dev-channel";
import * as stubs from "../../stubs";
import { failure, withProfileDir } from "./fakes";

const PACKAGE = "@nativescript/tizen";

function write(dir: string, files: Record<string, string>): void {
	for (const [file, content] of Object.entries(files)) {
		const target = path.join(dir, file);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, content);
	}
}

function read(dir: string): Record<string, string> {
	const files: Record<string, string> = {};
	for (const name of fs.readdirSync(dir, { recursive: true }) as string[]) {
		const file = path.join(dir, name);
		if (fs.statSync(file).isFile()) {
			files[name.split(path.sep).join("/")] = fs.readFileSync(file, "utf8");
		}
	}
	return files;
}

describe("TizenProjectService", () => {
	let root: string;
	let project: any;
	let resources: string;
	let service: TizenProjectService;
	let signed: string[][];
	let signing: { exitCode: number; stdout: string };
	let generated: string[][];
	let restore: (() => void)[];
	let studio: string;

	beforeEach(async () => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-tizen-project-"));
		resources = path.join(root, "App_Resources", "Tizen");
		project = {
			projectDir: root,
			projectName: "Demo & co",
			projectId: "org.nativescript.demo",
			projectIdentifiers: { tizen: "org.nativescript.demo" },
			platformsDir: path.join(root, "platforms"),
			appResourcesDirectoryPath: path.join(root, "App_Resources"),
		};
		write(path.join(root, "node_modules", PACKAGE, "framework", "project"), {
			"tizen-manifest.xml": `<manifest package="__PACKAGE__" version="1.0.0"><ui-application appid="__PACKAGE__"><label>__NAME__</label></ui-application></manifest>`,
			"shared/res/icon.png": "icon",
			"bin/NativeScript.Tizen.dll": "app",
			"lib/libnativescript.so": "runtime",
			"res/metadata.bin": "metadata",
		});
		write(path.join(root, "plugin", "platforms", "tizen"), {
			"lib/libplugin.so": "plugin",
			"bin/Plugin.dll": "plugin",
		});
		write(path.join(root, "studio"), {
			"tools/sdb": "",
			"tools/sdb.exe": "",
			"sdk.info": `TIZEN_SDK_DATA_PATH=${path.join(root, "studio-data")}\n`,
		});
		write(path.join(root, "studio-data"), {
			"profile/profiles.xml": `<profiles active="mine" version="3.1"></profiles>`,
		});
		studio = process.env.TIZEN_STUDIO;
		process.env.TIZEN_STUDIO = path.join(root, "studio");

		restore = [withProfileDir(root)];
		const resolve = injector.resolve;
		injector.resolve = <any>((name: string, ...rest: any[]) =>
			name === "pluginsService"
				? {
						getAllProductionPlugins: () => [
							{ name: "plugin", fullPath: path.join(root, "plugin") },
						],
					}
				: resolve.call(injector, name, ...rest));
		restore.unshift(() => (injector.resolve = resolve));

		signed = [];
		generated = [];
		signing = { exitCode: 0, stdout: "Package File Location: demo.tpk" };
		service = new TizenProjectService(
			new FileSystem(<any>{ resolve: () => ({}) }),
			<any>{ getRuntimePackage: () => ({ name: PACKAGE, version: "0.1.0" }) },
			<any>{},
			new stubs.LoggerStub(),
			<any>{
				spawnFromEvent: async (command: string, args: string[]) => {
					if (/metadata-generator(\.exe)?$/.test(command)) {
						generated.push(args);
						const output = args[args.indexOf("-output-bin") + 1];
						fs.writeFileSync(output, "plugin metadata");
						return { exitCode: 0, stdout: "", stderr: "" };
					}
					signed.push(args.map((arg) => arg.replace(/^"(.*)"$/, "$1")));
					return { ...signing, stderr: "" };
				},
			},
		);
		await service.createProject("", "0.1.0", project);
		write(platform(), { "res/app/bundle.js": "1" });
	});

	afterEach(() => {
		restore.forEach((f) => f());
		if (studio === undefined) {
			delete process.env.TIZEN_STUDIO;
		} else {
			process.env.TIZEN_STUDIO = studio;
		}
		fs.rmSync(root, { recursive: true, force: true });
	});

	const platform = () => path.join(root, "platforms", "tizen");
	const build = async (release = false) => {
		service.prepareAppResources(project);
		await service.buildProject(platform(), project, { release });
		const output = path.join(platform(), "build/outputs");
		const tpk = path.join(
			output,
			release ? "release" : "debug",
			"Demo & co.tpk",
		);
		const files = read(path.join(platform(), "build/package"));
		const names = fs.readFileSync(tpk, "latin1");
		assert.deepEqual(
			Object.keys(files).filter((name) => !names.includes(name)),
			[],
		);
		return files;
	};

	it("packages the runtime, plugins, resources and the app", async () => {
		service.prepareAppResources(project);
		write(resources, {
			"shared/res/icon.png": "own icon",
			"lib/libown.so": "own",
		});
		const files = await build();
		assert.containsAllKeys(files, [
			"tizen-manifest.xml",
			"bin/NativeScript.Tizen.dll",
			"bin/Plugin.dll",
			"lib/libnativescript.so",
			"lib/libplugin.so",
			"lib/libown.so",
			"res/metadata.bin",
			"res/app/bundle.js",
		]);
		assert.equal(files["shared/res/icon.png"], "own icon");
		assert.include(
			files["tizen-manifest.xml"],
			`package="org.nativescript.demo" version="1.0.0"><ui-application appid="org.nativescript.demo"><label>Demo &amp; co<`,
		);
	});

	it("makes the metadata of a plugin's C library from its headers", async () => {
		const exe = process.platform === "win32" ? ".exe" : "";
		write(path.join(root, "node_modules", PACKAGE, "framework", "tools"), {
			[`${process.platform}-${process.arch}/metadata-generator${exe}`]: "",
		});
		write(path.join(root, "plugin", "platforms", "tizen"), {
			"include/plugin.h": "int plugin(void);",
		});
		const files = await build();
		assert.equal(files["res/metadata/plugin.bin"], "plugin metadata");
		assert.equal(files["lib/libplugin.so"], "plugin");
		assert.notProperty(files, "include/plugin.h");
		assert.include(generated[0], "--target=armv7-unknown-linux-gnueabi");
		const modulemap = generated[0]
			.find((arg) => arg.startsWith("-fmodule-map-file="))
			.split("=")[1];
		assert.include(fs.readFileSync(modulemap, "utf8"), 'link "libplugin.so"');
		await build();
		assert.lengthOf(generated, 1);
	});

	it("doesn't compile native code", async () => {
		write(path.join(root, "plugin", "platforms", "tizen"), {
			"src/plugin.c": "int plugin(void) { return 1; }",
		});
		assert.include(await failure(build()), "isn't compiled for TVs");
	});

	it("signs with the active certificate profile, or the project's", async () => {
		await build();
		project.nsConfig = { tizen: { certificateProfile: "store" } };
		await build(true);
		assert.deepEqual(
			signed.map((args) => args.slice(0, 6)),
			[
				["package", "-t", "tpk", "-s", "mine", "--"],
				["package", "-t", "tpk", "-s", "store", "--"],
			],
		);
	});

	it("reports what signing said", async () => {
		signing = { exitCode: 1, stdout: "Profile not found" };
		assert.include(await failure(build()), "Profile not found");
	});

	it("only lets debug builds be changed, each with an id of its own", async () => {
		const first = (await build())["res/dev"];
		const second = (await build())["res/dev"];
		assert.equal(first.split(" ")[0], devKey());
		assert.notEqual(first, second);
		assert.notProperty(await build(true), "res/dev");
	});

	it("builds again when the runtime changed", async () => {
		const changes = async () => {
			const info: any = { nativeChanged: false };
			await service.checkForChanges(info, {}, project);
			return info.nativeChanged;
		};
		assert.isFalse(await changes());
		await build();
		assert.isFalse(await changes());
		write(path.join(root, "node_modules", PACKAGE, "framework", "project"), {
			"lib/libnativescript.so": "newer",
		});
		assert.isTrue(await changes());
	});

	it("rejects ids that Tizen doesn't take", async () => {
		project.projectIdentifiers.tizen = "demo app";
		assert.include(await failure(build()), "tizen.id");
	});
});
