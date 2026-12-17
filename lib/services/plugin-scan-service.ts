import * as path from "path";
import { resolvePackagePath } from "@rigor789/resolve-package-path";
import { inject } from "../common/di";
import {
	CONFIG_FILE_NAME_TS,
	NODE_MODULES_FOLDER_NAME,
	PACKAGE_JSON_FILE_NAME,
	PLATFORMS_DIR_NAME,
} from "../constants";
import { FileSystem } from "../contracts/file-system";
import { NodeModulesDependenciesBuilder } from "../contracts/internal/node-modules-dependencies-builder";
import {
	PluginScanService,
	ScannedPlugin,
	ScanStatus,
} from "../contracts/internal/plugin-scan-service";
import { Logger } from "../contracts/logger";
import type { IProjectData } from "../definitions/project";

const BUNDLER_CONFIGS: Record<string, string> = {
	webpack: "nativescript.webpack.js",
	vite: "nativescript.vite.mjs",
};

interface IPackageJson {
	name?: string;
	version?: string;
	nativescript?: unknown;
	dependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
}

/** The packages in use, by name: the first one found is the one used. */
type UsedPackages = Map<string, { directory: string; version?: string }>;

export class PluginScanServiceImpl implements PluginScanService {
	private fs = inject(FileSystem);
	private logger = inject(Logger);
	private dependenciesBuilder = inject(NodeModulesDependenciesBuilder);

	public scan(projectData: IProjectData): ScannedPlugin[] {
		const projectDir = this.fs.realpath(projectData.projectDir);
		const packageJson = this.readPackageJson(projectDir) ?? {};
		const packaged = this.getPackaged(projectData);
		const direct = this.getDirect(projectDir, packageJson);
		const requiredBy = this.getRequiredBy(projectDir);
		// rspack reads nativescript.webpack.js.
		const appBundler = projectData.bundler === "vite" ? "vite" : "webpack";

		const directories = new Set([
			...this.getInstalled(projectDir),
			...requiredBy.keys(),
			...[...packaged.values()].map(({ directory }) => directory),
		]);
		// A workspace links its apps in node_modules too.
		directories.delete(projectDir);

		const plugins: ScannedPlugin[] = [];
		for (const directory of directories) {
			const bundlers = Object.keys(BUNDLER_CONFIGS).filter((bundler) =>
				this.fs.exists(path.join(directory, BUNDLER_CONFIGS[bundler])),
			);
			const platforms = this.getNativePlatforms(directory);
			if (!bundlers.length && !platforms.length) {
				continue;
			}

			const { name = path.basename(directory), version } =
				this.readPackageJson(directory) ?? {};
			plugins.push({
				name,
				version,
				directory,
				requiredBy: requiredBy.get(directory),
				...(platforms.length && {
					native: {
						platforms,
						...this.getStatus(name, directory, packaged, () =>
							this.getNotPackagedReason(name, projectData, packageJson),
						),
					},
				}),
				...(bundlers.length && {
					bundlerConfig: {
						bundlers,
						...(bundlers.includes(appBundler) &&
							this.getStatus(
								name,
								directory,
								direct,
								() => "not in the app's package.json",
							)),
					},
				}),
			});
		}

		return plugins.sort(
			(a, b) =>
				a.name.localeCompare(b.name) || a.directory.localeCompare(b.directory),
		);
	}

	private getStatus(
		name: string,
		directory: string,
		used: UsedPackages,
		getReason: () => string,
	): ScanStatus {
		const current = used.get(name);
		if (current?.directory === directory) {
			return { included: true };
		}

		return {
			included: false,
			reason: current
				? `the app uses ${current.version ?? current.directory} instead`
				: getReason(),
		};
	}

	private getNotPackagedReason(
		name: string,
		projectData: IProjectData,
		packageJson: IPackageJson,
	): string {
		if (projectData.ignoredDependencies?.includes(name)) {
			return "in ignoredNativeDependencies";
		}
		if (projectData.nsConfig?.nativeDependencies !== undefined) {
			return "not in nativeDependencies";
		}
		return packageJson.devDependencies?.[name]
			? "only in devDependencies"
			: "not in dependencies";
	}

	private getPackaged(projectData: IProjectData): UsedPackages {
		const packaged: UsedPackages = new Map();
		const dependencies = this.dependenciesBuilder.getProductionDependencies(
			projectData.projectDir,
			projectData.ignoredDependencies,
			projectData.nsConfig?.nativeDependencies,
		);
		for (const { name, directory, version } of dependencies) {
			if (!packaged.has(name)) {
				packaged.set(name, { directory: this.fs.realpath(directory), version });
			}
		}
		return packaged;
	}

