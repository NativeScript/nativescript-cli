import { InjectionToken } from "../di/injection-token";

/**
 * Whether this process is going to run a command line. Only the CLI's own
 * entry point provides `true`; a process that uses the CLI as a library never
 * parses a command's options, so nothing may wait for that parse.
 */
export const COMMAND_LINE_EXPECTED = new InjectionToken<boolean>({
	factory: () => false,
});
