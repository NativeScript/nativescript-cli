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
	 * installed CLI can read it. CLIs before 9.2 cannot read the result, so
	 * without `defineConfig` the user is asked, or told about the option when
	 * there is nobody to ask.
	 * @returns whether the config was changed.
	 */
	updateConfig(projectDir: string, defineConfig?: boolean): Promise<boolean>;
}

interface IUpdateOptions {
	projectDir: string;
	version?: string;
	frameworkPath?: string;
	/** Whether to rewrite the config to use defineConfig. Unset: ask. */
	defineConfig?: boolean;
}