	private getDirect(
		projectDir: string,
		packageJson: IPackageJson,
	): UsedPackages {
		const direct: UsedPackages = new Map();
		for (const name of this.getListed(packageJson)) {
			const directory = this.resolve(name, projectDir);
			if (directory) {
				direct.set(name, {
					directory,
					version: this.readPackageJson(directory)?.version,
				});
			}
		}
		return direct;
	}

	/**
	 * Every package reached from the package.json files from `projectDir`
	 * upwards, with the name of the one that brings it in, if they don't list it.
	 * Also finds what pnpm keeps out of the top-level `node_modules`.
	 */
	private getRequiredBy(projectDir: string): Map<string, string | undefined> {
		const requiredBy = new Map<string, string | undefined>();
		const queue: { name: string; from: string; parent?: string }[] = [];
		for (const from of this.getDirectoriesUp(projectDir)) {
			const packageJson = this.readPackageJson(from);
			queue.push(
				...this.getListed(packageJson ?? {}).map((name) => ({ name, from })),
			);
		}

		for (const { name, from, parent } of queue) {
			const directory = this.resolve(name, from);
			if (!directory || requiredBy.has(directory)) {
				continue;
			}

			requiredBy.set(directory, parent);
			const dependencies = this.readPackageJson(directory)?.dependencies;
			for (const dependency of Object.keys(dependencies ?? {})) {
				queue.push({ name: dependency, from: directory, parent: name });
			}
		}

		return requiredBy;
	}

	private getInstalled(projectDir: string): Set<string> {
		const installed = new Set<string>();
		const addFrom = (nodeModules: string) => {
			for (const entry of this.readDirectory(nodeModules)) {
				if (entry.startsWith(".")) {
					continue;
				}

				const names = entry.startsWith("@")
					? this.readDirectory(path.join(nodeModules, entry)).map((name) =>
							path.join(entry, name),
						)
					: [entry];
				for (const name of names) {
					const directory = path.join(nodeModules, name);
					if (!this.fs.exists(path.join(directory, PACKAGE_JSON_FILE_NAME))) {
						continue;
					}

					const realPath = this.fs.realpath(directory);
					if (!installed.has(realPath)) {
						installed.add(realPath);
						addFrom(path.join(realPath, NODE_MODULES_FOLDER_NAME));
					}
				}
			}
		};

		for (const directory of this.getDirectoriesUp(projectDir)) {
			addFrom(path.join(directory, NODE_MODULES_FOLDER_NAME));
		}
		return installed;
	}

	private getNativePlatforms(directory: string): string[] {
		const platforms = ["android", "ios"].filter(
			(platform) =>
				this.fs.exists(path.join(directory, PLATFORMS_DIR_NAME, platform)) ||
				(platform === "ios" && this.hasSwiftPackages(directory)),
		);

		// Without this key the CLI doesn't take a package for a plugin.
		return platforms.length && this.readPackageJson(directory)?.nativescript
			? platforms
			: [];
	}

	private hasSwiftPackages(directory: string): boolean {
		const configPath = path.join(directory, CONFIG_FILE_NAME_TS);
		return (
			this.fs.exists(configPath) &&
			this.fs.readText(configPath).includes("SPMPackages")
		);
	}

	private getListed(packageJson: IPackageJson): string[] {
		return Object.keys({
			...packageJson.dependencies,
			...packageJson.devDependencies,
		});
	}

	private resolve(name: string, from: string): string | undefined {
		const directory = resolvePackagePath(name, { paths: [from] });
		return directory ? this.fs.realpath(directory) : undefined;
	}

	private getDirectoriesUp(directory: string): string[] {
		const parent = path.dirname(directory);
		return parent === directory
			? [directory]
			: [directory, ...this.getDirectoriesUp(parent)];
	}

	private readDirectory(directory: string): string[] {
		return this.fs.exists(directory) &&
			this.fs.getFsStats(directory).isDirectory()
			? this.fs.readDirectory(directory)
			: [];
	}

	private readPackageJson(directory: string): IPackageJson | undefined {
		const packageJsonPath = path.join(directory, PACKAGE_JSON_FILE_NAME);
		if (!this.fs.exists(packageJsonPath)) {
			return undefined;
		}

		try {
			return this.fs.readJson(packageJsonPath);
		} catch (err) {
			this.logger.trace(`Skipping ${packageJsonPath}: ${err.message}`);
			return undefined;
		}
	}
}
