import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { assert } from "chai";
import * as tar from "tar";
import { HarmonyOSProjectService } from "../../../lib/services/harmonyos-project-service";
import { FileSystem } from "../../../lib/common/file-system";
import { injector } from "../../../lib/common/yok";
import * as stubs from "../../stubs";
import { failure } from "./fake-hdc";

const PACKAGE = "@nativescript/harmonyos";

function write(dir: string, files: Record<string, unknown>): void {
	for (const [file, content] of Object.entries(files)) {
		const target = path.join(dir, file);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(
			target,
			typeof content === "string" ? content : JSON.stringify(content),
		);
	}
}

describe("HarmonyOSProjectService", () => {
	let root: string;
	let project: any;
	let platform: string;
	let resources: string;
	let framework: string;
	let service: HarmonyOSProjectService;
	let logger: stubs.LoggerStub;
	let tools: string[];
	let plugins: { name: string; fullPath: string }[];
	let previous: { deveco: string; resolve: typeof injector.resolve };

	const json = (file: string) =>
		JSON.parse(fs.readFileSync(path.join(platform, file), "utf8"));

	beforeEach(async () => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-harmonyos-project-"));
		platform = path.join(root, "platforms", "harmonyos");
		resources = path.join(root, "App_Resources", "HarmonyOS");
		framework = path.join(root, "node_modules", PACKAGE, "framework");
		project = {
			projectDir: root,
			projectName: "demo",
			projectId: "org.nativescript.demo",
			projectIdentifiers: { harmonyos: "org.nativescript.demo" },
			platformsDir: path.join(root, "platforms"),
			appResourcesDirectoryPath: path.join(root, "App_Resources"),
		};
		tools = [];
		plugins = [];
		const element = (name: string) => ({ string: [{ name, value: "x" }] });
		write(framework, {
			"project/AppScope/app.json5":
				"{ app: { bundleName: 'x', versionCode: 1 } }",
			"project/AppScope/resources/base/element/string.json":
				element("app_name"),
			"project/entry/src/main/resources/base/element/string.json":
				element("ability_label"),
			"project/build-profile.json5": {
				app: {
					signingConfigs: [],
					products: [{ name: "default", signingConfig: "default" }],
				},
			},
			"project/entry/build-profile.json5": {},
			"project/entry/oh-package.json5": { name: "entry", dependencies: {} },
			"project/entry/src/main/module.json5": "template",
			"project/entry/src/main/ets/entryability/EntryAbility.ets": "template",
			"project/oh-package.json5": {},
			"project/hvigor/hvigor-config.json5": {},
			"runtime/arm64/libnativescript.so": "runtime",
			"runtime/arm64/metadata.bin": "metadata",
			"runtime/x64/libnativescript.so": "runtime x64",
			"runtime/x64/metadata.bin": "metadata x64",
			"App_Resources/HarmonyOS/AppScope/app.json5":
				"{ app: { versionCode: 7 } }",
		});
		const deveco = path.join(root, "deveco");
		write(deveco, {
			"sdk/default/sdk-pkg.json": {
				data: { platformVersion: "6.0.1", apiVersion: "21" },
			},
		});
		previous = { deveco: process.env.DEVECO_HOME, resolve: injector.resolve };
		process.env.DEVECO_HOME = deveco;
		injector.resolve = <any>(
			((name: string) =>
				name === "pluginsService"
					? { getAllProductionPlugins: () => plugins }
					: previous.resolve.call(injector, name))
		);

		logger = new stubs.LoggerStub();
		service = new HarmonyOSProjectService(
			new FileSystem(<any>{ resolve: () => ({}) }),
			<any>{ getRuntimePackage: () => ({ name: PACKAGE, version: "0.1.0" }) },
			<any>{},
			logger,
			<any>{
				spawnFromEvent: async (command: string, args: string[]) => {
					tools.push(`${path.basename(command, ".bat")} ${args[0]}`);
					if (args[0] === "install") {
						fs.mkdirSync(path.join(platform, "oh_modules"), {
							recursive: true,
						});
					}
					if (args[0] === "assembleHap") {
						write(path.join(platform, "entry/build/default/outputs/default"), {
							"entry-default-unsigned.hap": "unsigned",
						});
					}
					if (args[0] === "assembleApp") {
						write(path.join(platform, "build/outputs/default"), {
							"demo-default-unsigned.app": "unsigned",
							"demo-default-signed.app": "signed",
						});
					}
					return { exitCode: 0, stdout: "", stderr: "" };
				},
			},
		);
		await service.createProject(framework, "0.1.0", project);
	});

	afterEach(() => {
		injector.resolve = previous.resolve;
		if (previous.deveco === undefined) {
			delete process.env.DEVECO_HOME;
		} else {
			process.env.DEVECO_HOME = previous.deveco;
		}
		fs.rmSync(root, { recursive: true, force: true });
	});

	const build = (release = false, arch?: string) => {
		service.prepareAppResources(project);
		return service.buildProject(platform, project, { release, arch });
	};

	it("adds default App_Resources, and writes the app's values into the project", async () => {
		await build();
		assert.isTrue(fs.existsSync(path.join(resources, "AppScope/app.json5")));
		assert.deepEqual(json("AppScope/app.json5"), {
			app: { versionCode: 7, bundleName: "org.nativescript.demo" },
		});
		assert.deepEqual(
			json("entry/src/main/resources/base/element/string.json").string,
			[{ name: "ability_label", value: "demo" }],
		);
		assert.equal(
			json("build-profile.json5").app.products[0].targetSdkVersion,
			"6.0.1(21)",
		);
		assert.equal(json("oh-package.json5").modelVersion, "6.0.1");
		assert.equal(
			fs.readFileSync(
				path.join(platform, "entry/libs/arm64-v8a/libnativescript.so"),
				"utf8",
			),
			"runtime",
		);
		assert.equal(
			fs.readFileSync(
				path.join(platform, "build/outputs/debug/demo.hap"),
				"utf8",
			),
			"unsigned",
		);
		assert.include(logger.warnOutput, "is not signed");
	});

	it("installs packages again only when they change", async () => {
		await build();
		await build();
		assert.deepEqual(tools, [
			"ohpm install",
			"hvigorw assembleHap",
			"hvigorw assembleHap",
		]);
		write(resources, {
			"entry/oh-package.json5": { dependencies: { "@ohos/lottie": "2.0.0" } },
		});
		await build();
		assert.equal(tools[3], "ohpm install");
	});

	it("makes the signed .app for a release", async () => {
		await build(true);
		assert.equal(
			fs.readFileSync(
				path.join(platform, "build/outputs/release/demo.app"),
				"utf8",
			),
			"signed",
		);
	});

	it("lays App_Resources over the project, and takes back what's removed", async () => {
		const added = "entry/src/main/ets/demo/Extra.ets";
		const replaced = "entry/src/main/module.json5";
		write(resources, { [added]: "extra", [replaced]: "own", "src/a.c": "" });
		await service.prepareAppResources(project);
		const read = (file: string) =>
			fs.readFileSync(path.join(platform, file), "utf8");
		assert.equal(read(added), "extra");
		assert.equal(read(replaced), "own");
		assert.isFalse(fs.existsSync(path.join(platform, "src")));

		fs.rmSync(path.join(resources, added));
		fs.rmSync(path.join(resources, replaced));
		await service.prepareAppResources(project);
		assert.isFalse(fs.existsSync(path.join(platform, added)));
		assert.equal(read(replaced), "template");
	});

	it("lets JavaScript load the app's ArkTS files and the plugins' packages", async () => {
		write(resources, { "entry/src/main/ets/demo/Extra.ets": "" });
		const plugin = path.join(root, "node_modules/@demo/lottie");
		const har = path.join(plugin, "platforms/harmonyos");
		write(har, {
			"oh-package.json5": "{ dependencies: { '@ohos/axios': '^2.0.0' } }",
		});
		write(root, { "har/package/oh-package.json5": "{ name: '@demo/lottie' }" });
		await tar.c(
			{
				gzip: true,
				cwd: path.join(root, "har"),
				file: path.join(har, "l.har"),
			},
			["package"],
		);
		plugins = [{ name: "@demo/lottie", fullPath: plugin }];
		await build();
		assert.deepEqual(json("entry/oh-package.json5").dependencies, {
			"@ohos/axios": "^2.0.0",
			"@demo/lottie": "file:./hars/demo_lottie-l.har",
			"libnativescript.so": "file:./src/main/cpp/types/libnativescript",
		});
		assert.isTrue(
			fs.existsSync(path.join(platform, "entry/hars/demo_lottie-l.har")),
		);
		assert.deepEqual(
			json("entry/build-profile.json5").buildOption.arkOptions.runtimeOnly,
			{
				sources: ["./src/main/ets/demo/Extra.ets"],
				packages: ["@ohos/axios", "@demo/lottie"],
			},
		);
	});

	it("keeps the signing DevEco Studio added, unless App_Resources has its own", async () => {
		await build();
		const profile = json("build-profile.json5");
		profile.app.signingConfigs = [{ name: "deveco" }];
		write(platform, { "build-profile.json5": profile });
		await build();
		assert.deepEqual(json("build-profile.json5").app.signingConfigs, [
			{ name: "deveco" },
		]);
		write(resources, { "signing.json5": "{ name: 'team' }" });
		await build();
		const { signingConfigs, products } = json("build-profile.json5").app;
		assert.deepEqual(signingConfigs, [{ name: "team" }]);
		assert.equal(products[0].signingConfig, "team");
	});

	it("rejects ids HarmonyOS doesn't accept", async () => {
		project.projectIdentifiers.harmonyos = "org.my-company.demo";
		assert.include(await failure(build()), "can't be a HarmonyOS bundle name");
	});

	it("takes over the project files of another runtime", async () => {
		const ets = "entry/src/main/ets/nativescript";
		write(framework, { [`project/${ets}/Old.ets`]: "old" });
		service.prepareAppResources(project);
		fs.rmSync(path.join(framework, "project", ets, "Old.ets"));
		write(framework, {
			[`project/${ets}/New.ets`]: "new",
			"project/entry/src/main/module.json5": "newer",
		});
		service.prepareAppResources(project);
		const read = (file: string) =>
			fs.readFileSync(path.join(platform, file), "utf8");
		assert.equal(read(`${ets}/New.ets`), "new");
		assert.equal(read("entry/src/main/module.json5"), "newer");
		assert.isFalse(fs.existsSync(path.join(platform, ets, "Old.ets")));
	});

	it("builds for one architecture at a time", async () => {
		const read = (file: string) =>
			fs.readFileSync(path.join(platform, file), "utf8");
		const metadata = "entry/src/main/resources/resfile/metadata.bin";
		write(resources, {
			"entry/libs/arm64-v8a/libown.so": "own",
			"entry/libs/x86_64/libown.so": "own x64",
		});
		await build();
		assert.deepEqual(fs.readdirSync(path.join(platform, "entry/libs")), [
			"arm64-v8a",
		]);
		assert.equal(read("entry/libs/arm64-v8a/libown.so"), "own");
		assert.equal(read(metadata), "metadata");

		const changes: any = {};
		await service.checkForChanges(changes, { arch: "arm64" }, project);
		assert.isUndefined(changes.nativeChanged);
		await service.checkForChanges(changes, { arch: "x64" }, project);
		assert.isTrue(changes.nativeChanged);

		await build(false, "x64");
		assert.isFalse(fs.existsSync(path.join(platform, "entry/libs/arm64-v8a")));
		assert.equal(read("entry/libs/x86_64/libnativescript.so"), "runtime x64");
		assert.equal(read("entry/libs/x86_64/libown.so"), "own x64");
		assert.equal(read(metadata), "metadata x64");
		assert.include(await failure(build(false, "x86")), "expected arm64 or x64");
	});

	it("builds again when another runtime is installed", async () => {
		await build();
		const changes: any = {};
		await service.checkForChanges(changes, {}, project);
		assert.isUndefined(changes.nativeChanged);
		write(framework, { "runtime/arm64/libnativescript.so": "another" });
		await service.checkForChanges(changes, {}, project);
		assert.isTrue(changes.nativeChanged);
	});
});
