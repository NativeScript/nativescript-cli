import { glob } from "node:fs/promises";
import { homedir, tmpdir } from "os";
import * as path from "path";
import { PromptObject } from "prompts";
import { color } from "../color";
import { IChildProcess, IFileSystem } from "../common/declarations";
import {
	arrayOption,
	Command,
	CommandOptionsSchema,
	stringOption,
} from "../common/define-command";
import { inject } from "../common/di";
import { IStaticConfig } from "../declarations";
import { ProjectData } from "../contracts/project-data";
import { provideProject } from "./command-base";

const typingsCommandOptions = {
	aar: arrayOption({ hasSensitiveValue: true }),
	copyTo: stringOption(),
	filter: stringOption({ hasSensitiveValue: true }),
	format: stringOption(),
	jar: arrayOption({ hasSensitiveValue: true }),
} satisfies CommandOptionsSchema;

const TYPINGS_FORMATS = ["modules", "global", "moduleGlobalCompat"] as const;
/**
 * modules: ns:native modules only. global: the global declarations only.
 * moduleGlobalCompat: the modules, plus their global aliases and the global form's file
 * names referencing those, so existing references keep working.
 */
type TypingsFormat = (typeof TYPINGS_FORMATS)[number];

export class TypingsCommand extends Command({
	name: "typings",
	description: "Generates typings for the native platform APIs.",
	options: typingsCommandOptions,
	params: [
		{
			name: "platform",
			required: true,
			errorMessage: "Specify the platform to generate typings for.",
			validate(value, context) {
				const mobileHelper =
					context.injector.get<Mobile.IMobileHelper>("mobileHelper");
				return (
					mobileHelper.isAndroidPlatform(value) ||
					mobileHelper.isiOSPlatform(value) ||
					`Typings can be generated for android and ios, not '${value}'.`
				);
			},
		},
		{
			name: "targets",
			variadic: true,
			description:
				"Gradle dependencies (group:artifact) to pick jars and aars from in the Gradle cache. Android only.",
		},
	],
	providers: [provideProject()],
}) {
	private $childProcess = inject<IChildProcess>("childProcess");
	private $fs = inject<IFileSystem>("fs");
	private $logger = inject<ILogger>("logger");
	private $mobileHelper = inject<Mobile.IMobileHelper>("mobileHelper");
	private $projectData = inject(ProjectData);
	private $prompter = inject<IPrompter>("prompter");
	private $staticConfig = inject<IStaticConfig>("staticConfig");

	public async run(): Promise<void> {
		const platform = this.context.params.platform;
		const targets = this.context.params.targets;
		if (targets.length && !this.$mobileHelper.isAndroidPlatform(platform)) {
			this.context.fail(
				"Gradle dependencies can only be given when generating Android typings.",
			);
		}

		const requested =
			this.options.format ??
			process.env.NS_TYPESCRIPT_DECLARATIONS_FORMAT ??
			process.env.TNS_TYPESCRIPT_DECLARATIONS_FORMAT ??
			"modules";
		const format = TYPINGS_FORMATS.find(
			(name) => name.toLowerCase() === requested.toLowerCase(),
		);
		if (!format) {
			this.context.fail(
				`--format takes ${TYPINGS_FORMATS.join(", ")}, not '${requested}'.`,
			);
		}

		const result = this.$mobileHelper.isAndroidPlatform(platform)
			? await this.handleAndroidTypings(targets, format)
			: await this.handleiOSTypings(format);

		let typingsFolder = "./typings";
		if (this.options.copyTo) {
			this.$fs.copyFile(
				path.resolve(this.$projectData.projectDir, "typings"),
				this.options.copyTo,
			);
			typingsFolder = this.options.copyTo;
		}

		if (result !== false) {
			this.$logger.info(
				"Typings have been generated in the following directory:",
				typingsFolder,
			);
		}
	}

	private async resolveGradleDependencies(target: string) {
		const gradleHome = path.resolve(
			process.env.GRADLE_USER_HOME ?? path.join(homedir(), `/.gradle`),
		);
		const gradleFiles = path.resolve(gradleHome, "caches/modules-2/files-2.1/");

		if (!this.$fs.exists(gradleFiles)) {
			this.$logger.warn("No gradle files found");
			return [];
		}

		const pattern = `${target.replaceAll(":", "/")}/**/*.{jar,aar}`;

		const items = [];
		for await (const item of glob(pattern, {
			cwd: gradleFiles,
		})) {
			const [group, artifact, version, sha1, file] = item.split(path.sep);
			items.push({
				id: sha1 + version,
				group,
				artifact,
				version,
				sha1,
				file,
				path: path.resolve(gradleFiles, item),
			});
		}

		if (items.length === 0) {
			this.$logger.warn("No files found");
			return [];
		}

		this.$logger.clearScreen();

		const choices = await this.$prompter.promptForChoice(
			`Select dependencies to generate typings for (${color.greenBright(
				target,
			)})`,
			items
				.sort((a, b) => {
					if (a.artifact < b.artifact) return -1;
					if (a.artifact > b.artifact) return 1;

					return a.version.localeCompare(b.version, undefined, {
						numeric: true,
						sensitivity: "base",
					});
				})
				.map((item) => {
					return {
						title: `${color.white(item.group)}:${color.greenBright(
							item.artifact,
						)}:${color.yellow(item.version)} - ${color.styleText(
							["cyanBright", "bold"],
							item.file,
						)}`,
						value: item.id,
					};
				}),
			true,
			{
				optionsPerPage: process.stdout.rows - 6, // 6 lines are taken up by the instructions
			} as Partial<PromptObject>,
		);

		this.$logger.clearScreen();

		return items
			.filter((item) => choices.includes(item.id))
			.map((item) => item.path);
	}

	private async handleAndroidTypings(targets: string[], format: TypingsFormat) {
		const outputDir = path.resolve(
			this.$projectData.projectDir,
			"typings",
			"android",
		);
		for (const [name, values] of [
			["--jar", this.options.jar],
			["--aar", this.options.aar],
		] as const) {
			if (values && !values.length) {
				this.context.fail(`${name} needs the path of at least one file.`);
			}
		}
		const files = [...(this.options.jar ?? []), ...(this.options.aar ?? [])];

		if (!targets.length && !files.length) {
			await this.buildWithTypings("android", outputDir, format);
			const perLibrary = this.$fs
				.readDirectory(outputDir)
				.some((name) => /^(ns|android)!/.test(name));
			if (!perLibrary) {
				this.$logger.warn(
					"This Android runtime writes the platform's typings only, in the global form (android.d.ts). @nativescript/android 9.2 and later write them for every native dependency, in the form --format picks.",
				);
			}
			return;
		}

		for (const file of files) {
			if (!this.$fs.exists(file)) {
				this.context.fail(
					`'${file}' was given to --jar or --aar but is not a file. Those options take every value after them, so put the platform and Gradle dependencies before them.`,
				);
			}
		}

		for (const target of targets) {
			try {
				files.push(...(await this.resolveGradleDependencies(target)));
			} catch (err) {
				this.$logger.trace(
					`Failed to resolve gradle dependencies for target "${target}"`,
					err,
				);
			}
		}

		if (!files.length) {
			this.$logger.warn(
				"None of the given Gradle dependencies resolved to a .jar or .aar file.",
			);
			return false;
		}

		this.$fs.ensureDirectoryExists(outputDir);

		const dtsGeneratorPath = path.resolve(
			this.$projectData.platformsDir,
			"android",
			"build-tools",
			"dts-generator.jar",
		);
		if (!this.$fs.exists(dtsGeneratorPath)) {
			this.$logger.warn("No platforms folder found, preparing project now...");
			await this.$childProcess.spawnFromEvent(
				"node",
				[this.$staticConfig.cliBinPath, "prepare", "android"],
				"exit",
				{ cwd: this.$projectData.projectDir, stdio: "inherit" },
			);
		}

		const perLibrary =
			await this.generatorWritesNativeModules(dtsGeneratorPath);
		if (!perLibrary && format !== "global") {
			this.$logger.warn(
				"This dts-generator writes the global form only (android.d.ts). @nativescript/android 9.2 and later ship one that writes ns:native modules.",
			);
		}
		await this.$childProcess.spawnFromEvent(
			"java",
			perLibrary
				? [
						"-jar",
						dtsGeneratorPath,
						"--input",
						...files,
						"--output",
						outputDir,
						...(format === "global" ? [] : ["--ns-native-modules"]),
						"--per-library",
					]
				: ["-jar", dtsGeneratorPath, "-input", ...files, "-output", outputDir],
			"exit",
			{ stdio: "inherit" },
		);

		if (perLibrary) {
			this.writeAndroidEntries(outputDir, format);
		}
	}

	/**
	 * Leaves the files the runtime's build writes for each format. android.d.ts,
	 * the one file older generators wrote, references every library's global
	 * file (global) or the module form's globals.d.ts (moduleGlobalCompat), and
	 * in moduleGlobalCompat each
	 * android!<library>.d.ts references its global!<library>.d.ts. modules has
	 * no globals: the generator writes the aliases regardless, and any other
	 * android.d.ts is a previous run's, which would declare every class a second
	 * time, as would android!<library>.d.ts files from another form. global
	 * likewise drops moduleGlobalCompat's global!<library>.d.ts and globals.d.ts,
	 * which name the same classes as its android!<library>.d.ts files.
	 */
	private writeAndroidEntries(outputDir: string, format: TypingsFormat): void {
		const names = this.$fs.readDirectory(outputDir).sort();
		const references = (files: string[]) =>
			files.map((file) => `/// <reference path="./${file}" />\n`).join("");
		const entry = path.join(outputDir, "android.d.ts");
		if (format === "modules") {
			const globals = names.filter(
				(name) =>
					name === "android.d.ts" ||
					name === "globals.d.ts" ||
					/^(global|android)!.*\.d\.ts$/.test(name),
			);
			for (const name of globals) {
				this.$fs.deleteFile(path.join(outputDir, name));
			}
			return;
		}
		if (format === "global") {
			const aliases = names.filter(
				(name) => name === "globals.d.ts" || /^global!.*\.d\.ts$/.test(name),
			);
			for (const name of aliases) {
				this.$fs.deleteFile(path.join(outputDir, name));
			}
			this.$fs.writeFile(
				entry,
				references(names.filter((name) => /^android!.*\.d\.ts$/.test(name))),
			);
			return;
		}
		this.$fs.writeFile(entry, references(["globals.d.ts"]));
		for (const name of names.filter((n) => /^global!.*\.d\.ts$/.test(n))) {
			this.$fs.writeFile(
				path.join(outputDir, `android!${name.slice("global!".length)}`),
				references([name]),
			);
		}
	}

	/**
	 * Whether the project's dts-generator.jar writes ns:native modules (one
	 * ns!<library>.d.ts per input, with the same globals over them). Runtimes
	 * before 9.2 ship a generator without these options.
	 */
	private async generatorWritesNativeModules(jar: string): Promise<boolean> {
		// An old generator may treat --help as a run and write its default
		// output folder, so it runs where that does no harm.
		const result = await this.$childProcess.trySpawnFromCloseEvent(
			"java",
			["-jar", jar, "--help"],
			{ cwd: tmpdir() },
		);
		return `${result.stdout ?? ""}${result.stderr ?? ""}`.includes(
			"--ns-native-modules",
		);
	}

	private async handleiOSTypings(format: TypingsFormat) {
		if (this.options.filter !== undefined) {
			this.$logger.warn("--filter flag is not supported yet.");
		}

		const outputDir = path.resolve(
			this.$projectData.projectDir,
			"typings",
			"ios",
		);
		await this.buildWithTypings("ios", outputDir, format);
		// The build writes a folder per architecture.
		const modules = this.$fs
			.readDirectory(outputDir)
			.some((arch) =>
				this.$fs.exists(path.join(outputDir, arch, "index.d.ts")),
			);
		if (format !== "global" && !modules) {
			this.$logger.warn(
				"This iOS runtime writes the global form only (objc!<Module>.d.ts). @nativescript/ios 9.2 and later write ns:native modules, in the form --format picks.",
			);
		}
	}

	/**
	 * Builds the project with the runtime told to write the typings of
	 * everything the app compiles against (the platform SDK and every native
	 * dependency) into outputDir, in the given format. Runtimes before 9.2
	 * ignore the format.
	 */
	private async buildWithTypings(
		platform: string,
		outputDir: string,
		format: TypingsFormat,
	): Promise<void> {
		this.$fs.ensureDirectoryExists(outputDir);

		await this.$childProcess.spawnFromEvent(
			"node",
			[this.$staticConfig.cliBinPath, "build", platform],
			"exit",
			{
				// The child resolves the project from its working directory, which
				// is not the project when --path selected it.
				cwd: this.$projectData.projectDir,
				env: {
					...process.env,
					TNS_TYPESCRIPT_DECLARATIONS_PATH: outputDir,
					NS_TYPESCRIPT_DECLARATIONS_FORMAT: format,
				},
				stdio: "inherit",
			},
		);
	}
}
