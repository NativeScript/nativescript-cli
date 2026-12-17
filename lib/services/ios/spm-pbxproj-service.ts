import * as path from "path";
import * as semver from "semver";
import { injector } from "../../common/yok";
import { IFileSystem } from "../../common/declarations";
import { SPMPbxprojService } from "../../contracts/internal/spm-pbxproj-service";
import { removePbxObjects } from "../../helpers/pbxproj-removal";

/** Lists the locations of the packages `syncPackages` added to the project. */
const PACKAGES_RECORD_FILE_NAME = ".ns-swift-packages.json";

const PACKAGE_REFERENCE_SECTIONS = [
	"XCRemoteSwiftPackageReference",
	"XCLocalSwiftPackageReference",
];

/**
 * Target types whose bundle carries its own Frameworks folder. App extensions
 * and frameworks only link: they load embedded frameworks from the bundle that
 * hosts them, and App Store validation rejects frameworks nested in an app
 * extension (ITMS-90206) or another framework. A watchOS 2 app keeps its code,
 * and so its frameworks, in its WatchKit extension.
 */
const EMBEDDING_PRODUCT_TYPES = new Set([
	"com.apple.product-type.application",
	"com.apple.product-type.application.on-demand-install-capable",
	"com.apple.product-type.watchkit2-extension",
]);

/**
 * Where a package reference points: a path or a repository URL. This is what
 * identifies it, because CocoaPods and Xcode change the comments when they save
 * the project.
 */
function getPackageLocation(reference: any): string {
	return String(
		reference?.relativePath ?? reference?.repositoryURL ?? "",
	).replace(/^"|"$/g, "");
}

function canEmbedFrameworks(target: any): boolean {
	return EMBEDDING_PRODUCT_TYPES.has(
		String(target?.productType ?? "").replace(/^"|"$/g, ""),
	);
}

/**
 * Writes Swift Package references directly into an Xcode project's pbxproj.
 *
 * Adding a Swift package to a target means touching four places in the
 * pbxproj, which is why this is not a one-liner:
 *
 *   1. an `XCRemoteSwiftPackageReference` / `XCLocalSwiftPackageReference`
 *      object describing *where* the package comes from, listed in the
 *      project's `packageReferences`;
 *   2. an `XCSwiftPackageProductDependency` per linked product (lib);
 *   3. a `PBXBuildFile` wrapping each product dependency;
 *   4. an entry in the target's Frameworks build phase, plus the target's
 *      `packageProductDependencies`.
 *
 * A product listed in `embed` additionally gets a second `PBXBuildFile` in the
 * "Embed Frameworks" copy phase of each target that can embed
 * (`EMBEDDING_PRODUCT_TYPES`), which is how Xcode itself records a dynamic
 * package product added through "Frameworks, Libraries, and Embedded Content"
 * — linking alone leaves the framework out of the app bundle.
 *
 * Every entry is keyed by its pbxproj comment (e.g. `XCRemoteSwiftPackageReference
 * "Auth0"`), and an existing entry is updated in place rather than duplicated —
 * so applying the same set of packages repeatedly (which the CLI does on every
 * prepare) is idempotent and doesn't grow the pbxproj.
 */
export class SPMPbxprojServiceImpl implements SPMPbxprojService {
	constructor(
		private $fs: IFileSystem,
		private $logger: ILogger,
		private $xcode: IXcode,
	) {}

