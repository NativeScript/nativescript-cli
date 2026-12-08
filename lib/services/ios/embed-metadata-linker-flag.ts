/**
 * `ld` accepts a repeated `-sectcreate` for the same section and concatenates
 * the files, so the metadata directive must be set, never appended: each extra
 * copy adds a full metadata file to the host executable.
 */

/**
 * A metadata directive and its path. The path is either quoted — optionally
 * carrying the JSON escaping an `OTHER_LDFLAGS` array entry has, i.e. `\"p\"` —
 * or unquoted with no spaces.
 */
const METADATA_DIRECTIVE =
	/-sectcreate\s+__DATA\s+__TNSMetadata\s+(?:\\"(?:[^"\\]|\\[\s\S])*?\\"|"(?:[^"\\]|\\[\s\S])*?"|[^\s"\\]+)/g;

const INHERITED = "$(inherited)";

/** The flag value as `nativescript-dev-xcode` stores it: one JSON-quoted string. */
export function metadataSectionFlag(metadataFilePath: string): string {
	return JSON.stringify(
		`-sectcreate __DATA __TNSMetadata "${metadataFilePath}"`,
	);
}

/**
 * Removes metadata directives from a single `OTHER_LDFLAGS` entry.
 *
 * Only the directive goes away: a scalar entry can hold several flags at once
 * (`"$(inherited)" -ObjC`), so its other flags — and the quote that closes the
 * entry — have to survive. Entries without a directive are returned untouched,
 * so unrelated spacing is never rewritten.
 */
function stripMetadataDirectives(entry: string): string {
	const directiveWithSurroundingSpace = new RegExp(
		`([ \\t]*)${METADATA_DIRECTIVE.source}([ \\t]*)`,
		"g",
	);
	let matched = false;
	const without = entry.replace(
		directiveWithSurroundingSpace,
		(_match, before: string, after: string) => {
			matched = true;
			return before && after ? " " : "";
		},
	);
	if (!matched) {
		return entry;
	}

	return without.trim();
}

/** True when an entry held nothing but the directive once it was removed. */
function isEmptyEntry(entry: string): boolean {
	return /^[\s"']*$/.test(entry);
}

/**
 * Rewrites the build configurations of `project`'s product so `OTHER_LDFLAGS`
 * ends up with exactly one metadata directive.
 *
 * Configurations are selected the same way `addToOtherLinkerFlags` selects them
 * (by the project's `PRODUCT_NAME`), so other targets in the host project keep
 * their own linker flags.
 */
export function setMetadataSectionFlag(project: any, flag: string): void {
	const configurations = project.pbxXCBuildConfigurationSection() || {};
	const productName = project.productName;

	for (const key of Object.keys(configurations)) {
		if (/_comment$/.test(key)) {
			continue;
		}

		const buildSettings = configurations[key].buildSettings;
		if (!buildSettings) {
			continue;
		}

		const currentProductName = buildSettings.PRODUCT_NAME;
		const unquotedProductName =
			typeof currentProductName === "string"
				? currentProductName.replace(/^"(.*)"$/, "$1")
				: currentProductName;
		if (unquotedProductName !== productName) {
			continue;
		}

		const current = buildSettings.OTHER_LDFLAGS;
		const entries: any[] = Array.isArray(current)
			? current
			: current === undefined
				? []
				: [current];

		const kept: any[] = [];
		for (const entry of entries) {
			if (typeof entry !== "string") {
				kept.push(entry);
				continue;
			}

			const stripped = stripMetadataDirectives(entry);
			if (!isEmptyEntry(stripped)) {
				kept.push(stripped);
			}
		}

		// Seed `$(inherited)` only when nothing else is set, as
		// `addToOtherLinkerFlags` does: a host that left it out did so on purpose.
		if (kept.length === 0) {
			kept.push(JSON.stringify(INHERITED));
		}

		kept.push(flag);
		buildSettings.OTHER_LDFLAGS = kept;
	}
}
