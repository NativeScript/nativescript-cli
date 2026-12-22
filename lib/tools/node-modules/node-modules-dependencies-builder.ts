import * as path from "path";
import { CONFIG_FILE_NAME_DISPLAY, PACKAGE_JSON_FILE_NAME } from "../../constants";
import { IDependencyData } from "../../declarations";
import * as _ from "lodash";
import { inject, provide } from "../../common/di";
import { injector } from "../../common/yok";
import { Errors } from "../../contracts/errors";
import { FileSystem } from "../../contracts/file-system";
import { NodeModulesDependenciesBuilder } from "../../contracts/internal/node-modules-dependencies-builder";
import { resolveNativeDependencies } from "../../nativescript-config";
import type { NativeDependencies } from "../../nativescript-config/types";
import { resolvePackagePath } from "@rigor789/resolve-package-path";

interface IDependencyDescription {
	parent: IDependencyDescription;
	parentDir: string;
	name: string;
	depth: number;
	/** Where the package is, when that is already known. */
	directory?: string;
}

export class NodeModulesDependenciesBuilderImpl
	implements NodeModulesDependenciesBuilder
{
	private fs = inject(FileSystem);
	private errors = inject(Errors);

	public getProductionDependencies(
		projectPath: string,
		ignore?: string[],
		nativeDependencies?: NativeDependencies,
	): IDependencyData[] {
		const projectPackageJsonPath = path.join(
			projectPath,
			PACKAGE_JSON_FILE_NAME,
		);
		const packageJsonContent = this.fs.readJson(projectPackageJsonPath);
		const dependencies = _.keys(packageJsonContent?.dependencies);

		const resolvedDependencies: IDependencyData[] = [];

		const queue: IDependencyDescription[] =
			nativeDependencies === undefined
				? dependencies.map((dependencyName) => ({
						parent: null as any,
						parentDir: projectPath,
						name: dependencyName,
						depth: 0,
					}))
				: this.getListedDependencies(
						projectPath,
						resolveNativeDependencies(nativeDependencies, dependencies),
						ignore,
					);

		while (queue.length) {
			const currentModule = queue.shift();
			const resolvedDependency = this.findModule(
				currentModule,
				resolvedDependencies,
				projectPath,
			);

			if (
				resolvedDependency &&
				!_.some(
					resolvedDependencies,
					(r) => r.directory === resolvedDependency.directory,
				)
			) {
				_.each(resolvedDependency.dependencies, (d) => {
					const dependency: IDependencyDescription = {
						parent: currentModule,
						name: d,
						parentDir: resolvedDependency.directory,
						depth: resolvedDependency.depth + 1,
					};

					const shouldAdd = !_.some(
						queue,
						(element) =>
							element.parent === dependency.parent &&
							element.name === dependency.name &&
							element.parentDir === dependency.parentDir &&
							element.depth === dependency.depth,
					);

					if (shouldAdd) {
						queue.push(dependency);
					}
				});

				resolvedDependencies.push(resolvedDependency);
			}
		}
		if (ignore && ignore.length > 0) {
			return resolvedDependencies.filter((d) => ignore.indexOf(d.name) === -1);
		}
		return resolvedDependencies;
	}

	private getListedDependencies(
		projectPath: string,
		entries: string[],
		ignore: string[] = [],
	): IDependencyDescription[] {
		const listed: IDependencyDescription[] = [];
		const missing: string[] = [];

		for (const entry of entries) {
			const isPath = entry.startsWith(".") || path.isAbsolute(entry);
			const directory = isPath
				? path.resolve(projectPath, entry)
				: resolvePackagePath(entry, { paths: [projectPath] });
			const packageJsonPath =
				directory && path.join(directory, PACKAGE_JSON_FILE_NAME);
			if (!packageJsonPath || !this.fs.exists(packageJsonPath)) {
				if (!ignore.includes(entry)) {
					missing.push(entry);
				}
				continue;
			}

			listed.push({
				parent: null,
				parentDir: projectPath,
				name:
					(isPath && this.fs.readJson(packageJsonPath).name) ||
					(isPath ? path.basename(directory) : entry),
				depth: 0,
				// Packages found by name come with symlinks resolved, so a path to
				// the same package has to as well to be recognized as that one.
				directory: isPath ? this.fs.realpath(directory) : directory,
			});
		}

		if (missing.length) {
			this.errors.fail(
				`Could not find ${missing.join(", ")}, listed in nativeDependencies in the ${CONFIG_FILE_NAME_DISPLAY}. Install what is missing or take it off the list.`,
			);
		}

		return listed;
	}

	private findModule(
		depDescription: IDependencyDescription,
		resolvedDependencies: IDependencyData[],
		rootPath: string,
	): IDependencyData {
		try {
			const parentModulesPath =
				depDescription?.parentDir ?? depDescription?.parent?.parentDir;

			let modulePath: string =
				depDescription.directory ??
				resolvePackagePath(depDescription.name, {
					paths: [parentModulesPath],
				});

			// perhaps traverse up the tree here?
			if (!modulePath) {
				// fallback to searching in the root path
				modulePath = resolvePackagePath(depDescription.name, {
					paths: [rootPath],
				});
			}

			// if we failed to find the module...
			if (!modulePath) {
				return null;
			}

			// if we already resolved this dependency, we return null to avoid a duplicate resolution
			if (
				resolvedDependencies.some((r) => {
					return r.name === depDescription.name && r.directory === modulePath;
				})
			) {
				return null;
			}

			return this.getDependencyData(
				depDescription.name,
				modulePath,
				depDescription.depth,
			);
		} catch (err) {
			return null;
		}
	}

	private getDependencyData(
		name: string,
		directory: string,
		depth: number,
	): IDependencyData {
		const dependency: IDependencyData = {
			name,
			directory,
			depth,
			version: null,
		};

		const packageJsonPath = path.join(directory, PACKAGE_JSON_FILE_NAME);
		const packageJsonExists = this.fs.getLsStats(packageJsonPath).isFile();

		if (packageJsonExists) {
			const packageJsonContents = this.fs.readJson(packageJsonPath);

			dependency.version = packageJsonContents.version;
			if (!!packageJsonContents.nativescript) {
				// add `nativescript` property, necessary for resolving plugins
				dependency.nativescript = packageJsonContents.nativescript;
			}

			dependency.dependencies = _.keys(packageJsonContents.dependencies);
			return dependency;
		}

		return null;
	}
}

injector.register(
	provide(NodeModulesDependenciesBuilder, NodeModulesDependenciesBuilderImpl),
);
