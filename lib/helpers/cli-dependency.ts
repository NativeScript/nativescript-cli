import * as semver from "semver";

export const CLI_PACKAGE_NAME = "nativescript";

export interface ICliDependencyVersion {
	/** The concrete version picked. */
	version: string;
	/** What goes in package.json: `~version`, or the exact prerelease. */
	spec: string;
}

/**
 * The `nativescript` version a project should depend on: the one `tag`
 * points to, raised to the running CLI's version when that is newer and
 * published. The running copy may have written a config an older CLI cannot
 * read, and pinning an unpublished build would fail the install.
 * @returns undefined when `tag` does not exist.
 */
export async function getCliDependencyVersion(options: {
	tag?: string;
	runningVersion: string;
	packageManager: { getTagVersion(name: string, tag: string): Promise<string> };
	pacoteService: IPacoteService;
	logger: ILogger;
}): Promise<ICliDependencyVersion | undefined> {
	const { runningVersion, packageManager, pacoteService, logger } = options;
	const tag = options.tag || "latest";

	let tagVersion: string;
	try {
		tagVersion = await packageManager.getTagVersion(CLI_PACKAGE_NAME, tag);
	} catch (error) {
		logger.trace(`Could not resolve ${CLI_PACKAGE_NAME}@${tag}.`, error);
	}

	let version = semver.valid(tagVersion) ? tagVersion : undefined;
	if (!version) {
		return undefined;
	}

	if (
		semver.valid(runningVersion) &&
		semver.gt(runningVersion, version) &&
		(await isPublished(runningVersion, pacoteService, logger))
	) {
		version = runningVersion;
	}

	return {
		version,
		spec: semver.prerelease(version) ? version : `~${version}`,
	};
}

async function isPublished(
	version: string,
	pacoteService: IPacoteService,
	logger: ILogger,
): Promise<boolean> {
	try {
		await pacoteService.manifest(`${CLI_PACKAGE_NAME}@${version}`);
		return true;
	} catch (error) {
		logger.trace(`${CLI_PACKAGE_NAME}@${version} is not published.`, error);
		return false;
	}
}

/**
 * Adds the CLI to a package.json's devDependencies unless it already lists
 * it, so `ns` in the project and `import { defineConfig } from 'nativescript'`
 * resolve to the project's own copy.
 * @returns the spec added, or undefined when nothing changed.
 */
export async function addCliDependency(
	packageJson: { dependencies?: any; devDependencies?: any },
	options: Parameters<typeof getCliDependencyVersion>[0],
): Promise<string | undefined> {
	if (
		packageJson.dependencies?.[CLI_PACKAGE_NAME] ||
		packageJson.devDependencies?.[CLI_PACKAGE_NAME]
	) {
		return undefined;
	}

	const cliVersion = await getCliDependencyVersion(options);
	if (!cliVersion) {
		return undefined;
	}

	packageJson.devDependencies = {
		...packageJson.devDependencies,
		[CLI_PACKAGE_NAME]: cliVersion.spec,
	};
	return cliVersion.spec;
}
