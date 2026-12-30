import * as path from "path";
import * as util from "util";
import * as _ from "lodash";
import { annotate, getValueFromNestedObject } from "../helpers";
import { reportDeprecation } from "../deprecation";
import { createHookInvocation, isHookDefinition } from "../define-hook";
import type { HookMiddleware, HookDefinition } from "../define-hook";
import { runInInjectionContext } from "../di/inject";
import {
	AnalyticsEventLabelDelimiter,
	CONFIG_FILE_NAME_DISPLAY,
	HOOKS_DIR_NAME,
} from "../../constants";
import { IOptions, IPerformanceService } from "../../declarations";
import {
	IHook,
	IHooksService,
	IDictionary,
	IChildProcess,
	IFileSystem,
	IErrors,
	IProjectHelper,
	IStringDictionary,
	IHookExecutionOptions,
} from "../declarations";
import { INsConfig, IProjectConfigService } from "../../definitions/project";
import {
	hasEntryFor,
	isPluginHooksEntry,
	isSameHookType,
	parseGeneratedHook,
	PluginHook,
	PluginHookSelection,
	selectPluginHooks,
} from "../../helpers/plugin-hooks";
import {
	checkLockedHook,
	LOCK_FILE_NAME,
	readHooksLock,
} from "../../helpers/hooks-lock";
import { IInjector } from "../definitions/yok";
import { injector } from "../yok";
import { color } from "../../color";
import { memoize } from "../decorators";

class Hook implements IHook {
	constructor(
		public name: string,
		public fullPath: string,
		/** Unset when the script itself decides. */
		public inProcess?: boolean,
	) {}
}

export class HooksService implements IHooksService {
	private static HOOKS_DIRECTORY_NAME = "hooks";

	private cachedHooks: IDictionary<IHook[]>;

	private hooksDirectories: string[];

	private shownWarnings = new Set<string>();

	constructor(
		private $childProcess: IChildProcess,
		private $fs: IFileSystem,
		private $logger: ILogger,
		private $errors: IErrors,
		private $config: Config.IConfig,
		private $staticConfig: Config.IStaticConfig,
		private $injector: IInjector,
		private $projectHelper: IProjectHelper,
		private $options: IOptions,
		private $performanceService: IPerformanceService,
		private $projectConfigService: IProjectConfigService,
	) {}

	public get hookArgsName(): string {
		return "hookArgs";
	}

	@memoize({
		shouldCache() {
			// only cache if we have hooks directories, the only case to
			// not have hooks directories is when the project dir is
			// not set yet, ie. when creating a project.
			return !!this.hooksDirectories.length;
		},
	})
	private initialize(projectDir: string): void {
		this.cachedHooks = {};

		this.hooksDirectories = [];

		projectDir = projectDir || this.$projectHelper.projectDir;

		if (projectDir) {
			this.hooksDirectories.push(
				path.join(projectDir, HooksService.HOOKS_DIRECTORY_NAME),
			);
		}

		this.$logger.trace(
			"Hooks directories: " + util.inspect(this.hooksDirectories),
		);

		const customHooks = this.$projectConfigService.getValue("hooks", []);

		if (customHooks.length) {
			this.$logger.trace("Custom hooks: " + util.inspect(customHooks));
		}
	}

	private static formatHookName(commandName: string): string {
		// Remove everything after | (including the pipe)
		return commandName.replace(/\|[\s\S]*$/, "");
	}

	public executeBeforeHooks(
		commandName: string,
		hookArguments?: IDictionary<any>,
		options?: IHookExecutionOptions,
	): Promise<HookMiddleware[]> {
		const beforeHookName = `before-${HooksService.formatHookName(commandName)}`;
		const traceMessage = `BeforeHookName for command ${commandName} is ${beforeHookName}`;
		return this.executeHooks(
			beforeHookName,
			traceMessage,
			hookArguments,
			!!(options && options.consumesMiddlewares),
		);
	}

	public executeAfterHooks(
		commandName: string,
		hookArguments?: IDictionary<any>,
	): Promise<void> {
		const afterHookName = `after-${HooksService.formatHookName(commandName)}`;
		const traceMessage = `AfterHookName for command ${commandName} is ${afterHookName}`;
		return this.executeHooks(afterHookName, traceMessage, hookArguments, false);
	}

