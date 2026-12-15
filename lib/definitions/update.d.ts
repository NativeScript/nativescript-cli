interface IUpdateController {
	update(updateOptions: IUpdateOptions): Promise<void>;
	shouldUpdate({
		projectDir,
		version,
	}: {
		projectDir: string;
		version?: string;
	}): Promise<boolean>;
	/**
	 * Rewrites an object-form config to use defineConfig, when the project's
	 * installed CLI can read it.
	 * @returns whether the config was changed.
	 */
	updateConfig(projectDir: string): Promise<boolean>;
}

interface IUpdateOptions {
	projectDir: string;
	version?: string;
	frameworkPath?: string;
}
