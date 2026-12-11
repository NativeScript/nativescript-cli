import { Errors } from "../lib/common/errors";
import { Yok } from "../lib/common/yok";
import { assert } from "chai";
import { Options } from "../lib/options";
import { IOptions } from "../lib/declarations";
import { IInjector } from "../lib/common/definitions/yok";
import {
	IConfigurationSettings,
	ISettingsService,
} from "../lib/common/declarations";
import { OptionType } from "../lib/common/enums";
import * as _ from "lodash";
import {
	booleanOption,
	defineOptions,
	stringOption,
} from "../lib/common/define-command";
import { CliOptions } from "../lib/common/contracts/cli-options";
import { COMMAND_LINE_EXPECTED } from "../lib/common/contracts/command-line-expected";

let isExecutionStopped = false;
let warnings: string[] = [];

function createTestInjector(): IInjector {
	const testInjector = new Yok();
	testInjector.register("staticConfig", {
		CLIENT_NAME: "",
	});
	testInjector.register("hostInfo", {});
	testInjector.register("settingsService", {
		setSettings: (settings: IConfigurationSettings): any => undefined,
		getProfileDir: () => "profileDir",
	});
	testInjector.register("logger", {
		warn: (message: string): void => {
			warnings.push(message);
		},
	});

	return testInjector;
}

function createOptions(testInjector: IInjector): IOptions {
	const options = testInjector.resolve(Options); // Validation is triggered in options's constructor
	return options;
}