	/**
	 * Adds each package to its target, and removes the ones an earlier call
	 * added that are no longer in `assignments`. References that something else
	 * put in the project, such as the runtime's, are never removed.
	 *
	 * Returns true when the pbxproj was written.
	 */
	public syncPackages(
		projectRoot: string,
		assignments: IosSPMPackageAssignment[],
	): boolean {
		const pbxProjPath = this.findPbxProjPath(projectRoot);
		if (!pbxProjPath) {
			return this.addPackages(projectRoot, assignments);
		}

		const recordPath = path.join(projectRoot, PACKAGES_RECORD_FILE_NAME);
		const recorded: string[] = this.$fs.exists(recordPath)
			? this.$fs.readJson(recordPath)
			: [];
		const wanted = assignments.map(({ package: pkg }) =>
			getPackageLocation(this.getPackageReference(pkg, projectRoot).content),
		);
		const stale = recorded.filter((location) => !wanted.includes(location));

		const removed = this.removePackageReferences(pbxProjPath, stale);
		const existing = this.getPackageLocations(this.parseProject(pbxProjPath));
		const added = this.addPackages(projectRoot, assignments);
		const ownPackages = [
			...new Set(
				this.getPackageLocations(this.parseProject(pbxProjPath)).values(),
			),
		].filter(
			(location) =>
				wanted.includes(location) &&
				(recorded.includes(location) ||
					![...existing.values()].includes(location)),
		);
		if (recorded.length || ownPackages.length) {
			this.$fs.writeJson(recordPath, ownPackages);
		}

		return removed || added;
	}

	private parseProject(pbxProjPath: string): any {
		const project = new this.$xcode.project(pbxProjPath);
		project.parseSync();
		return project;
	}

	/** The location of each package the project refers to, by its uuid. */
	private getPackageLocations(project: any): Map<string, string> {
		const locations = new Map<string, string>();
		for (const section of PACKAGE_REFERENCE_SECTIONS) {
			const entries = project.hash.project.objects[section] ?? {};
			for (const key of Object.keys(entries)) {
				if (!key.endsWith("_comment")) {
					locations.set(key, getPackageLocation(entries[key]));
				}
			}
		}
		return locations;
	}

	private removePackageReferences(
		pbxProjPath: string,
		locations: string[],
	): boolean {
		if (!locations.length) {
			return false;
		}

		const project = this.parseProject(pbxProjPath);
		const found = [...this.getPackageLocations(project)].filter(
			([, location]) => locations.includes(location),
		);
		if (!found.length) {
			return false;
		}

		this.$logger.trace(
			`SPM: removing ${found.map(([, location]) => location).join(", ")} from the project.`,
		);
		removePbxObjects(
			project,
			found.map(([uuid]) => uuid),
		);
		this.$fs.writeFile(
			pbxProjPath,
			project.writeSync({ omitEmptyValues: true }),
		);
		return true;
	}

	/**
	 * Adds each package to its target in a single parse/write cycle.
	 *
	 * Returns true when the pbxproj was written. Missing targets are warned
	 * about and skipped rather than failing the whole batch — a package meant
	 * for a widget target shouldn't stop the app's own packages from applying.
	 */
	public addPackages(
		projectRoot: string,
		assignments: IosSPMPackageAssignment[],
	): boolean {
		if (!assignments.length) {
			return false;
		}

		const pbxProjPath = this.findPbxProjPath(projectRoot);
		if (!pbxProjPath) {
			this.$logger.trace(
				`SPM: no Xcode project found under ${projectRoot}; skipping.`,
			);
			return false;
		}

		const project = this.parseProject(pbxProjPath);

		let added = false;
		const embeddedPackages = new Set<string>();
		const linkOnlyTargets = new Map<string, string[]>();
		for (const { targetName, package: pkg } of assignments) {
			const targetId = this.findTargetId(project, targetName);
			if (!targetId) {
				this.$logger.warn(
					`SPM: target "${targetName}" not found in ${path.basename(pbxProjPath)} — skipping package "${pkg.name}".`,
				);
				continue;
			}

			if (this.addPackageToTarget(project, targetId, pkg, projectRoot)) {
				added = true;
				if (pkg.embed?.length) {
					const target = project.pbxNativeTargetSection()[targetId];
					if (canEmbedFrameworks(target)) {
						embeddedPackages.add(pkg.name);
					} else {
						linkOnlyTargets.set(pkg.name, [
							...(linkOnlyTargets.get(pkg.name) ?? []),
							targetName,
						]);
					}
				}
			}
		}

		for (const [packageName, targetNames] of linkOnlyTargets) {
			if (!embeddedPackages.has(packageName)) {
				this.$logger.warn(
					`SPM: package "${packageName}" lists products in embed, but its targets (${targetNames.join(", ")}) load frameworks from the app or WatchKit extension that hosts them. Add the package to that target too, or the products fail to load at launch.`,
				);
			}
		}

		if (!added) {
			return false;
		}

		this.$fs.writeFile(
			pbxProjPath,
			project.writeSync({ omitEmptyValues: true }),
		);
		return true;
	}