	private async executeHooks(
		hookName: string,
		traceMessage: string,
		hookArguments: IDictionary<any>,
		consumesMiddlewares: boolean,
	): Promise<any> {
		if (this.$config.DISABLE_HOOKS || !this.$options.hooks) {
			return;
		}

		const hookArgs: any = hookArguments && hookArguments[this.hookArgsName];
		let projectDir = hookArgs && hookArgs.projectDir;
		if (!projectDir && hookArgs) {
			const candidate = getValueFromNestedObject(hookArgs, "projectDir");
			projectDir = candidate && candidate.projectDir;
		}

		this.$logger.trace(`Project dir from hooksArgs is: ${projectDir}.`);

		this.initialize(projectDir);

		this.$logger.trace(traceMessage);
		const results: any[] = [];
		try {
			const configHooks: INsConfig["hooks"] =
				this.$projectConfigService.getValue("hooks", []);
			const pluginHooks = selectPluginHooks(
				this.$fs,
				this.$projectHelper.projectDir,
				configHooks,
			);

			for (const hooksDirectory of this.hooksDirectories) {
				results.push(
					await this.executeHooksInDirectory(
						hooksDirectory,
						hookName,
						hookArguments,
						consumesMiddlewares,
						pluginHooks,
					),
				);
			}

			for (const { directory, hook } of this.getConfigHooksByName(
				hookName,
				configHooks,
				pluginHooks,
			)) {
				results.push(
					await this.executeHook(
						directory,
						hookName,
						hook,
						hookArguments,
						consumesMiddlewares,
					),
				);
			}
		} catch (err) {
			this.$logger.trace(`Failed during hook execution ${hookName}.`);
			this.$errors.fail(err.message || err);
		}

		return _.flatten(results);
	}

	private isESModule(hook: IHook): boolean {
		const ext = path.extname(hook.fullPath).toLowerCase();
		return ext === ".mjs";
	}

