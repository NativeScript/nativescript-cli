import { IDictionary, IDashedOption, ICommandOptions } from "../declarations";

interface ICommand extends ICommandOptions {
	execute(args: string[]): Promise<void>;
	allowedParameters: ICommandParameter[];

	/** @deprecated Read by the command dispatcher, set by nothing. */
	isDisabled?: boolean;

	// Implement this method in cases when you want to have your own logic for validation. In case you do not implement it,
	// the command will be evaluated from CommandsService's canExecuteCommand method.
	// One possible case where you can use this method is when you have two commandParameters, neither of them is mandatory,
	// but at least one of them is required. Used in prop|add, prop|set, etc. commands as their logic is complicated and
	// default validation in CommandsService is not applicable.
	canExecute?(args: string[]): Promise<boolean>;
	/** @deprecated Declared here, referenced nowhere. */
	completionData?: string[];
	dashedOptions?: IDictionary<IDashedOption>;
	/** The schemas of the option groups the command lists. */
	optionGroupSchemas?: readonly object[];
	isHierarchicalCommand?: boolean;

	/**
	 * Set on commands that forward their options to another CLI: the options
	 * they accept are not knowable from this CLI's option dictionary, so
	 * rejecting them here would reject the other CLI's flags. The command's
	 * own declared options are still merged and checked.
	 */
	allowUnknownOptions?: boolean;
	/** @deprecated Use allowUnknownOptions. */
	skipOptionsValidation?: boolean;

	/**
	 * Describes the action that will be executed after the command succeeds.
	 * @param {string[]} args Arguments passed to the command.
	 * @returns {Promise<void>}
	 */
	postCommandAction?(args: string[]): Promise<void>;
}

interface ICanExecuteCommandOptions {
	validateOptions?: boolean;
	notConfiguredEnvOptions?: INotConfiguredEnvOptions;
}

interface INotConfiguredEnvOptions {
	hideCloudBuildOption?: boolean;
}

interface ISimilarCommand {
	name: string;
	rating: number;
}

interface ICommandArgument {}

interface ICommandParameter {
	mandatory: boolean;
	errorMessage?: string;
	validate(value: string, errorMessage?: string): Promise<boolean>;
}

interface IStringParameterBuilder {
	createMandatoryParameter(errorMsg: string): ICommandParameter;
}