	/**
	 * Locates `<name>.xcodeproj/project.pbxproj` under the platform project
	 * root. The project is named after the app, so it's discovered rather than
	 * assumed.
	 */
	private findPbxProjPath(projectRoot: string): string | null {
		if (!this.$fs.exists(projectRoot)) {
			return null;
		}

		const xcodeprojName = this.$fs
			.readDirectory(projectRoot)
			.find((entry) => entry.endsWith(".xcodeproj"));
		if (!xcodeprojName) {
			return null;
		}

		const pbxProjPath = path.join(
			projectRoot,
			xcodeprojName,
			"project.pbxproj",
		);
		return this.$fs.exists(pbxProjPath) ? pbxProjPath : null;
	}

	/**
	 * Resolves a target name to its pbxproj uuid. Target names in the pbxproj
	 * are quoted when they contain spaces, so both forms are matched.
	 */
	private findTargetId(project: any, targetName: string): string | null {
		const targets = project.pbxNativeTargetSection() ?? {};
		for (const key of Object.keys(targets)) {
			if (key.endsWith("_comment")) {
				continue;
			}
			const name = targets[key]?.name;
			if (name === targetName || name === `"${targetName}"`) {
				return key;
			}
		}
		return null;
	}

	/** Returns true when the package was actually linked into the target. */
	private addPackageToTarget(
		project: any,
		targetId: string,
		pkg: IosSPMPackage,
		projectRoot: string,
	): boolean {
		const target = project.pbxNativeTargetSection()[targetId];

		// A target without a Frameworks build phase has nowhere to link the
		// products; adding the package reference alone would leave the project
		// in a state Xcode reports as corrupt, so bail out loudly instead —
		// before touching the project, so a skipped package leaves no trace.
		// (Resolved from the target's own buildPhases: the xcode lib's
		// pbxFrameworksBuildPhaseObj falls back to *any* target's Frameworks
		// phase when this one has none, which would link into the wrong target.)
		const frameworkBuildPhaseObj = this.findFrameworksBuildPhase(
			project,
			target,
		);
		if (!frameworkBuildPhaseObj) {
			this.$logger.warn(
				`SPM: target for package "${pkg.name}" has no Frameworks build phase — skipping.`,
			);
			return false;
		}

		const firstProject = project.getFirstProject().firstProject;
		const packageReferences: any[] = (firstProject["packageReferences"] ??= []);
		const packageProductReferences: any[] = (target[
			"packageProductDependencies"
		] ??= []);
		const frameworkBuildPhaseFiles: any[] = (frameworkBuildPhaseObj["files"] ??=
			[]);

		const {
			comment: packageReferenceComment,
			section: packageReferenceSection,
			content: packageReferenceSectionContent,
		} = this.getPackageReference(pkg, projectRoot);

		const {
			uuid: spmPackageReferenceUUID,
			comment: spmPackageReferenceComment,
		} = this.addOrUpdateEntry(
			project,
			packageReferenceSection,
			packageReferenceComment,
			packageReferenceSectionContent,
			undefined,
			[...this.getPackageLocations(project)].find(
				([, location]) =>
					location === getPackageLocation(packageReferenceSectionContent),
			)?.[0],
		);

		this.addOrUpdateArrayEntry(packageReferences, spmPackageReferenceUUID, {
			value: spmPackageReferenceUUID,
			comment: packageReferenceComment,
		});

		const embedLibs = new Set<string>();
		for (const lib of pkg.embed ?? []) {
			if (pkg.libs?.includes(lib)) {
				embedLibs.add(lib);
			} else {
				this.$logger.warn(
					`SPM: package "${pkg.name}" lists "${lib}" in embed but not in libs — only linked products can be embedded; skipping.`,
				);
			}
		}
		if (embedLibs.size && !canEmbedFrameworks(target)) {
			this.$logger.trace(
				`SPM: linking ${[...embedLibs].join(", ")} into ${target.name} without embedding; it loads them from the bundle that hosts it.`,
			);
			embedLibs.clear();
		}
		let embedBuildPhaseFiles: any[] | null = null;
		if (embedLibs.size) {
			const embedBuildPhaseObj = this.findOrCreateEmbedFrameworksBuildPhase(
				project,
				target,
				targetId,
			);
			embedBuildPhaseFiles = embedBuildPhaseObj["files"] ??= [];
		}

		for (const lib of pkg.libs ?? []) {
			// The comment is just the product name, which two different packages
			// can share (e.g. both exposing a "Core" lib) — so entries here are
			// additionally matched on the package they belong to, otherwise the
			// second package would silently repoint the first one's entries.
			const { uuid: spmProductDependencyUUID } = this.addOrUpdateEntry(
				project,
				"XCSwiftPackageProductDependency",
				lib,
				{
					isa: "XCSwiftPackageProductDependency",
					package: spmPackageReferenceUUID,
					package_comment: spmPackageReferenceComment,
					productName: lib,
				},
				(existing) => existing.package === spmPackageReferenceUUID,
			);

			const libComment = `${lib} in Frameworks`;

			const { uuid: spmBuildFileUuid } = this.addOrUpdateEntry(
				project,
				"PBXBuildFile",
				libComment,
				{
					isa: "PBXBuildFile",
					productRef: spmProductDependencyUUID,
					productRef_comment: lib,
				},
				(existing) => existing.productRef === spmProductDependencyUUID,
			);

			this.addOrUpdateArrayEntry(
				packageProductReferences,
				spmProductDependencyUUID,
				{
					value: spmProductDependencyUUID,
					comment: lib,
				},
			);

			this.addOrUpdateArrayEntry(frameworkBuildPhaseFiles, spmBuildFileUuid, {
				value: spmBuildFileUuid,
				comment: libComment,
			});

			if (!embedLibs.has(lib)) {
				this.removeEmbedEntries(
					project,
					target,
					spmProductDependencyUUID,
					`${lib} in Embed Frameworks`,
				);
				continue;
			}

			const embedComment = `${lib} in Embed Frameworks`;
			const { uuid: spmEmbedBuildFileUuid } = this.addOrUpdateEntry(
				project,
				"PBXBuildFile",
				embedComment,
				{
					isa: "PBXBuildFile",
					productRef: spmProductDependencyUUID,
					productRef_comment: lib,
					settings: { ATTRIBUTES: ["CodeSignOnCopy"] },
				},
				(existing) => existing.productRef === spmProductDependencyUUID,
			);

			this.addOrUpdateArrayEntry(embedBuildPhaseFiles, spmEmbedBuildFileUuid, {
				value: spmEmbedBuildFileUuid,
				comment: embedComment,
			});
		}

		return true;
	}

