import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export const TIZEN_STUDIO_MISSING_MESSAGE =
	"Tizen Studio is needed for Samsung TVs. Install it from https://developer.samsung.com/smarttv, " +
	"or set TIZEN_STUDIO to its folder.";

export interface TizenStudio {
	sdb: string;
	tizen: string;
	/** Where the Certificate Manager keeps its profiles. */
	data: string;
}

const isWindows = process.platform === "win32";

export function findTizenStudio(): TizenStudio | null {
	const candidates = [
		process.env.TIZEN_STUDIO,
		path.join(os.homedir(), "tizen-studio"),
		...(isWindows ? ["C:\\tizen-studio"] : []),
	];
	for (const dir of candidates) {
		const sdb = dir && path.join(dir, "tools", isWindows ? "sdb.exe" : "sdb");
		if (!sdb || !fs.existsSync(sdb)) {
			continue;
		}
		const info = path.join(dir, "sdk.info");
		const data = fs.existsSync(info)
			? fs.readFileSync(info, "utf8").match(/^TIZEN_SDK_DATA_PATH=(.+)$/m)?.[1]
			: undefined;
		return {
			sdb,
			tizen: path.join(
				dir,
				"tools",
				"ide",
				"bin",
				isWindows ? "tizen.bat" : "tizen",
			),
			data: data?.trim() ?? `${dir}-data`,
		};
	}
	return null;
}

export function requireTizenStudio(): TizenStudio {
	const studio = findTizenStudio();
	if (!studio) {
		throw new Error(TIZEN_STUDIO_MISSING_MESSAGE);
	}
	return studio;
}

/** The certificate profile that is active in the Certificate Manager. */
export function activeCertificateProfile(
	studio: TizenStudio,
): string | undefined {
	const profiles = path.join(studio.data, "profile", "profiles.xml");
	return fs.existsSync(profiles)
		? fs
				.readFileSync(profiles, "utf8")
				.match(/<profiles\b[^>]*\bactive="([^"]+)"/)?.[1]
		: undefined;
}
