import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as xcode from "nativescript-dev-xcode";
import { FileSystem } from "../lib/common/file-system";
import { IOSProjectService } from "../lib/services/ios-project-service";

describe("iOSProjectService getRootGroup", () => {
	let root: string;
	let projectDir: string;
	let sourcesDir: string;
	let cwd: string;

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "native-source-"));
		projectDir = path.join(root, "apps", "app");
		sourcesDir = path.join(root, "libs", "native");
		fs.mkdirSync(projectDir, { recursive: true });
		fs.mkdirSync(sourcesDir, { recursive: true });
		fs.writeFileSync(path.join(sourcesDir, "Source.swift"), "");
		cwd = process.cwd();
		process.chdir(root);
	});

	afterEach(() => {
		process.chdir(cwd);
		fs.rmSync(root, { recursive: true, force: true });
	});

	const getFiles = async (rootPath: string): Promise<string[]> => {
		const proto = <any>IOSProjectService.prototype;
		const { files } = await proto.getRootGroup.call(
			{ $fs: new FileSystem(<any>{}) },
			"Native",
			rootPath,
			projectDir,
		);
		return files.map((file: string) => fs.realpathSync(file));
	};

	const expectedSource = () =>
		fs.realpathSync(path.join(sourcesDir, "Source.swift"));

	it("resolves a glob against the project, not the working directory", async () => {
		assert.deepEqual(await getFiles("../../libs/native/*.swift"), [
			expectedSource(),
		]);
	});

	it("keeps an absolute glob as it is", async () => {
		assert.deepEqual(await getFiles(path.join(sourcesDir, "*.swift")), [
			expectedSource(),
		]);
	});

	it("resolves a folder against the project, not the working directory", async () => {
		assert.deepEqual(await getFiles("../../libs/native"), [expectedSource()]);
	});

	const prepare = async (rootPath: string) => {
		const groupPaths: string[] = [];
		const groupFiles: string[] = [];
		const searchPaths: string[] = [];
		const warnings: string[] = [];
		const proto = <any>IOSProjectService.prototype;
		await proto.prepareNativeSourceCode.call(
			{
				$fs: new FileSystem(<any>{}),
				$logger: { warn: (message: string) => warnings.push(message) },
				getRootGroup: proto.getRootGroup,
				savePbxProj: () => {},
				createPbxProj: () => ({
					addPbxGroup: (files: string[], name: string, groupPath: string) => {
						groupPaths.push(groupPath);
						groupFiles.push(...files);
					},
					getFirstTarget: () => ({ uuid: "target" }),
					addToHeaderSearchPaths: (searchPath: string) =>
						searchPaths.push(searchPath),
				}),
			},
			"Native",
			rootPath,
			{ projectDir },
		);
		return {
			groupPaths,
			groupFiles: groupFiles.map((file) => fs.realpathSync(file)),
			searchPaths: searchPaths.map((searchPath) => fs.realpathSync(searchPath)),
			warnings,
		};
	};

	describe("pbxgroup", () => {
		[".", path.join("apps", "app")].forEach((workingDir) => {
			it(`keeps the configured folder as its key, run from ${workingDir}`, async () => {
				process.chdir(path.join(root, workingDir));

				const { groupPaths, groupFiles } = await prepare("../../libs/native");

				assert.deepEqual(groupPaths, ["../../libs/native"]);
				assert.deepEqual(groupFiles, [expectedSource()]);
			});
		});
	});

	describe("header search paths", () => {
		const searchPathsFor = async (rootPath: string) =>
			(await prepare(rootPath)).searchPaths;

		it("uses the folders of the headers a glob matches", async () => {
			const nested = path.join(sourcesDir, "nested");
			fs.mkdirSync(nested);
			fs.writeFileSync(path.join(nested, "One.h"), "");
			fs.writeFileSync(path.join(nested, "Two.h"), "");

			assert.deepEqual(
				await searchPathsFor("../../libs/native/**/*.{h,swift}"),
				[fs.realpathSync(nested)],
			);
		});

		it("adds nothing for a glob without headers", async () => {
			assert.deepEqual(await searchPathsFor("../../libs/native/*.swift"), []);
		});

		it("uses the folder itself, against the project", async () => {
			assert.deepEqual(await searchPathsFor("../../libs/native"), [
				fs.realpathSync(sourcesDir),
			]);
		});
	});

	describe("module map", () => {
		let headers: string;

		beforeEach(() => {
			headers = path.join(sourcesDir, "headers");
			fs.mkdirSync(headers);
			fs.writeFileSync(path.join(headers, "Header.h"), "");
		});

		it("warns when the headers a glob matches have no module map", async () => {
			const { warnings } = await prepare("../../libs/native/**/*.h");

			assert.lengthOf(warnings, 1);
		});

		it("finds a module map next to the headers a glob matches", async () => {
			fs.writeFileSync(path.join(headers, "module.modulemap"), "");

			const { warnings } = await prepare("../../libs/native/**/*.h");

			assert.deepEqual(warnings, []);
		});

		it("adds the folder of a module map a glob matches to the search paths", async () => {
			const modules = path.join(sourcesDir, "modules");
			fs.mkdirSync(modules);
			fs.writeFileSync(path.join(modules, "module.modulemap"), "");

			const { searchPaths, warnings } = await prepare(
				"../../libs/native/**/*.{h,modulemap}",
			);

			assert.deepEqual(searchPaths, [
				fs.realpathSync(headers),
				fs.realpathSync(modules),
			]);
			assert.deepEqual(warnings, []);
		});
	});
});

