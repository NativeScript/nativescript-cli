import * as path from "path";

const GROUP_SECTIONS = ["PBXGroup", "PBXVariantGroup"];

const unquote = (value: unknown): string =>
	String(value ?? "").replace(/^"|"$/g, "");

/** @param projectRoot The directory of the .xcodeproj. */
function resolvePath(projectRoot: string, value: unknown): string {
	return path.resolve(
		projectRoot,
		unquote(value)
			.replace(/\\"/g, "")
			.replace(/^\$\((SRCROOT|PROJECT_DIR)\)\/?/, ""),
	);
}

function isInside(directory: string, filePath: string): boolean {
	const relativePath = path.relative(directory, filePath);
	return (
		relativePath === "" ||
		(relativePath !== ".." &&
			!relativePath.startsWith(`..${path.sep}`) &&
			!path.isAbsolute(relativePath))
	);
}

function* entriesOf(section: Record<string, any>): Generator<[string, any]> {
	for (const key of Object.keys(section ?? {})) {
		if (!key.endsWith("_comment")) {
			yield [key, section[key]];
		}
	}
}

/**
 * Deletes objects from an Xcode project together with the build files and
 * package products made from them, and every list entry that names them.
 */
export function removePbxObjects(project: any, uuids: Iterable<string>): void {
	const objects: Record<string, any> = project.hash.project.objects;
	const removed = new Set(uuids);
	if (!removed.size) {
		return;
	}

	// Products first: their build files refer to them, not to the package.
	for (const [uuid, product] of entriesOf(
		objects.XCSwiftPackageProductDependency,
	)) {
		if (removed.has(product.package)) {
			removed.add(uuid);
		}
	}
	for (const [uuid, buildFile] of entriesOf(objects.PBXBuildFile)) {
		if (removed.has(buildFile.fileRef) || removed.has(buildFile.productRef)) {
			removed.add(uuid);
		}
	}

	for (const section of Object.values(objects)) {
		for (const [uuid, object] of entriesOf(section)) {
			if (removed.has(uuid)) {
				delete section[uuid];
				delete section[`${uuid}_comment`];
				continue;
			}

			for (const [property, value] of Object.entries(object ?? {})) {
				if (Array.isArray(value)) {
					object[property] = value.filter(
						(entry) => !removed.has(entry?.value),
					);
				}
			}
		}
	}
}

/**
 * Removes a group added with `addPbxGroup`, the files in it, and their folders
 * from the header search paths.
 */
export function removePbxGroupWithFiles(
	project: any,
	name: string,
	groupPath: string,
): void {
	const projectRoot = path.dirname(path.dirname(project.filepath));
	const groupUuid = project
		.getPbxGroupTracker(projectRoot)
		.findEntryGuid(name, groupPath);
	if (!groupUuid) {
		return;
	}

	const objects: Record<string, any> = project.hash.project.objects;
	const removed: string[] = [];
	const collect = (uuid: string) => {
		removed.push(uuid);
		for (const section of GROUP_SECTIONS) {
			for (const child of objects[section]?.[uuid]?.children ?? []) {
				collect(child.value);
			}
		}
	};
	collect(groupUuid);

	const folders = new Set(
		removed
			.map((uuid) => objects.PBXFileReference?.[uuid]?.path)
			.filter(Boolean)
			.map((file) => path.dirname(resolvePath(projectRoot, file))),
	);
	for (const [, { buildSettings }] of entriesOf(objects.XCBuildConfiguration)) {
		const searchPaths = buildSettings?.HEADER_SEARCH_PATHS;
		if (Array.isArray(searchPaths)) {
			buildSettings.HEADER_SEARCH_PATHS = searchPaths.filter(
				(value) => !folders.has(resolvePath(projectRoot, value)),
			);
		}
	}

	// The tracker keeps its entries: the library saves it before the project, so
	// without them a failed save couldn't be retried. It ignores missing groups.
	removePbxObjects(project, removed);
}

/**
 * Removes a plugin's files from an Xcode project, with the groups and build
 * settings that refer to them.
 *
 * Files are matched by their path. The xcode library's own remove methods
 * match by file name, so they also take out a file of the app, or of another
 * plugin, that has the same name.
 */
export function removePluginFromPbxProject(
	project: any,
	options: {
		pluginName: string;
		pluginPlatformsDir: string;
		/** The directory of the .xcodeproj, which paths are relative to. */
		projectRoot: string;
		/** Where the CLI generates `<library>/module.modulemap`. */
		generatedModulemapsDir: string;
	},
): void {
	const { pluginName, pluginPlatformsDir, projectRoot } = options;
	const objects: Record<string, any> = project.hash.project.objects;
	const toAbsolutePath = (value: unknown) => resolvePath(projectRoot, value);

	const removed = new Set<string>();
	const directories = [pluginPlatformsDir];
	for (const [uuid, file] of entriesOf(objects.PBXFileReference)) {
		const filePath = toAbsolutePath(file.path);
		if (!file.path || !isInside(pluginPlatformsDir, filePath)) {
			continue;
		}

		removed.add(uuid);
		if (path.extname(filePath) === ".a") {
			directories.push(
				path.join(
					options.generatedModulemapsDir,
					path.basename(filePath, ".a"),
				),
			);
		}
	}

	// A folder is a group with the uuid of its file reference. The plugin's own
	// group and localization groups have none, so they go once they are empty.
	let foundGroup: boolean;
	do {
		foundGroup = false;
		for (const section of GROUP_SECTIONS) {
			for (const [uuid, group] of entriesOf(objects[section])) {
				const children: any[] = group.children ?? [];
				const isPluginGroup =
					section === "PBXVariantGroup"
						? children.length > 0
						: unquote(group.name) === pluginName;
				if (
					!removed.has(uuid) &&
					isPluginGroup &&
					children.every((child) => removed.has(child.value))
				) {
					removed.add(uuid);
					foundGroup = true;
				}
			}
		}
	} while (foundGroup);

	removePbxObjects(project, removed);

	const isPluginPath = (value: unknown) =>
		typeof value === "string" &&
		/[\\/]/.test(value) &&
		directories.some((directory) => isInside(directory, toAbsolutePath(value)));
	for (const [, { buildSettings }] of entriesOf(objects.XCBuildConfiguration)) {
		for (const [name, value] of Object.entries(buildSettings ?? {})) {
			if (Array.isArray(value)) {
				buildSettings[name] = value.filter((entry) => !isPluginPath(entry));
			} else if (isPluginPath(value)) {
				delete buildSettings[name];
			}
		}
	}
}
