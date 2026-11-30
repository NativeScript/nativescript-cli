import { LegacyContract } from "../../common/di/contract";

/**
 * Describes operating system-related utility methods.
 */
@LegacyContract({ name: "osInfo" })
export abstract class OsInfo {
	/** The operating system name. */
	abstract type(): string;

	/** The operating system release. */
	abstract release(): string;

	/** The operating system bitness. */
	abstract arch(): string;

	/** The operating system platform. */
	abstract platform(): string;
}