describe("options", () => {
	let testInjector: IInjector;
	beforeEach(() => {
		testInjector = createTestInjector();

		const errors = new Errors(testInjector);
		errors.failWithHelp = <any>((message: string, ...args: any[]): void => {
			isExecutionStopped = true;
		});
		errors.fail = <any>((message: string, ...args: any[]): void => {
			isExecutionStopped = true;
		});

		testInjector.register("errors", errors);
		isExecutionStopped = false;
		warnings = [];
		// The assertions below describe the hard-fail behavior, which is opt-in
		// while validation is staged. The staging itself is covered separately.
		process.env.NS_STRICT_OPTIONS = "error";
	});

	afterEach(() => {
		delete process.env.NS_STRICT_OPTIONS;
	});

	describe("option groups", () => {
		const Group = defineOptions({
			release: booleanOption(),
			device: stringOption({ default: "any" }),
		});
		const argv = process.argv;
		afterEach(() => {
			process.argv = argv;
		});

		const setup = (args: string[], commandLine: boolean) => {
			process.argv = ["node", "ns", ...args];
			testInjector.register({
				provide: COMMAND_LINE_EXPECTED,
				useValue: commandLine,
			});
			const injected = testInjector.get(Group);
			const cli = testInjector.get(CliOptions);
			testInjector.register("options", Options);
			return { injected, cli, options: testInjector.resolve("options") };
		};

		it("can be injected, but not read, before the command line is parsed", () => {
			const { injected, options } = setup(["--release"], true);

			assert.throws(
				() => injected.release,
				/The option 'release' was read before the command line was parsed/,
			);
			options.validateOptions({ device: { type: OptionType.String } }, false, [
				Group,
			]);
			assert.isTrue(injected.release);
			assert.strictEqual(injected.device, "any");
		});

		it("keep the typed command's values when another command is validated", () => {
			const { injected, options } = setup([], true);
			options.validateOptions(
				{ device: { type: OptionType.String, default: "typed" } },
				false,
				[Group],
			);
			options.validateOptions({
				device: { type: OptionType.String, default: "nested" },
			});

			assert.strictEqual(options.device, "nested");
			assert.strictEqual(injected.device, "typed");
		});

		it("do not see later writes to the options service", () => {
			const { injected, options } = setup([], true);
			options.validateOptions({ device: { type: OptionType.String } }, false, [
				Group,
			]);
			options.device = "written";

			assert.strictEqual(injected.device, "any");
		});

		it("ignore a command validated before the typed one", () => {
			const { injected, options } = setup([], true);
			options.validateOptions({
				device: { type: OptionType.String, default: "probe" },
			});

			assert.throws(
				() => injected.device,
				/before the command line was parsed/,
			);
			options.validateOptions(
				{ device: { type: OptionType.String, default: "typed" } },
				false,
				[Group],
			);
			assert.strictEqual(injected.device, "typed");
		});

		it("read as defaults when the typed command does not list them", () => {
			const Other = defineOptions({
				device: stringOption({ default: "other" }),
			});
			const OtherType = defineOptions({
				release: stringOption({ default: "text" }),
			});
			const { injected, options } = setup(["--device", "a", "--release"], true);
			const sameSchema = testInjector.get(defineOptions(Group.schema));
			const other = testInjector.get(Other);
			const otherType = testInjector.get(OtherType);
			options.validateOptions({ device: { type: OptionType.String } }, false, [
				Group,
			]);

			assert.strictEqual(injected.device, "a");
			assert.strictEqual(other.device, "other");
			assert.strictEqual(sameSchema.device, "any");
			assert.strictEqual(otherType.release, "text");
		});

		it("read as defaults in a process without a command line", () => {
			const { injected, options } = setup(
				["--release", "--device", "a"],
				false,
			);
			options.validateOptions({ device: { type: OptionType.String } });

			assert.isUndefined(injected.release);
			assert.strictEqual(injected.device, "any");
		});

		it("make CliOptions readable from startup", () => {
			const { cli } = setup(["--path", "app", "--log", "trace"], true);

			assert.strictEqual(cli.path, "app");
			assert.strictEqual(cli.log, "trace");
		});
	});

	describe("validateOptions", () => {
		it("breaks execution when option is not valid", () => {
			process.argv.push("--pathr");
			process.argv.push("incorrect argument");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.isTrue(isExecutionStopped);
		});

		it("breaks execution when valid option does not have value", () => {
			process.argv.push("--path");
			// If you do not pass value to an option, it's automatically set as true.
			const options = createOptions(testInjector);
			process.argv.pop();
			options.validateOptions();
			assert.isTrue(isExecutionStopped);
		});

		it("breaks execution when valid dashed option passed without dashes does not have value", () => {
			process.argv.push("--keyStorePath");
			// If you do not pass value to a string option, it's automatically set to "".
			const options = createOptions(testInjector);
			process.argv.pop();
			options.validateOptions();
			assert.isTrue(isExecutionStopped);
		});

		it("breaks execution when valid dashed option does not have value", () => {
			process.argv.push("--key-store-path");
			// If you do not pass value to an option, it's automatically set as true.
			const options = createOptions(testInjector);
			process.argv.pop();
			options.validateOptions();
			assert.isTrue(isExecutionStopped);
		});

		it("maps --no-auto-guid to autoGuid: false", () => {
			process.argv.push("--no-auto-guid");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			assert.isFalse(isExecutionStopped);
			assert.isFalse((<any>options).autoGuid);
		});

		it("does not break execution when valid option has correct value", () => {
			process.argv.push("--path");
			process.argv.push("SomeDir");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.isFalse(isExecutionStopped);
		});

		it("breaks execution when valid option has empty string value", () => {
			process.argv.push("--path");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			assert.isTrue(isExecutionStopped);
		});

		it("does not break execution when valid option has correct value", () => {
			process.argv.push("--config");
			process.argv.push("SomeFilename");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.isFalse(isExecutionStopped);
		});

		it("breaks execution when valid option has empty string value", () => {
			process.argv.push("--config");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			assert.isTrue(isExecutionStopped);
		});

		it("breaks execution when the timeout option has no value", () => {
			process.argv.push("--timeout");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			assert.isTrue(isExecutionStopped);
		});

		it("does not break execution when the timeout option has a value", () => {
			process.argv.push("--timeout");
			process.argv.push("500");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.isFalse(isExecutionStopped);
		});

		it("breaks execution when valid option has value with spaces only", () => {
			process.argv.push("--path");
			process.argv.push("  ");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.isTrue(isExecutionStopped);
		});

		it("breaks execution when shorthand option is not valid", () => {
			process.argv.push("-j");
			process.argv.push("incorrect shorthand");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.isTrue(isExecutionStopped);
		});

		it("does not break execution when valid shorthand option has correct value", () => {
			process.argv.push("-v");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			assert.isFalse(isExecutionStopped);
			assert.isTrue(options.version);
		});

		// all numbers are changed to strings before calling validateOptions
		it("does not break execution when valid option has number value", () => {
			process.argv.push("--path");
			process.argv.push("1");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.isFalse(isExecutionStopped);
		});

		it("throws error when valid option has array value", () => {
			process.argv.push("--path");
			process.argv.push("value 1");
			process.argv.push("--path");
			process.argv.push("value 2");
			const options = createOptions(testInjector);
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			process.argv.pop();
			process.argv.pop();
			assert.isTrue(isExecutionStopped);
		});

		it("converts string value to array when option type is array", () => {
			const options: any = createOptions(testInjector);
			process.argv.push("--test1");
			process.argv.push("value");
			options.validateOptions({ test1: { type: OptionType.Array } });
			process.argv.pop();
			process.argv.pop();
			assert.isFalse(isExecutionStopped);
			assert.deepStrictEqual(["value"], <any>options.argv.test1);
		});

		it("does not break execution when valid commandSpecificOptions are passed", () => {
			process.argv.push("--test1");
			process.argv.push("value");
			const options = createOptions(testInjector);
			options.validateOptions({
				test1: { type: OptionType.String, hasSensitiveValue: false },
			});
			process.argv.pop();
			process.argv.pop();
			assert.isFalse(isExecutionStopped);
		});

		it("does not break execution when valid commandSpecificOptions are passed and user specifies globally valid option", () => {
			const options = createOptions(testInjector);
			process.argv.push("--version");
			options.validateOptions({
				test1: { type: OptionType.String, hasSensitiveValue: false },
			});
			process.argv.pop();
			assert.isFalse(isExecutionStopped);
		});

		it("breaks execution when valid array option has value with length 0", () => {
			process.argv.push("--test1");
			const options = createOptions(testInjector);
			options.validateOptions({
				test1: { type: OptionType.Array, hasSensitiveValue: false },
			});
			process.argv.pop();
			assert.isTrue(isExecutionStopped);
		});

		describe("when commandSpecificOptions are passed", () => {
			it("breaks execution when commandSpecificOptions are passed and user tries to use invalid option", () => {
				process.argv.push("--invalidOption");
				const options = testInjector.resolve(Options);
				options.validateOptions({ test1: { type: OptionType.String } });
				process.argv.pop();
				assert.isTrue(isExecutionStopped);
			});

			it("does not break execution when commandSpecificOptions are passed and user tries to use option valid for CLI, but not for this command", () => {
				process.argv.push("--watch");
				const options = testInjector.resolve(Options);
				options.validateOptions({ test1: { type: OptionType.String } });
				process.argv.pop();
				assert.isFalse(isExecutionStopped);
			});

			it("uses profile-dir from yargs when it exists and commandSpecificOptions are passed", () => {
				const expectedProfileDir = "TestDir";
				process.argv.push("--profile-dir");
				process.argv.push(expectedProfileDir);
				const settingsService =
					testInjector.resolve<ISettingsService>("settingsService");
				let valuePassedToSetSettings: string;
				settingsService.setSettings = (
					settings: IConfigurationSettings,
				): any => {
					valuePassedToSetSettings = settings.profileDir;
				};

				settingsService.getProfileDir = () => valuePassedToSetSettings;
				const options = testInjector.resolve(Options);
				options.validateOptions({ test1: { type: OptionType.String } });
				assert.equal(options.profileDir, expectedProfileDir);
				process.argv.pop();
				process.argv.pop();
				assert.isFalse(isExecutionStopped);
			});
		});

		// when you pass --option with dash, yargs adds it to yargs.argv in two ways:
		// for ex. '$ appbuilder login --profile-dir "some dir"' will add profile dir to yargs.argv as: profileDir and profile-dir
		describe("validates dashed options correctly", () => {
			it("does not break execution when dashed option with single dash is passed", () => {
				process.argv.push("profile-dir");
				process.argv.push("some dir");
				const options = createOptions(testInjector);
				options.validateOptions();
				process.argv.pop();
				process.argv.pop();
				assert.isFalse(
					isExecutionStopped,
					"Dashed options should be validated in specific way. Make sure validation allows yargs specific behavior:" +
						"Dashed options (profile-dir) are added to yargs.argv in two ways: profile-dir and profileDir",
				);
			});

			it("does not break execution when dashed option with two dashes is passed", () => {
				process.argv.push("key-store-path");
				process.argv.push("some dir");
				const options = createOptions(testInjector);
				options.validateOptions();
				process.argv.pop();
				process.argv.pop();
				assert.isFalse(
					isExecutionStopped,
					"Dashed options should be validated in specific way. Make sure validation allows yargs specific behavior:" +
						"Dashed options (some-dashed-value) are added to yargs.argv in two ways: some-dashed-value and someDashedValue",
				);
			});

			it("does not break execution when dashed option with two dashes is passed", () => {
				process.argv.push("--special-dashed-v");
				const options = createOptions(testInjector);
				options.validateOptions({
					specialDashedV: {
						type: OptionType.Boolean,
						hasSensitiveValue: false,
					},
				});
				process.argv.pop();
				assert.isFalse(
					isExecutionStopped,
					"Dashed options should be validated in specific way. Make sure validation allows yargs specific behavior:" +
						"Dashed options (special-dashed-v) are added to yargs.argv in two ways: special-dashed-v and specialDashedV",
				);
			});

			// vision-ng and friends are declared with a literal dashed key, so the
			// camelCase spelling yargs derives has no declaration of its own.
			_.each(["--vision-ng", "--visionNg"], (arg) => {
				it(`does not break execution when ${arg} is passed`, () => {
					process.argv.push(arg);
					const options = createOptions(testInjector);
					options.validateOptions();
					process.argv.pop();
					assert.isFalse(isExecutionStopped);
					assert.isEmpty(warnings);
				});
			});
		});

		describe("does not report valid options", () => {
			it("accepts a negated declared boolean", () => {
				process.argv.push("--no-hmr");
				const options = createOptions(testInjector);
				options.validateOptions();
				process.argv.pop();
				assert.isFalse(isExecutionStopped);
				assert.isEmpty(warnings);
				assert.isFalse(<boolean>options.argv.hmr);
			});

			it("accepts dot-notation values of an object option", () => {
				process.argv.push("--env.production");
				process.argv.push("--env.sourceMap");
				const options = createOptions(testInjector);
				options.validateOptions();
				process.argv.pop();
				process.argv.pop();
				assert.isFalse(isExecutionStopped);
				assert.isEmpty(warnings);
				assert.deepStrictEqual(options.argv.env, {
					production: true,
					sourceMap: true,
				});
			});
		});

		describe("staged reporting", () => {
			it("warns instead of failing when an option is not supported", () => {
				delete process.env.NS_STRICT_OPTIONS;
				process.argv.push("--unknownOption");
				const options = createOptions(testInjector);
				options.validateOptions();
				process.argv.pop();
				assert.isFalse(isExecutionStopped);
				assert.lengthOf(warnings, 1);
				assert.include(warnings[0], "'unknownOption' is not supported");
				assert.include(warnings[0], "NS_STRICT_OPTIONS=error");
			});

			it("fails when an option is not supported and NS_STRICT_OPTIONS=error", () => {
				process.env.NS_STRICT_OPTIONS = "error";
				process.argv.push("--unknownOption");
				const options = createOptions(testInjector);
				options.validateOptions();
				process.argv.pop();
				assert.isTrue(isExecutionStopped);
				assert.isEmpty(warnings);
			});

			it("warns instead of failing when a string option has no value", () => {
				delete process.env.NS_STRICT_OPTIONS;
				process.argv.push("--path");
				const options = createOptions(testInjector);
				options.validateOptions();
				process.argv.pop();
				assert.isFalse(isExecutionStopped);
				assert.lengthOf(warnings, 1);
				assert.include(warnings[0], "'path' requires non-empty value");
			});

			it("reports an undeclared negated flag under the spelling that was used", () => {
				delete process.env.NS_STRICT_OPTIONS;
				process.argv.push("--no-something");
				const options = createOptions(testInjector);
				options.validateOptions();
				process.argv.pop();
				assert.lengthOf(warnings, 1);
				assert.include(warnings[0], "'no-something' is not supported");
			});
		});
	});

	describe("setupOptions", () => {
		const testCasesExpectingToThrow = [
			{
				name: "--release --hmr",
				args: ["--release", "--hmr"],
				expectedError:
					"The options --release and --hmr cannot be used simultaneously.",
			},
		];

		_.each(testCasesExpectingToThrow, (testCase) => {
			it(`should fail when ${testCase.name}`, () => {
				let actualError = null;
				const errors = testInjector.resolve("errors");
				errors.fail = (error: string) => (actualError = error);
				errors.failWithHelp = (error: string) => (actualError = error);
				(testCase.args || []).forEach((arg) => process.argv.push(arg));

				const options: any = createOptions(testInjector);
				options.setupOptions(null);

				(testCase.args || []).forEach((arg) => process.argv.pop());

				assert.deepStrictEqual(actualError, testCase.expectedError);
			});
		});

		describe("hmr option", () => {
			const testCases = [
				{
					name: "should set hmr to true by default",
					expectedHmrValue: true,
				},
				{
					name: "should set hmr to false when --no-hmr is provided",
					args: ["--no-hmr"],
					expectedHmrValue: false,
				},
				{
					name: "should set hmr to false when provided through dashed options from command",
					commandSpecificDashedOptions: {
						hmr: {
							type: OptionType.Boolean,
							default: false,
							hasSensitiveValue: false,
						},
					},
					expectedHmrValue: false,
				},
				{
					name: "should set hmr to false by default when --release option is provided",
					args: ["--release"],
					expectedHmrValue: false,
				},
				{
					name: "should set hmr to false by default when --debug-brk option is provided",
					args: ["--debugBrk"],
					expectedHmrValue: false,
				},
			];

			_.each(testCases, (testCase) => {
				it(testCase.name, () => {
					(testCase.args || []).forEach((arg) => process.argv.push(arg));

					const options: any = createOptions(testInjector);
					options.setupOptions(testCase.commandSpecificDashedOptions);

					assert.equal(testCase.expectedHmrValue, options.argv.hmr);
					assert.isFalse(isExecutionStopped);

					(testCase.args || []).forEach((arg) => process.argv.pop());
				});
			});
		});
	});
});

