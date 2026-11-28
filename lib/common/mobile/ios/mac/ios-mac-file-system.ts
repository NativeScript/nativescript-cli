import { EOL } from "os";
import { IOSSimulatorFileSystem } from "../simulator/ios-simulator-file-system";
import { IFileSystem } from "../../../declarations";

/**
 * The installed app is a directory on this machine, so every transfer is a
 * local copy, the same as on a simulator.
 */
export class IOSMacFileSystem extends IOSSimulatorFileSystem {
	constructor($fs: IFileSystem, $logger: ILogger) {
		super(null, $fs, $logger);
	}

	public async listFiles(devicePath: string): Promise<void> {
		this.$logger.info("Listing %s", devicePath);
		this.$logger.info(this.$fs.readDirectory(devicePath).join(EOL));
	}
}
