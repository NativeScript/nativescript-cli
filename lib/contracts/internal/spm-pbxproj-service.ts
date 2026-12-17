import { LegacyContract } from "../../common/di/contract";

/**
 * Edits the Swift package references of an Xcode project.
 */
@LegacyContract({ name: "spmPbxprojService" })
export abstract class SPMPbxprojService {
	/**
	 * Links the packages into their targets, leaving the ones already there.
	 * @returns Whether the Xcode project could be updated.
	 */
	abstract addPackages(
		projectRoot: string,
		assignments: IosSPMPackageAssignment[],
	): boolean;

	/**
	 * Like {@link addPackages}, and also removes the packages an earlier call
	 * added that `assignments` no longer lists. Packages added any other way are
	 * left alone.
	 */
	abstract syncPackages(
		projectRoot: string,
		assignments: IosSPMPackageAssignment[],
	): boolean;
}