function createOptionsWithProfileDir(defaultProfileDir?: string): IOptions {
	const testInjector = new Yok();
	testInjector.register("errors", {});
	testInjector.register("staticConfig", {});
	testInjector.register("logger", { warn: (): void => undefined });
	let valuePassedToSetSettings: string;
	testInjector.register("settingsService", {
		setSettings: (settings: IConfigurationSettings): any => {
			valuePassedToSetSettings = settings.profileDir;
		},
		getProfileDir: () => valuePassedToSetSettings || defaultProfileDir,
	});

	const options = testInjector.resolve(Options);
	return options;
}

describe("common options profile-dir tests", () => {
	describe("setProfileDir", () => {
		it("uses profile-dir from yargs when it exists", () => {
			const expectedProfileDir = "TestDir";
			process.argv.push("--profile-dir");
			process.argv.push(expectedProfileDir);
			const options = createOptionsWithProfileDir();
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.equal(options.profileDir, expectedProfileDir);
		});

		it("sets default profile-dir when it is not passed on command line", () => {
			const profileDir = "TestDir";
			const options = createOptionsWithProfileDir(profileDir);
			options.validateOptions();
			assert.equal(options.profileDir, profileDir);
		});

		it("uses profile-dir from yargs when it exists even if default one has non-empty value", () => {
			const expectedProfileDir = "TestDir";
			process.argv.push("--profile-dir");
			process.argv.push(expectedProfileDir);
			const options = createOptionsWithProfileDir();
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.equal(options.profileDir, expectedProfileDir);
		});

		it("uses profileDir from yargs when it exists", () => {
			const expectedProfileDir = "TestDir";
			process.argv.push("--profileDir");
			process.argv.push(expectedProfileDir);
			const options = createOptionsWithProfileDir();
			options.validateOptions();
			process.argv.pop();
			process.argv.pop();
			assert.equal(options.profileDir, expectedProfileDir);
		});
	});
});
