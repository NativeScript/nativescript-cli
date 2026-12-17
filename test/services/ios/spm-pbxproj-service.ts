import { assert } from "chai";
import {
	mkdtempSync,
	mkdirSync,
	copyFileSync,
	readFileSync,
	writeFileSync,
} from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { Yok } from "../../../lib/common/yok";
import {
	SPMPbxprojServiceImpl,
	classifyVersion,
} from "../../../lib/services/ios/spm-pbxproj-service";
import { FileSystem } from "../../../lib/common/file-system";
import { IInjector } from "../../../lib/common/definitions/yok";

// the target that exists in test/files/project.pbxproj
const TARGET_NAME = "TNSBlank";
// its PBXFrameworksBuildPhase uuid in that fixture (a group is also named
// "Frameworks", so tests that strip the phase must key on the uuid)
const FRAMEWORKS_PHASE_ID = "858B83F418CA22B800AB12DE";
// its "Embed Frameworks" PBXCopyFilesBuildPhase uuid in that fixture
const EMBED_PHASE_ID = "85F5BDFC1A9363BE006B9701";

const remotePackage: IosSPMPackage = {
	name: "swift-numerics",
	libs: ["RealModule", "ComplexModule"],
	repositoryURL: "https://github.com/apple/swift-numerics.git",
	version: "1.0.0",
};

const localPackage: IosSPMPackage = {
	name: "LocalPkg",
	libs: ["LocalPkg"],
	path: "vendor/LocalPkg",
};

const dynamicPackage: IosSPMPackage = {
	name: "DynamicPkg",
	libs: ["DynamicProduct", "StaticProduct"],
	embed: ["DynamicProduct"],
	path: "vendor/DynamicPkg",
};

let warnings: string[] = [];

function createTestInjector(): IInjector {
	const injector = new Yok();
	warnings = [];
	injector.register("fs", FileSystem);
	injector.register("logger", {
		warn: (message: string) => warnings.push(message),
		trace: (): void => undefined,
		debug: (): void => undefined,
	});
	injector.register("xcode", require("nativescript-dev-xcode"));
	injector.register("spmPbxprojService", SPMPbxprojServiceImpl);
	return injector;
}

/** Creates a platform project root containing a copy of the fixture pbxproj. */
function createProjectRoot(): string {
	const projectRoot = mkdtempSync(path.join(tmpdir(), "spm-pbxproj-"));
	const xcodeprojPath = path.join(projectRoot, `${TARGET_NAME}.xcodeproj`);
	mkdirSync(xcodeprojPath);
	copyFileSync(
		path.join(__dirname, "..", "..", "files", "project.pbxproj"),
		path.join(xcodeprojPath, "project.pbxproj"),
	);
	return projectRoot;
}

function readPbxproj(projectRoot: string): string {
	return readFileSync(
		path.join(projectRoot, `${TARGET_NAME}.xcodeproj`, "project.pbxproj"),
		"utf8",
	);
}

function countOccurrences(contents: string, needle: string): number {
	return contents.split(needle).length - 1;
}

/** Removes a build phase from the fixture target: its section entry and its slot in buildPhases. */
function stripBuildPhase(projectRoot: string, phaseId: string, name: string) {
	const pbxPath = path.join(
		projectRoot,
		`${TARGET_NAME}.xcodeproj`,
		"project.pbxproj",
	);
	const stripped = readFileSync(pbxPath, "utf8")
		.replace(new RegExp(`^\\s*${phaseId} /\\* ${name} \\*/,\\n`, "m"), "")
		.replace(
			new RegExp(
				`^\\s*${phaseId} /\\* ${name} \\*/ = \\{[\\s\\S]*?\\};\\n`,
				"m",
			),
			"",
		);
	writeFileSync(pbxPath, stripped);
}

function parsePbxproj(projectRoot: string): any {
	const xcode = require("nativescript-dev-xcode");
	const project = new xcode.project(
		path.join(projectRoot, `${TARGET_NAME}.xcodeproj`, "project.pbxproj"),
	);
	project.parseSync();
	return project;
}