	private async executeHook(
		directoryPath: string,
		hookName: string,
		hook: Hook,
		hookArguments: IDictionary<any>,
		consumesMiddlewares: boolean,
	): Promise<any> {
		hookArguments = hookArguments || {};

		let result;

		const relativePath = path.relative(directoryPath, hook.fullPath);
		const trackId = relativePath.replace(
			new RegExp("\\" + path.sep, "g"),
			AnalyticsEventLabelDelimiter,
		);
		const isESM = this.isESModule(hook);
		let command: string;
		let inProc = false;
		if (hook.inProcess === undefined) {
			command = this.getSheBangInterpreter(hook);
		} else {
			command = process.argv[0];
			inProc = hook.inProcess;
		}
		if (!command) {
			command = hook.fullPath;
			if (
				[".mjs", ".cjs", ".js"].includes(
					path.extname(hook.fullPath).toLowerCase(),
				)
			) {
				command = process.argv[0];
				inProc = isESM
					? true
					: this.shouldExecuteInProcess(this.$fs.readText(hook.fullPath));
			}
		}

		const startTime = this.$performanceService.now();
		if (inProc) {
			this.$logger.trace(
				"Executing %s hook at location %s in-process",
				hookName,
				hook.fullPath,
			);
			let hookEntryPoint;
			if (isESM) {
				const { default: hookFn } = await import(hook.fullPath);
				hookEntryPoint = hookFn;
			} else {
				const hookModule = require(hook.fullPath);
				// transpiled ES modules expose the hook as `exports.default`.
				hookEntryPoint =
					hookModule && typeof hookModule.default === "function"
						? hookModule.default
						: hookModule;
			}

			// Covers both a `.mjs` default export and tsc's CommonJS emit of
			// `export default`, whose value lands under `.default`.
			const definitionCandidate =
				(hookEntryPoint && hookEntryPoint.default) ?? hookEntryPoint;

			// Reserved: a future release may accept several definitions from one
			// file, so an array must not silently do nothing until then.
			if (Array.isArray(definitionCandidate)) {
				throw new Error(
					`${hook.fullPath} exports an array, which is not a supported hook entry point. Export a single hook definition or function per file.`,
				);
			}

			if (isHookDefinition(definitionCandidate)) {
				result = await this.executeHookDefinition(
					definitionCandidate,
					hookName,
					hook,
					hookArguments,
					consumesMiddlewares,
				);
			} else if (typeof hookEntryPoint !== "function") {
				// A definition is a plain object, so this guard has to stay below the
				// definition check.
				this.$logger.warn(
					`${hook.fullPath} will NOT be executed because it does not export a function.`,
				);
				return;
			} else {
				this.$logger.trace(`Validating ${hookName} arguments.`);

				const invalidArguments = this.validateHookArguments(
					hookEntryPoint,
					hook.fullPath,
				);

				if (invalidArguments.length) {
					this.$logger.warn(
						`${
							hook.fullPath
						} will NOT be executed because it has invalid arguments - ${color.grey(
							invalidArguments.join(", "),
						)}.`,
					);
					return;
				}

				// HACK for backwards compatibility:
				// In case $projectData wasn't resolved by the time we got here (most likely we got here without running a command but through a service directly)
				// then it is probably passed as a hookArg
				// if that is the case then pass it directly to the hook instead of trying to resolve $projectData via injector
				// This helps make hooks stateless
				const projectDataHookArg =
					hookArguments["hookArgs"] && hookArguments["hookArgs"]["projectData"];
				if (projectDataHookArg) {
					hookArguments["projectData"] = hookArguments["$projectData"] =
						projectDataHookArg;
				}

				// Only param-name *service* injection is on the deprecation track; a
				// hook declaring nothing but `hookArgs` (or no parameters) already
				// follows the recommended pattern and must not be flagged.
				const usesParamNameInjection = (<string[]>(
					hookEntryPoint.$inject.args
				)).some((argument) => argument !== this.hookArgsName);
				if (usesParamNameInjection) {
					reportDeprecation({
						api: "hooks.param-name-signature",
						detail: hook.fullPath,
						logger: this.$logger,
					});
				}

				const maybePromise = this.$injector.resolve(
					hookEntryPoint,
					hookArguments,
				);
				if (maybePromise) {
					this.$logger.trace("Hook promises to signal completion");
					try {
						result = await maybePromise;
					} catch (err) {
						if (
							err &&
							_.isBoolean(err.stopExecution) &&
							err.errorAsWarning === true
						) {
							this.$logger.warn(err.message || err);
						} else {
							// Print the actual error with its callstack, so it is easy to find out which hooks is causing troubles.
							this.$logger.error(err);
							throw (
								err || new Error(`Failed to execute hook: ${hook.fullPath}.`)
							);
						}
					}

					this.$logger.trace("Hook completed");
				}
			}
		} else {
			const environment = this.prepareEnvironment(hook.fullPath);
			this.$logger.trace(
				"Executing %s hook at location %s with environment ",
				hookName,
				hook.fullPath,
				environment,
			);

			const output = await this.$childProcess.spawnFromEvent(
				command,
				[hook.fullPath],
				"close",
				environment,
				{ throwError: false },
			);
			result = output;

			if (output.exitCode !== 0) {
				throw new Error(output.stdout + output.stderr);
			}

			this.$logger.trace(
				"Finished executing %s hook at location %s with environment ",
				hookName,
				hook.fullPath,
				environment,
			);
		}
		const endTime = this.$performanceService.now();
		this.$performanceService.processExecutionData(trackId, startTime, endTime, [
			hookArguments,
		]);

		return result;
	}

	private async executeHookDefinition(
		definition: HookDefinition,
		hookName: string,
		hook: IHook,
		hookArguments: IDictionary<any>,
		consumesMiddlewares: boolean,
	): Promise<HookMiddleware[] | undefined> {
		// The name decides when a hook fires, so a disagreeing one is a mistake
		// with no safe reading — running it anyway would fire it at a point its
		// author never wrote it for.
		if (definition.name !== hookName) {
			this.$logger.warn(
				`${hook.fullPath} will NOT be executed: it defines the "${definition.name}" hook but is placed at the "${hookName}" hook point.`,
			);
			return;
		}

		const { context, middlewares } = createHookInvocation(hookArguments, {
			hookName,
			consumesMiddlewares,
		});

		try {
			const returnedValue = await runInInjectionContext(this.$injector, () =>
				definition.run(context),
			);

			if (typeof returnedValue === "function") {
				this.$logger.warn(
					`${hook.fullPath} returned a function. Returning a middleware is the legacy convention and is ignored for hook definitions — use ctx.wrap() instead.`,
				);
			}
		} catch (err) {
			if (
				err &&
				_.isBoolean(err.stopExecution) &&
				err.errorAsWarning === true
			) {
				this.$logger.warn(err.message || err);
			} else {
				// Print the actual error with its callstack, so it is easy to find out which hooks is causing troubles.
				this.$logger.error(err);
				throw err || new Error(`Failed to execute hook: ${hook.fullPath}.`);
			}
		}

		this.$logger.trace("Hook completed");

		return middlewares.length ? middlewares : undefined;
	}

