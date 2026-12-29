import * as fs from "fs";
import * as path from "path";

export interface DevEco {
	home: string;
	sdk: string;
	native: string;
	hdc: string;
	emulator: string;
	ohpm: string;
	hvigorw: string;
	node: string;
	java?: string;
}

const isWindows = process.platform === "win32";

const DEFAULT_HOMES: { [platform: string]: string[] } = {
	darwin: ["/Applications/DevEco-Studio.app/Contents"],
	win32: [
		"C:\\Program Files\\Huawei\\DevEco Studio",
		"C:\\Program Files\\DevEco Studio",
	],
	linux: [],
};

export const DEVECO_MISSING_MESSAGE =
	"DevEco Studio was not found. Install it from https://developer.huawei.com/consumer/en/deveco-studio/, " +
	"or set DEVECO_HOME to its folder (on macOS, the app's Contents) or to the folder of the command line tools.";

function firstExisting(...candidates: string[]): string | undefined {
	return candidates.find((c) => fs.existsSync(c));
}

export function findDevEco(
	env: NodeJS.ProcessEnv = process.env,
): DevEco | undefined {
	const candidates = env.DEVECO_HOME
		? [env.DEVECO_HOME, path.join(env.DEVECO_HOME, "Contents")]
		: (DEFAULT_HOMES[process.platform] ?? []);
	const home = candidates.find((c) => fs.existsSync(path.join(c, "sdk")));
	if (!home) {
		return undefined;
	}
	const sdk = path.join(home, "sdk");
	const openHarmony = path.join(sdk, "default", "openharmony");
	// the command line tools have them at the top
	const tools = firstExisting(path.join(home, "tools")) ?? home;
	const script = isWindows ? ".bat" : "";
	const executable = isWindows ? ".exe" : "";
	return {
		home,
		sdk,
		native: path.join(openHarmony, "native"),
		hdc: path.join(openHarmony, "toolchains", `hdc${executable}`),
		emulator: path.join(tools, "emulator", `Emulator${executable}`),
		ohpm: path.join(tools, "ohpm", "bin", `ohpm${script}`),
		hvigorw: path.join(tools, "hvigor", "bin", `hvigorw${script}`),
		node:
			firstExisting(path.join(home, "tools", "node")) ??
			path.join(home, "tool", "node"),
		java:
			firstExisting(
				path.join(home, "jbr", "Contents", "Home"),
				path.join(home, "jbr"),
			) ?? env.JAVA_HOME,
	};
}

export function requireDevEco(): DevEco {
	const deveco = findDevEco();
	if (!deveco) {
		throw new Error(DEVECO_MISSING_MESSAGE);
	}
	return deveco;
}