/** Adds a target with its own Frameworks phase to the fixture, returning its uuid. */
function addTarget(
	projectRoot: string,
	name: string,
	type: "app_extension" | "framework" | "watch_extension",
): string {
	const project = parsePbxproj(projectRoot);
	const target = project.addTarget(name, type, name);
	project.addBuildPhase(
		[],
		"PBXFrameworksBuildPhase",
		"Frameworks",
		target.uuid,
	);
	writeFileSync(
		path.join(projectRoot, `${TARGET_NAME}.xcodeproj`, "project.pbxproj"),
		project.writeSync(),
	);
	return target.uuid;
}

/** The comments of the files in a target's Embed Frameworks copy phases. */
function embeddedIn(project: any, targetId: string): string[] {
	const target = project.pbxNativeTargetSection()[targetId];
	const copyPhases = project.hash.project.objects["PBXCopyFilesBuildPhase"];
	return (target.buildPhases as any[])
		.map((phase) => copyPhases?.[phase.value])
		.filter((phase) => phase && String(phase.dstSubfolderSpec) === "10")
		.flatMap((phase) => phase.files ?? [])
		.map((file: any) => file.comment);
}

/** The uuids of the build files in the fixture target's "Embed Frameworks" phase. */
function embedPhaseFileUuids(project: any): string[] {
	const targets = project.pbxNativeTargetSection();
	const target =
		targets[
			Object.keys(targets).find(
				(key) => !key.endsWith("_comment") && targets[key].name === TARGET_NAME,
			)
		];
	const copyPhases = project.hash.project.objects["PBXCopyFilesBuildPhase"];
	const embedPhases = (target.buildPhases as any[])
		.map((phase) => copyPhases[phase.value])
		.filter((phase) => phase && String(phase.dstSubfolderSpec) === "10");
	assert.lengthOf(
		embedPhases,
		1,
		"the target should have exactly one Embed Frameworks phase",
	);
	return (embedPhases[0].files ?? []).map((file: any) => file.value);
}

