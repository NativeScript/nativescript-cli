// This function must be separate to avoid dependencies on C++ modules - it must execute precisely when other functions cannot

import { color } from "../color";
import { ISystemWarning } from "./declarations";
import { SystemWarningsSeverity } from "../definitions/system-warnings";

// Use only ES5 code here - pure JavaScript can be executed with any Node.js version (even 0.10, 0.12).
/* tslint:disable:no-var-keyword no-var-requires prefer-const*/
var os = require("os");
var semver = require("semver");
var util = require("util");

// These versions cannot be used with CLI due to bugs in the node itself.
// We are absolutely sure we cannot work with them, so inform the user if he is trying to use any of them and exit the process.
var versionsCausingFailure = ["0.10.34", "4.0.0", "4.2.0", "5.0.0"];
var minimumRequiredVersion = "8.0.0";

interface INodeVersionOpts {
	supportedVersionsRange: string;
	cliName: string;
	nodeVer: string;
}

function getNodeVersionOpts(): INodeVersionOpts {
	var supportedVersionsRange = require("../../package.json").engines.node;
	var cliName = "NativeScript";
	var nodeVer = process.version.substr(1);
	return {
		supportedVersionsRange: supportedVersionsRange,
		cliName: cliName,
		nodeVer: nodeVer,
	};
}

export function verifyNodeVersion(): void {
	var verificationOpts = getNodeVersionOpts();
	var cliName = verificationOpts.cliName;
	var supportedVersionsRange = verificationOpts.supportedVersionsRange;
	var nodeVer = verificationOpts.nodeVer;

	if (
		versionsCausingFailure.indexOf(nodeVer) !== -1 ||
		!semver.valid(nodeVer) ||
		semver.lt(nodeVer, minimumRequiredVersion)
	) {
		console.error(
			color.bold(
				color.red(
					util.format(
						"%sNode.js '%s' is not supported. To be able to work with %s CLI, install any Node.js version in the following range: %s.%s",
						os.EOL,
						nodeVer,
						cliName,
						supportedVersionsRange,
						os.EOL,
					),
				),
			),
		);
		process.exit(1);
	}
}

export function isSupportedNodeVersion(
	nodeVer: string,
	supportedVersionsRange: string,
): boolean {
	// Without includePrerelease semver rejects every nightly, alpha and rc build,
	// however new it is.
	return semver.satisfies(nodeVer, supportedVersionsRange, {
		includePrerelease: true,
	});
}

var nodeWarn: ISystemWarning = undefined;
export function getNodeWarning(): ISystemWarning {
	if (nodeWarn === undefined) {
		nodeWarn = null;
		var verificationOpts = getNodeVersionOpts();
		var supportedVersionsRange = verificationOpts.supportedVersionsRange;
		var nodeVer = verificationOpts.nodeVer;

		if (!isSupportedNodeVersion(nodeVer, supportedVersionsRange)) {
			nodeWarn = {
				message: util.format(
					"Node.js %s is not supported by %s CLI, which requires %s. Install the latest Node.js LTS version from https://nodejs.org.",
					nodeVer,
					verificationOpts.cliName,
					supportedVersionsRange,
				),
				severity: SystemWarningsSeverity.medium,
			};
		}
	}

	return nodeWarn;
}
/* tslint:enable */