	private getPackageReference(
		pkg: IosSPMPackage,
		projectRoot: string,
	): { comment: string; section: string; content: Record<string, any> } {
		if ("path" in pkg) {
			// local package — Xcode stores the location relative to the project
			const relativePath = path.relative(
				projectRoot,
				path.resolve(projectRoot, pkg.path),
			);
			return {
				comment: `XCLocalSwiftPackageReference "${relativePath}"`,
				section: "XCLocalSwiftPackageReference",
				content: {
					isa: "XCLocalSwiftPackageReference",
					relativePath: JSON.stringify(relativePath),
				},
			};
		}

		return {
			comment: `XCRemoteSwiftPackageReference "${pkg.name}"`,
			section: "XCRemoteSwiftPackageReference",
			content: {
				isa: "XCRemoteSwiftPackageReference",
				repositoryURL: JSON.stringify(pkg.repositoryURL),
				requirement: quoteValuesForPbxproj(classifyVersion(pkg.version)),
			},
		};
	}

	/** Finds the Frameworks build phase listed in this target's own buildPhases. */
	private findFrameworksBuildPhase(project: any, target: any): any | null {
		const section =
			project.hash.project.objects["PBXFrameworksBuildPhase"] ?? {};
		for (const phase of target.buildPhases ?? []) {
			const phaseObj = section[phase.value];
			if (phaseObj) {
				return phaseObj;
			}
		}
		return null;
	}