	private async executeHooksInDirectory(
		directoryPath: string,
		hookName: string,
		hookArguments: IDictionary<any>,
		consumesMiddlewares: boolean,
		pluginHooks: PluginHookSelection,
	): Promise<any[]> {
		hookArguments = hookArguments || {};
		const results: any[] = [];
		const hooks = this.getFolderHooksToRun(
			directoryPath,
			hookName,
			pluginHooks,
		);

		for (let i = 0; i < hooks.length; ++i) {
			const hook = hooks[i];
			const result = await this.executeHook(
				directoryPath,
				hookName,
				hook,
				hookArguments,
				consumesMiddlewares,
			);

			if (result) {
				results.push(result);
			}
		}

		// executeHooks flattens the per-directory results exactly once, so a hook
		// returning several middlewares must contribute them individually or they
		// stay nested one level too deep for decorateMethod's function filter.
		return _.flatten(results);
	}

	private *getConfigHooksByName(
		hookName: string,
		configHooks: INsConfig["hooks"],
		pluginHooks: PluginHookSelection,
	): Generator<{ directory: string; hook: Hook }> {
		const projectDir = this.$projectHelper.projectDir;

		for (const [index, entry] of configHooks.entries()) {
			if (isPluginHooksEntry(entry)) {
				// Merged configs can share one entry object.
				if (configHooks.lastIndexOf(entry) !== index) {
					continue;
				}
				const { plugin, hooks = [] } = pluginHooks.get(entry) ?? {};
				for (const hook of hooks) {
					if (isSameHookType(hook.type, hookName)) {
						this.checkPluginHook(plugin.name, hook);
						yield {
							directory: plugin.directory,
							hook: new Hook(hookName, hook.fullPath, hook.inProcess),
						};
					}
				}
			} else if (entry.type === hookName) {
				const fullPath = path.join(projectDir, entry.script);
				if (this.$fs.getFsStats(fullPath).isFile()) {
					yield {
						directory: projectDir,
						hook: new Hook(
							this.getBaseFilename(path.basename(fullPath)),
							fullPath,
						),
					};
				}
			}
		}
	}

	private checkPluginHook(pluginName: string, hook: PluginHook): void {
		if (!hook.fullPath) {
			throw new Error(
				`The ${hook.type} hook of ${pluginName} has no script at ${hook.script}.`,
			);
		}

		const lock = readHooksLock(this.$fs, this.$projectHelper.projectDir);
		const state = lock && checkLockedHook(this.$fs, lock, pluginName, hook);
		const isLockedPlugin = lock?.some(({ name }) => name === pluginName);
		if (state === "changed" || (state === "unlisted" && isLockedPlugin)) {
			throw new Error(
				`The ${hook.type} hook of ${pluginName} is not the one in ${LOCK_FILE_NAME}. Review ${hook.fullPath}, then run \`ns hooks lock --no-hooks\` to accept it.`,
			);
		}
		if (state === "unlisted") {
			this.warnOnce(
				`The ${hook.type} hook of ${pluginName} is not in ${LOCK_FILE_NAME}. Run \`ns hooks lock\` to add it.`,
			);
		}
	}

	private warnOnce(message: string): void {
		if (!this.shownWarnings.has(message)) {
			this.shownWarnings.add(message);
			this.$logger.warn(message);
		}
	}

	private getFolderHooksToRun(
		directoryPath: string,
		hookName: string,
		pluginHooks: PluginHookSelection,
	): IHook[] {
		const hooks = this.getHooksByName(directoryPath, hookName);
		if (!hooks.length) {
			return hooks;
		}

		const usesFolder =
			this.$projectConfigService.getValue("cli.autoHooks", true) !== false;
		if (usesFolder && !pluginHooks.size) {
			return hooks;
		}

		return hooks.filter((hook) => {
			const generated = parseGeneratedHook(this.$fs.readText(hook.fullPath));
			if (!usesFolder && !generated) {
				this.warnOnce(
					`${hook.fullPath} will NOT be executed because cli.autoHooks is false in the ${CONFIG_FILE_NAME_DISPLAY}. To run it, move it out of the ${HOOKS_DIR_NAME} folder, which \`ns clean\` deletes, and add it to \`hooks\` in the config.`,
				);
			}
			return (
				usesFolder &&
				!(generated && hasEntryFor(pluginHooks, generated.packageName))
			);
		});
	}