describe("SPMPbxprojService", () => {
	let service: ISPMPbxprojService;
	let projectRoot: string;

	beforeEach(() => {
		service = createTestInjector().resolve("spmPbxprojService");
		projectRoot = createProjectRoot();
	});

	describe("classifyVersion", () => {
		const testCases: Array<{
			version: string;
			expected: Record<string, string>;
		}> = [
			{
				version: "1.0.0",
				expected: { kind: "exactVersion", version: "1.0.0" },
			},
			{
				version: "^2.5.0",
				expected: { kind: "upToNextMajorVersion", minimumVersion: "2.5.0" },
			},
			{
				version: "~3.1.0",
				expected: { kind: "upToNextMinorVersion", minimumVersion: "3.1.0" },
			},
			{
				version: ">=1.2.0 <2.0.0",
				expected: {
					kind: "versionRange",
					minimumVersion: "1.2.0",
					maximumVersion: "2.0.0",
				},
			},
			{ version: "main", expected: { kind: "branch", branch: "main" } },
			{
				version: "#5f03bfdc8cb6300ef8355695a3d27d11ba19f6a3",
				expected: {
					kind: "revision",
					revision: "5f03bfdc8cb6300ef8355695a3d27d11ba19f6a3",
				},
			},
		];

		testCases.forEach(({ version, expected }) => {
			it(`maps "${version}" to ${expected.kind}`, () => {
				assert.deepEqual(classifyVersion(version), expected);
			});
		});
	});

	describe("addPackages", () => {
		it("writes a remote package reference and links each of its libs", () => {
			const result = service.addPackages(projectRoot, [
				{ targetName: TARGET_NAME, package: remotePackage },
			]);

			assert.isTrue(result);
			const contents = readPbxproj(projectRoot);

			// the package reference itself, listed on the project
			assert.include(
				contents,
				'XCRemoteSwiftPackageReference "swift-numerics"',
				"expected a remote package reference section entry",
			);
			assert.include(contents, "repositoryURL = ");
			assert.include(contents, "https://github.com/apple/swift-numerics.git");
			assert.include(contents, "kind = exactVersion");
			assert.include(contents, "packageReferences = (");

			// one product dependency + build file + Frameworks entry per lib
			for (const lib of remotePackage.libs) {
				assert.include(
					contents,
					`productName = ${lib}`,
					`expected a product dependency for ${lib}`,
				);
				assert.include(
					contents,
					`${lib} in Frameworks`,
					`expected ${lib} in the Frameworks build phase`,
				);
			}
			assert.include(contents, "packageProductDependencies = (");
		});

		it("writes a local package reference relative to the project root", () => {
			const absolutePackagePath = path.join(projectRoot, "vendor", "LocalPkg");
			const result = service.addPackages(projectRoot, [
				{
					targetName: TARGET_NAME,
					package: { ...localPackage, path: absolutePackagePath },
				},
			]);

			assert.isTrue(result);
			const contents = readPbxproj(projectRoot);

			assert.include(
				contents,
				'XCLocalSwiftPackageReference "vendor/LocalPkg"',
				"expected the local package to be recorded by relative path",
			);
			assert.include(contents, "relativePath = ");
			assert.notInclude(
				contents,
				absolutePackagePath,
				"the absolute path must not leak into the pbxproj",
			);
		});

		it("is idempotent — reapplying the same packages does not duplicate entries", () => {
			const assignments: IosSPMPackageAssignment[] = [
				{ targetName: TARGET_NAME, package: remotePackage },
			];

			assert.isTrue(service.addPackages(projectRoot, assignments));
			const afterFirst = readPbxproj(projectRoot);

			assert.isTrue(service.addPackages(projectRoot, assignments));
			const afterSecond = readPbxproj(projectRoot);

			assert.equal(
				afterSecond,
				afterFirst,
				"reapplying the same packages should leave the pbxproj byte-identical",
			);
			assert.equal(
				countOccurrences(
					afterSecond,
					'XCRemoteSwiftPackageReference "swift-numerics" */ = {',
				),
				1,
				"the package reference should be defined exactly once",
			);
			assert.equal(
				countOccurrences(afterSecond, "RealModule in Frameworks */ = {"),
				1,
				"the build file should be defined exactly once",
			);
		});

		it("updates an existing package reference in place when the version changes", () => {
			assert.isTrue(
				service.addPackages(projectRoot, [
					{ targetName: TARGET_NAME, package: remotePackage },
				]),
			);
			assert.isTrue(
				service.addPackages(projectRoot, [
					{
						targetName: TARGET_NAME,
						package: { ...remotePackage, version: "2.0.0" },
					},
				]),
			);

			const contents = readPbxproj(projectRoot);
			assert.equal(
				countOccurrences(
					contents,
					'XCRemoteSwiftPackageReference "swift-numerics" */ = {',
				),
				1,
				"the package should still be defined exactly once",
			);
			assert.include(contents, "version = 2.0.0");
			assert.notInclude(contents, "version = 1.0.0");
		});

		it("skips a target without a Frameworks build phase, warns, and writes nothing", () => {
			stripBuildPhase(projectRoot, FRAMEWORKS_PHASE_ID, "Frameworks");

			const result = service.addPackages(projectRoot, [
				{ targetName: TARGET_NAME, package: remotePackage },
			]);

			assert.isFalse(
				result,
				"nothing could be applied, so nothing was written",
			);
			assert.isTrue(
				warnings.some((w) => w.includes("no Frameworks build phase")),
				`expected a warning about the missing build phase, got: ${warnings}`,
			);
			const contents = readPbxproj(projectRoot);
			assert.notInclude(contents, "XCRemoteSwiftPackageReference");
			assert.notInclude(
				contents,
				"packageReferences",
				"the skipped package must leave no trace, not even an empty list",
			);
		});

		it("keeps same-named products from different packages distinct", () => {
			const otherPackage: IosSPMPackage = {
				name: "other-numerics",
				libs: ["RealModule"],
				repositoryURL: "https://example.com/other/other-numerics.git",
				version: "2.0.0",
			};
			const assignments: IosSPMPackageAssignment[] = [
				{ targetName: TARGET_NAME, package: remotePackage },
				{ targetName: TARGET_NAME, package: otherPackage },
			];

			assert.isTrue(service.addPackages(projectRoot, assignments));
			// reapply to prove the scoped lookup is still idempotent
			assert.isTrue(service.addPackages(projectRoot, assignments));

			const xcode = require("nativescript-dev-xcode");
			const project = new xcode.project(
				path.join(projectRoot, `${TARGET_NAME}.xcodeproj`, "project.pbxproj"),
			);
			project.parseSync();
			const section =
				project.hash.project.objects["XCSwiftPackageProductDependency"];
			const realModuleDeps = Object.keys(section)
				.filter((key) => !key.endsWith("_comment"))
				.map((key) => section[key])
				.filter((entry) => entry.productName === "RealModule");

			assert.equal(
				realModuleDeps.length,
				2,
				"each package should own its own RealModule product dependency",
			);
			assert.equal(
				new Set(realModuleDeps.map((entry) => entry.package)).size,
				2,
				"the two product dependencies should point at different packages",
			);
		});

		describe("embed", () => {
			it("copies an embedded product into the Embed Frameworks phase with CodeSignOnCopy, and still links it", () => {
				assert.isTrue(
					service.addPackages(projectRoot, [
						{ targetName: TARGET_NAME, package: dynamicPackage },
					]),
				);

				const contents = readPbxproj(projectRoot);
				assert.include(contents, "DynamicProduct in Frameworks");
				assert.include(contents, "DynamicProduct in Embed Frameworks");
				assert.match(
					contents,
					/DynamicProduct in Embed Frameworks \*\/ = \{[^}]*settings = \{ATTRIBUTES = \(CodeSignOnCopy, \); \};/,
					"the embed build file should carry the CodeSignOnCopy attribute",
				);
				assert.include(contents, "StaticProduct in Frameworks");
				assert.notInclude(
					contents,
					"StaticProduct in Embed Frameworks",
					"a product not listed in embed must only be linked",
				);

				const project = parsePbxproj(projectRoot);
				const buildFiles = project.hash.project.objects["PBXBuildFile"];
				const embeddedUuids = embedPhaseFileUuids(project);
				assert.lengthOf(embeddedUuids, 1);
				assert.equal(
					buildFiles[`${embeddedUuids[0]}_comment`],
					"DynamicProduct in Embed Frameworks",
				);
				assert.deepEqual(buildFiles[embeddedUuids[0]].settings, {
					ATTRIBUTES: ["CodeSignOnCopy"],
				});

				// link and embed entries are distinct build files for the same product
				const productRefs = Object.keys(buildFiles)
					.filter((key) => !key.endsWith("_comment"))
					.map((key) => buildFiles[key])
					.filter((file) => file.productRef_comment === "DynamicProduct")
					.map((file) => file.productRef);
				assert.lengthOf(productRefs, 2);
				assert.equal(new Set(productRefs).size, 1);
			});

			it("is idempotent — reapplying an embedded package does not duplicate the embed entry", () => {
				const assignments: IosSPMPackageAssignment[] = [
					{ targetName: TARGET_NAME, package: dynamicPackage },
				];

				assert.isTrue(service.addPackages(projectRoot, assignments));
				const afterFirst = readPbxproj(projectRoot);
				assert.isTrue(service.addPackages(projectRoot, assignments));
				const afterSecond = readPbxproj(projectRoot);

				assert.equal(afterSecond, afterFirst);
				assert.equal(
					countOccurrences(
						afterSecond,
						"DynamicProduct in Embed Frameworks */ = {",
					),
					1,
				);
				assert.lengthOf(embedPhaseFileUuids(parsePbxproj(projectRoot)), 1);
			});

			it("creates the Embed Frameworks phase when the target has none", () => {
				stripBuildPhase(projectRoot, EMBED_PHASE_ID, "Embed Frameworks");
				assert.notInclude(readPbxproj(projectRoot), "Embed Frameworks");

				assert.isTrue(
					service.addPackages(projectRoot, [
						{ targetName: TARGET_NAME, package: dynamicPackage },
					]),
				);

				const contents = readPbxproj(projectRoot);
				assert.include(contents, 'name = "Embed Frameworks";');
				assert.include(contents, "dstSubfolderSpec = 10;");
				assert.lengthOf(embedPhaseFileUuids(parsePbxproj(projectRoot)), 1);
			});

			it("does not create an Embed Frameworks phase for a package that embeds nothing", () => {
				stripBuildPhase(projectRoot, EMBED_PHASE_ID, "Embed Frameworks");

				assert.isTrue(
					service.addPackages(projectRoot, [
						{ targetName: TARGET_NAME, package: remotePackage },
					]),
				);

				assert.notInclude(readPbxproj(projectRoot), "Embed Frameworks");
			});

			it("links an embedded product into an extension target without embedding it there", () => {
				const extensionId = addTarget(projectRoot, "Widget", "app_extension");

				assert.isTrue(
					service.addPackages(projectRoot, [
						{ targetName: TARGET_NAME, package: dynamicPackage },
						{ targetName: "Widget", package: dynamicPackage },
					]),
				);

				const project = parsePbxproj(projectRoot);
				assert.lengthOf(embedPhaseFileUuids(project), 1);

				const extension = project.pbxNativeTargetSection()[extensionId];
				const phaseIds = (extension.buildPhases as any[]).map(
					(phase) => phase.value,
				);
				const objects = project.hash.project.objects;
				assert.isFalse(
					phaseIds.some((id) => objects["PBXCopyFilesBuildPhase"]?.[id]),
					"an extension target must not get a copy phase for package products",
				);
				const linked = phaseIds
					.map((id) => objects["PBXFrameworksBuildPhase"]?.[id])
					.filter(Boolean)
					.flatMap((phase: any) => phase.files ?? [])
					.map((file: any) => file.comment);
				assert.includeMembers(linked, [
					"DynamicProduct in Frameworks",
					"StaticProduct in Frameworks",
				]);
			});

			it("links an embedded product into a framework target without embedding it there", () => {
				const frameworkId = addTarget(projectRoot, "Module", "framework");

				assert.isTrue(
					service.addPackages(projectRoot, [
						{ targetName: TARGET_NAME, package: dynamicPackage },
						{ targetName: "Module", package: dynamicPackage },
					]),
				);

				const project = parsePbxproj(projectRoot);
				assert.deepEqual(embeddedIn(project, frameworkId), []);
				assert.lengthOf(embedPhaseFileUuids(project), 1);
				assert.isEmpty(warnings);
			});

			it("embeds into a WatchKit extension, which hosts the watch app's code", () => {
				const watchExtensionId = addTarget(
					projectRoot,
					"WatchExtension",
					"watch_extension",
				);

				assert.isTrue(
					service.addPackages(projectRoot, [
						{ targetName: "WatchExtension", package: dynamicPackage },
					]),
				);

				assert.deepEqual(
					embeddedIn(parsePbxproj(projectRoot), watchExtensionId),
					["DynamicProduct in Embed Frameworks"],
				);
				assert.isEmpty(warnings);
			});

			it("warns when no target the package is applied to can embed it", () => {
				addTarget(projectRoot, "Widget", "app_extension");

				assert.isTrue(
					service.addPackages(projectRoot, [
						{ targetName: "Widget", package: dynamicPackage },
					]),
				);

				assert.isTrue(
					warnings.some(
						(w) => w.includes("DynamicPkg") && w.includes("Widget"),
					),
					`expected a warning naming the package and target, got: ${warnings}`,
				);
				assert.notInclude(readPbxproj(projectRoot), "in Embed Frameworks");
			});

			it("removes the embed entry when a product leaves embed, and keeps it linked", () => {
				assert.isTrue(
					service.addPackages(projectRoot, [
						{ targetName: TARGET_NAME, package: dynamicPackage },
					]),
				);
				assert.isTrue(
					service.addPackages(projectRoot, [
						{
							targetName: TARGET_NAME,
							package: { ...dynamicPackage, embed: [] },
						},
					]),
				);

				const contents = readPbxproj(projectRoot);
				assert.notInclude(contents, "DynamicProduct in Embed Frameworks");
				assert.include(contents, "DynamicProduct in Frameworks");
				assert.lengthOf(embedPhaseFileUuids(parsePbxproj(projectRoot)), 0);
			});

			it("leaves copy entries it did not write for the same product", () => {
				assert.isTrue(
					service.addPackages(projectRoot, [
						{
							targetName: TARGET_NAME,
							package: { ...dynamicPackage, embed: [] },
						},
					]),
				);
				const project = parsePbxproj(projectRoot);
				const objects = project.hash.project.objects;
				const productRef = Object.keys(
					objects["XCSwiftPackageProductDependency"],
				).find(
					(key) =>
						objects["XCSwiftPackageProductDependency"][`${key}_comment`] ===
						"DynamicProduct",
				);
				const userFileUuid = project.generateUuid();
				objects["PBXBuildFile"][userFileUuid] = {
					isa: "PBXBuildFile",
					productRef,
					productRef_comment: "DynamicProduct",
				};
				objects["PBXBuildFile"][`${userFileUuid}_comment`] =
					"DynamicProduct in Copy Runtime Libraries";
				objects["PBXCopyFilesBuildPhase"][EMBED_PHASE_ID].files.push({
					value: userFileUuid,
					comment: "DynamicProduct in Copy Runtime Libraries",
				});
				writeFileSync(
					path.join(projectRoot, `${TARGET_NAME}.xcodeproj`, "project.pbxproj"),
					project.writeSync(),
				);

				assert.isTrue(
					service.addPackages(projectRoot, [
						{
							targetName: TARGET_NAME,
							package: { ...dynamicPackage, embed: [] },
						},
					]),
				);

				assert.deepEqual(embedPhaseFileUuids(parsePbxproj(projectRoot)), [
					userFileUuid,
				]);
			});

			it("keeps an embed entry another target still lists", () => {
				const watchExtensionId = addTarget(
					projectRoot,
					"WatchExtension",
					"watch_extension",
				);
				assert.isTrue(
					service.addPackages(projectRoot, [
						{ targetName: TARGET_NAME, package: dynamicPackage },
						{ targetName: "WatchExtension", package: dynamicPackage },
					]),
				);
				assert.isTrue(
					service.addPackages(projectRoot, [
						{
							targetName: TARGET_NAME,
							package: { ...dynamicPackage, embed: [] },
						},
					]),
				);

				const project = parsePbxproj(projectRoot);
				assert.lengthOf(embedPhaseFileUuids(project), 0);
				assert.deepEqual(embeddedIn(project, watchExtensionId), [
					"DynamicProduct in Embed Frameworks",
				]);
				assert.include(
					readPbxproj(projectRoot),
					"DynamicProduct in Embed Frameworks */ = {",
				);
			});

			it("warns about an embed entry that is not a linked lib, and skips it", () => {
				assert.isTrue(
					service.addPackages(projectRoot, [
						{
							targetName: TARGET_NAME,
							package: { ...dynamicPackage, embed: ["NotLinked"] },
						},
					]),
				);

				assert.isTrue(
					warnings.some(
						(w) => w.includes("NotLinked") && w.includes("not in libs"),
					),
					`expected a warning naming the unlinked product, got: ${warnings}`,
				);
				const contents = readPbxproj(projectRoot);
				assert.notInclude(contents, "in Embed Frameworks");
				assert.include(contents, "DynamicProduct in Frameworks");
			});
		});

		it("quotes requirement values a pbxproj cannot hold bare", () => {
			assert.isTrue(
				service.addPackages(projectRoot, [
					{
						targetName: TARGET_NAME,
						package: { ...remotePackage, version: "1.0.0-beta.1" },
					},
				]),
			);

			assert.include(readPbxproj(projectRoot), 'version = "1.0.0-beta.1";');
		});

		it("quotes branch requirements containing spaces", () => {
			assert.isTrue(
				service.addPackages(projectRoot, [
					{
						targetName: TARGET_NAME,
						package: { ...remotePackage, version: "release 1.0" },
					},
				]),
			);

			assert.include(readPbxproj(projectRoot), 'branch = "release 1.0";');
		});

		it("skips a package whose target is missing, and warns", () => {
			const result = service.addPackages(projectRoot, [
				{ targetName: "NoSuchTarget", package: remotePackage },
			]);

			assert.isFalse(
				result,
				"nothing could be applied, so nothing was written",
			);
			assert.isTrue(
				warnings.some((w) => w.includes("NoSuchTarget")),
				`expected a warning naming the missing target, got: ${warnings}`,
			);
			assert.notInclude(
				readPbxproj(projectRoot),
				"XCRemoteSwiftPackageReference",
			);
		});

		it("still applies packages for targets that do exist when another is missing", () => {
			const result = service.addPackages(projectRoot, [
				{ targetName: "NoSuchTarget", package: localPackage },
				{ targetName: TARGET_NAME, package: remotePackage },
			]);

			assert.isTrue(result);
			const contents = readPbxproj(projectRoot);
			assert.include(
				contents,
				'XCRemoteSwiftPackageReference "swift-numerics"',
			);
			assert.notInclude(contents, "XCLocalSwiftPackageReference");
		});

		it("returns false when there are no packages to apply", () => {
			assert.isFalse(service.addPackages(projectRoot, []));
		});

		it("returns false when the project root has no .xcodeproj", () => {
			const emptyRoot = mkdtempSync(path.join(tmpdir(), "spm-empty-"));
			assert.isFalse(
				service.addPackages(emptyRoot, [
					{ targetName: TARGET_NAME, package: remotePackage },
				]),
			);
		});

		it("returns false when the project root does not exist", () => {
			assert.isFalse(
				service.addPackages(path.join(tmpdir(), "spm-does-not-exist"), [
					{ targetName: TARGET_NAME, package: remotePackage },
				]),
			);
		});
	});

	describe("syncPackages", () => {
		const sync = (...packages: IosSPMPackage[]) =>
			service.syncPackages(
				projectRoot,
				packages.map((pkg) => ({ targetName: TARGET_NAME, package: pkg })),
			);

		it("removes every trace of a package that is no longer listed", () => {
			sync(remotePackage, localPackage);
			const withoutDropped = readPbxproj(projectRoot);
			sync(remotePackage, localPackage, dynamicPackage);
			assert.include(readPbxproj(projectRoot), "DynamicProduct");

			assert.isTrue(sync(remotePackage, localPackage));

			assert.strictEqual(readPbxproj(projectRoot), withoutDropped);
		});

		it("removes the last package", () => {
			sync(dynamicPackage);

			assert.isTrue(sync());

			const contents = readPbxproj(projectRoot);
			assert.notInclude(contents, "DynamicPkg");
			assert.notInclude(contents, "DynamicProduct");
			assert.isFalse(sync());
		});

		it("recognizes its packages after CocoaPods saved the project", () => {
			sync(remotePackage);
			sync(remotePackage, localPackage);
			// CocoaPods names a local package after its folder.
			const pbxprojPath = path.join(
				projectRoot,
				`${TARGET_NAME}.xcodeproj`,
				"project.pbxproj",
			);
			const saved = readPbxproj(projectRoot).replace(
				/XCLocalSwiftPackageReference "[^"]*\/([^"/]+)"/g,
				'XCLocalSwiftPackageReference "$1"',
			);
			assert.notStrictEqual(saved, readPbxproj(projectRoot));
			writeFileSync(pbxprojPath, saved);

			sync(remotePackage, localPackage);
			assert.lengthOf(
				readPbxproj(projectRoot).match(/isa = XCLocalSwiftPackageReference/g),
				1,
			);

			writeFileSync(pbxprojPath, saved);
			sync(remotePackage);
			assert.notInclude(readPbxproj(projectRoot), "LocalPkg");
			assert.include(readPbxproj(projectRoot), "swift-numerics");
		});

		it("keeps a package it did not add, even after it was listed", () => {
			service.addPackages(projectRoot, [
				{ targetName: TARGET_NAME, package: remotePackage },
			]);

			sync(remotePackage, localPackage);
			sync();

			const contents = readPbxproj(projectRoot);
			assert.include(contents, "swift-numerics");
			assert.notInclude(contents, "LocalPkg");
		});
	});
});