	/**
	 * Drops the embed entry this service wrote for a product from this
	 * target's Embed Frameworks phases, and its build file once no other copy
	 * phase lists it. Copy entries written by anyone else are left alone.
	 */
	private removeEmbedEntries(
		project: any,
		target: any,
		productRef: string,
		embedComment: string,
	): void {
		const buildFiles = project.hash.project.objects["PBXBuildFile"] ?? {};
		const copyPhases =
			project.hash.project.objects["PBXCopyFilesBuildPhase"] ?? {};
		const isProductFile = (file: any) =>
			buildFiles[file.value]?.productRef === productRef &&
			buildFiles[`${file.value}_comment`] === embedComment;

		const removed = new Set<string>();
		for (const phase of target.buildPhases ?? []) {
			const phaseObj = copyPhases[phase.value];
			if (!phaseObj?.files || String(phaseObj.dstSubfolderSpec) !== "10") {
				continue;
			}
			for (const file of phaseObj.files.filter(isProductFile)) {
				removed.add(file.value);
			}
			phaseObj.files = phaseObj.files.filter(
				(file: any) => !isProductFile(file),
			);
		}

		const stillListed = new Set(
			Object.keys(copyPhases)
				.filter((key) => !key.endsWith("_comment"))
				.flatMap((key) => copyPhases[key].files ?? [])
				.map((file: any) => file.value),
		);
		for (const uuid of removed) {
			if (!stillListed.has(uuid)) {
				delete buildFiles[uuid];
				delete buildFiles[`${uuid}_comment`];
			}
		}
	}

	/**
	 * Finds the "Embed Frameworks" copy phase listed in this target's own
	 * buildPhases, creating one when the target has none. Matched on the
	 * destination (`dstSubfolderSpec` 10 is the bundle's Frameworks folder)
	 * rather than the name alone, so a copy phase that merely shares the name
	 * but copies elsewhere is not mistaken for it.
	 */
	private findOrCreateEmbedFrameworksBuildPhase(
		project: any,
		target: any,
		targetId: string,
	): any {
		const section =
			project.hash.project.objects["PBXCopyFilesBuildPhase"] ?? {};
		for (const phase of target.buildPhases ?? []) {
			const phaseObj = section[phase.value];
			if (
				phaseObj &&
				String(phaseObj.dstSubfolderSpec) === "10" &&
				(phaseObj.name === "Embed Frameworks" ||
					phaseObj.name === '"Embed Frameworks"')
			) {
				return phaseObj;
			}
		}

		return project.addBuildPhase(
			[],
			"PBXCopyFilesBuildPhase",
			"Embed Frameworks",
			targetId,
			"frameworks",
		).buildPhase;
	}

	/** Replaces a matching array entry in place, or appends it. */
	private addOrUpdateArrayEntry(
		array: any[],
		lookupValue: string,
		value: any,
	): void {
		const existing = array.find((entry) => entry.value === lookupValue);
		if (existing) {
			Object.assign(existing, value);
			return;
		}
		array.push(value);
	}