	private getHooksByName(directoryPath: string, hookName: string): IHook[] {
		const allBaseHooks = this.getHooksInDirectory(directoryPath);
		const baseHooks = _.filter(
			allBaseHooks,
			(hook) => hook.name.toLowerCase() === hookName.toLowerCase(),
		);
		const moreHooks = this.getHooksInDirectory(
			path.join(directoryPath, hookName),
		);
		return baseHooks.concat(moreHooks);
	}

	private getHooksInDirectory(directoryPath: string): IHook[] {
		if (!this.cachedHooks[directoryPath]) {
			let hooks: IHook[] = [];
			if (
				directoryPath &&
				this.$fs.exists(directoryPath) &&
				this.$fs.getFsStats(directoryPath).isDirectory()
			) {
				const directoryContent = this.$fs.readDirectory(directoryPath);
				const files = _.filter(directoryContent, (entry: string) => {
					const fullPath = path.join(directoryPath, entry);
					const isFile = this.$fs.getFsStats(fullPath).isFile();
					return isFile;
				});

				hooks = _.map(files, (file) => {
					const fullPath = path.join(directoryPath, file);
					return new Hook(this.getBaseFilename(file), fullPath);
				});
			}

			this.cachedHooks[directoryPath] = hooks;
		}

		return this.cachedHooks[directoryPath];
	}

	private prepareEnvironment(hookFullPath: string): any {
		const clientName = this.$staticConfig.CLIENT_NAME.toUpperCase();

		const environment: IStringDictionary = {};
		environment[util.format("%s-COMMANDLINE", clientName)] =
			process.argv.join(" ");
		environment[util.format("%s-HOOK_FULL_PATH", clientName)] = hookFullPath;
		environment[util.format("%s-VERSION", clientName)] =
			this.$staticConfig.version;

		return {
			cwd: this.$projectHelper.projectDir,
			stdio: "inherit",
			env: _.extend({}, process.env, environment),
		};
	}

	private getSheBangInterpreter(hook: IHook): string {
		let interpreter: string = null;
		let shMatch: string[] = [];
		const fileContent = this.$fs.readText(hook.fullPath);
		if (fileContent) {
			const sheBangMatch = fileContent
				.split("\n")[0]
				.match(/^#!(?:\/usr\/bin\/env )?([^\r\n]+)/m);
			if (sheBangMatch) {
				interpreter = sheBangMatch[1];
			}
			if (interpreter) {
				// Likewise, make /usr/bin/bash work like "bash".
				shMatch = interpreter.match(/bin\/((?:ba)?sh)$/);
			}
			if (shMatch) {
				interpreter = shMatch[1];
			}
		}

		return interpreter;
	}

	private getBaseFilename(fileName: string): string {
		return fileName.substr(0, fileName.length - path.extname(fileName).length);
	}

	private shouldExecuteInProcess(scriptSource: string): boolean {
		try {
			// required lazily so that CLI startup does not pay the cost of loading
			// the TypeScript compiler, which is only needed when a hook runs.
			const ts = require("typescript");
			const sourceFile = ts.createSourceFile(
				"hook.js",
				scriptSource,
				ts.ScriptTarget.Latest,
				/* setParentNodes */ false,
				ts.ScriptKind.JS,
			);

			const isExportsTarget = (node: any): boolean => {
				if (!ts.isPropertyAccessExpression(node)) {
					return false;
				}

				if (!ts.isIdentifier(node.expression)) {
					return false;
				}

				const object = node.expression.text;
				const property = node.name.text;

				return (
					(object === "module" && property === "exports") ||
					(object === "exports" && property === "default")
				);
			};

			return sourceFile.statements.some((statement: any) => {
				return (
					ts.isExpressionStatement(statement) &&
					ts.isBinaryExpression(statement.expression) &&
					statement.expression.operatorToken.kind ===
						ts.SyntaxKind.EqualsToken &&
					isExportsTarget(statement.expression.left)
				);
			});
		} catch (err) {
			return false;
		}
	}

	private validateHookArguments(
		hookConstructor: any,
		hookFullPath: string,
	): string[] {
		const invalidArguments: string[] = [];

		// We need to annotate the hook in order to have the arguments of the constructor.
		annotate(hookConstructor);

		_.each(hookConstructor.$inject.args, (argument: string) => {
			try {
				if (argument !== this.hookArgsName) {
					this.$injector.resolve(argument);
				}
			} catch (err) {
				this.$logger.trace(
					`Cannot resolve ${argument} of hook ${hookFullPath}, reason: ${err}`,
				);
				invalidArguments.push(argument);
			}
		});

		return invalidArguments;
	}
}
injector.register("hooksService", HooksService);