describe("iOSProjectService removeOldNativeSources", () => {
	const one = { name: "One", path: "native/one" };
	const two = { name: "Two", path: "native/two" };
	let projectDir: string;
	let projectRoot: string;
	let pbxProjPath: string;

	const defaultPath = "App_Resources/iOS/src";
	const service = (): any => ({
		__proto__: IOSProjectService.prototype,
		$fs: new FileSystem(<any>{}),
		$logger: { warn: () => {} },
		getPlatformData: () => ({ projectRoot }),
		createPbxProj: () => {
			const project = new xcode.project(pbxProjPath);
			project.parseSync();
			return project;
		},
		savePbxProj: (project: any) =>
			fs.writeFileSync(pbxProjPath, project.writeSync({})),
	});
	const prepare = (...sources: (typeof one)[]) =>
		service().prepareAppNativeSources(defaultPath, sources, { projectDir });
	const getSearchPaths = (): string[] =>
		Object.values<any>(
			service().createPbxProj().pbxXCBuildConfigurationSection(),
		)
			.flatMap(({ buildSettings }) => buildSettings?.HEADER_SEARCH_PATHS ?? [])
			.map((value) => value.replace(/["\\]/g, ""));
	/** The paths of the native sources that are compiled. */
	const getCompiled = (): string[] => {
		const { objects } = service().createPbxProj().hash.project;
		return Object.values<any>(objects.PBXSourcesBuildPhase)
			.flatMap(({ files }) => files ?? [])
			.map(({ value }) => {
				const buildFile = objects.PBXBuildFile[value];
				assert.isDefined(buildFile, "a build phase has a missing file");
				return String(objects.PBXFileReference[buildFile.fileRef].path);
			})
			.filter((file) => file.includes("native/"))
			.map((file) => file.replace(/^"|"$/g, "").replace("../../", ""))
			.sort();
	};

	beforeEach(() => {
		projectDir = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "old-native-source-")),
		);
		projectRoot = path.join(projectDir, "platforms", "ios");
		pbxProjPath = path.join(projectRoot, "app.xcodeproj", "project.pbxproj");
		fs.mkdirSync(path.dirname(pbxProjPath), { recursive: true });
		fs.copyFileSync(
			path.join(__dirname, "files", "project.pbxproj"),
			pbxProjPath,
		);
		for (const file of ["one/a.m", "one/sub/b.m", "two/a.m", "plugin/a.m"]) {
			const filePath = path.join(projectDir, "native", file);
			fs.mkdirSync(path.dirname(filePath), { recursive: true });
			fs.writeFileSync(filePath, "");
		}
	});

	afterEach(() => fs.rmSync(projectDir, { recursive: true, force: true }));

	it("stops compiling an entry the config no longer has", async () => {
		await prepare(one, two);
		assert.deepEqual(getCompiled(), [
			"native/one/a.m",
			"native/one/sub/b.m",
			"native/two/a.m",
		]);

		await prepare(two);
		assert.deepEqual(getCompiled(), ["native/two/a.m"]);
		assert.notInclude(fs.readFileSync(pbxProjPath, "utf8"), "native/one");

		await prepare();
		assert.isEmpty(getCompiled());
	});

	it("only compiles the new location of an entry that moved", async () => {
		await prepare(one);
		await prepare({ ...one, path: two.path });

		assert.deepEqual(getCompiled(), ["native/two/a.m"]);
	});

	it("keeps a plugin's file with the same name", async () => {
		await service().prepareNativeSourceCode("plugin", "native/plugin", {
			projectDir,
		});
		await prepare(two);
		await prepare();

		assert.deepEqual(getCompiled(), ["native/plugin/a.m"]);
	});

	it("keeps the search path of the default sources when an entry overlapped them", async () => {
		const header = path.join(projectDir, defaultPath, "a.h");
		fs.mkdirSync(path.dirname(header), { recursive: true });
		fs.writeFileSync(header, "");
		const searchPath = `$(SRCROOT)/../../${defaultPath}`;

		await prepare({ name: "Headers", path: `${defaultPath}/*.h` });
		assert.include(getSearchPaths(), searchPath);
		await prepare();
		assert.include(getSearchPaths(), searchPath);
	});

	it("removes an entry after a prepare that couldn't save the project", async () => {
		await prepare(one, two);
		const failing = Object.assign(service(), {
			savePbxProj: (project: any) => {
				project.writeSync({});
				throw new Error("disk full");
			},
		});
		assert.throws(
			() => failing.removeOldNativeSources([two], { projectDir }),
			"disk full",
		);

		await prepare(two);

		assert.deepEqual(getCompiled(), ["native/two/a.m"]);
	});
});
