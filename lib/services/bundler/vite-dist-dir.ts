import { VITE_DIST_FOLDER_NAME } from "../../constants";

/**
 * Project-relative directory Vite stages its output in before the CLI
 * copies it into the platform app. Each platform gets its own directory
 * so concurrent iOS and Android sessions (separate terminals or one
 * `ns run`) never overwrite each other's bundle or vendor manifest.
 * `NS_VITE_DIST_DIR` overrides it verbatim.
 */
export function getViteDistRelativeDir(platform: string): string {
	return process.env.NS_VITE_DIST_DIR || `${VITE_DIST_FOLDER_NAME}/${platform}`;
}
