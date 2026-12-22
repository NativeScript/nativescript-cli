import { injector } from "./common/yok";
import { defineConfig, loadConfig, mergeConfig } from "./nativescript-config";
require("./nativescript-cli-lib-bootstrap");

export { defineConfig, loadConfig, mergeConfig } from "./nativescript-config";
export type {
	ConfigEnv,
	ConfigExport,
	ConfigFn,
	LoadConfigOptions,
} from "./nativescript-config";
export type * from "./nativescript-config/types";

// The legacy require("nativescript") surface replaces this module's exports,
// so the config helpers are put on it as well.
Object.assign(injector.publicApi, { defineConfig, loadConfig, mergeConfig });

module.exports = injector.publicApi;
