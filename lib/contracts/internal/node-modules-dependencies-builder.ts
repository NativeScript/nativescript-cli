import { LegacyContract } from "../../common/di/contract";
import type { IDependencyData } from "../../declarations";
import type { NativeDependencies } from "../../nativescript-config/types";

/**
 * Finds the packages whose native code goes into the app.
 */
@LegacyContract({ name: "nodeModulesDependenciesBuilder" })
export abstract class NodeModulesDependenciesBuilder {
	/**
	 * The project's dependencies and, recursively, theirs.
	 * @param ignore Names of packages to leave out. Their own dependencies stay.
	 * @param nativeDependencies The project's `nativeDependencies` setting. When
	 * set, the packages it selects are used in place of the `dependencies` in
	 * the project's package.json, and one that can't be found is an error.
	 */
	abstract getProductionDependencies(
		projectPath: string,
		ignore?: string[],
		nativeDependencies?: NativeDependencies,
	): IDependencyData[];
}