	/**
	 * Writes an object into a pbxproj section, reusing the uuid of an entry
	 * with the same comment when one is already present. The comment is the
	 * identity of an entry here — it's what keeps repeated applies idempotent.
	 * When the comment alone is ambiguous (product names are not unique across
	 * packages), `matches` narrows the lookup to the right entry. When the
	 * caller knows the entry by other means, it passes its uuid as `knownUuid`.
	 */
	private addOrUpdateEntry(
		project: any,
		section: string,
		entryComment: string,
		entry: any,
		matches?: (existing: any) => boolean,
		knownUuid?: string,
	): { uuid: string; comment: string } {
		const pbxSection = (project.hash.project.objects[section] ??= {});
		const entryUuid =
			knownUuid ??
			this.findUuidByComment(project, section, entryComment, matches) ??
			project.generateUuid();

		pbxSection[`${entryUuid}_comment`] = entryComment;
		pbxSection[entryUuid] = entry;

		return { uuid: entryUuid, comment: entryComment };
	}

	private findUuidByComment(
		project: any,
		section: string,
		comment: string,
		matches?: (existing: any) => boolean,
	): string | null {
		const pbxSection = project.hash.project.objects[section] ?? {};
		const commentKey = Object.keys(pbxSection).find((key) => {
			if (!key.endsWith("_comment") || pbxSection[key] !== comment) {
				return false;
			}
			if (!matches) {
				return true;
			}
			const existing = pbxSection[key.replace(/_comment$/, "")];
			return existing != null && matches(existing);
		});
		return commentKey ? commentKey.replace(/_comment$/, "") : null;
	}
}

/**
 * Maps a package version string to the `requirement` object Xcode expects:
 *
 *   "1.0.0"           -> { kind: exactVersion, version }
 *   "^1.0.0"          -> { kind: upToNextMajorVersion, minimumVersion }
 *   "~1.0.0"          -> { kind: upToNextMinorVersion, minimumVersion }
 *   ">=1.0.0 <2.0.0"  -> { kind: versionRange, minimumVersion, maximumVersion }
 *   "#<sha>"          -> { kind: revision, revision }
 *   anything else     -> { kind: branch, branch }
 *
 * A non-semver value is treated as a branch name, which is how a package can
 * be pinned to e.g. "main".
 */
export function classifyVersion(version: string): Record<string, string> {
	if (version.startsWith("#")) {
		return {
			kind: "revision",
			revision: version.replace("#", ""),
		};
	}

	if (semver.valid(version)) {
		return {
			kind: "exactVersion",
			version,
		};
	}

	const range = semver.validRange(version);
	if (range) {
		const minimumVersion = semver.minVersion(range)?.version;
		if (version.startsWith("^")) {
			return {
				kind: "upToNextMajorVersion",
				minimumVersion,
			};
		}
		if (version.startsWith("~")) {
			return {
				kind: "upToNextMinorVersion",
				minimumVersion,
			};
		}

		const maximumVersion = semver.coerce(
			version.replace(minimumVersion ?? "", ""),
		)?.version;

		if (maximumVersion && maximumVersion !== minimumVersion) {
			return {
				kind: "versionRange",
				minimumVersion,
				maximumVersion,
			};
		}

		return {
			kind: "upToNextMajorVersion",
			minimumVersion,
		};
	}

	return {
		kind: "branch",
		branch: version,
	};
}

/**
 * The charset Xcode itself leaves unquoted in a pbxproj. The pbxproj writer
 * emits values verbatim, so anything outside it — a prerelease version like
 * "1.0.0-beta.1", a branch like "release 1.0" — must be quoted by the caller
 * or the written file is malformed.
 */
const UNQUOTED_PBX_VALUE = /^[A-Za-z0-9_$./]+$/;

function quoteValuesForPbxproj(
	obj: Record<string, string>,
): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [key, value] of Object.entries(obj)) {
		result[key] =
			typeof value === "string" && !UNQUOTED_PBX_VALUE.test(value)
				? JSON.stringify(value)
				: value;
	}
	return result;
}

injector.register("spmPbxprojService", SPMPbxprojServiceImpl);
