// The config's shape is owned by the project's @nativescript/core. The CLI
// does not depend on core, so this only resolves inside a project; elsewhere
// (including the CLI's own build, under skipLibCheck) it degrades to `any`.
import type { NativeScriptConfig as CoreNativeScriptConfig } from "@nativescript/core";

export type NativeScriptConfig = CoreNativeScriptConfig;
