import {
	BooleanLiteral,
	CallExpression,
	ExportAssignment,
	Identifier,
	Node,
	NumericLiteral,
	ObjectLiteralElementLike,
	ObjectLiteralExpression,
	Project,
	PropertyAssignment,
	ScriptKind,
	ShorthandPropertyAssignment,
	SourceFile,
	StringLiteral,
	SyntaxKind,
} from "ts-morph";

export type SupportedConfigValues =
	string | number | boolean | { [key: string]: SupportedConfigValues } | any[];

export interface IConfigTransformer {
	/**
	 * Sets or updates the value at `path` and returns the updated content
	 * @param {string} path path to the property, supports dot notation.
	 * @param {SupportedConfigValues} value the value to set at `path`.
	 * @returns {string} the updated content
	 */
	setValue(path: string, value: SupportedConfigValues): string;

	/**
	 * Adds `values` to the end of the array at `path`, creating it if needed.
	 * @returns {string} the updated content
	 * @throws UneditableConfigError when the array isn't written out in the config.
	 */
	addToArray(path: string, values: SupportedConfigValues[]): string;
}

/**
 * Thrown when the config is valid but cannot be edited by a tool, such as one
 * exporting a callback.
 */
export class UneditableConfigError extends Error {}

export class ConfigTransformer implements IConfigTransformer {
	private project: Project;
	private config: SourceFile;
	private readonly scriptKind: ScriptKind;

	constructor(content: string) {
		this.project = new Project({
			compilerOptions: {
				allowJs: true,
			},
		});
		this.scriptKind = content.includes("module.exports")
			? ScriptKind.JS
			: ScriptKind.TS;
		this.config = this.project.createSourceFile(
			"virtual_nativescript.config.ts",
			content,
			{
				scriptKind: this.scriptKind,
			},
		);
	}

	/**
	 * The expression the config exports: the right side of `module.exports =`
	 * in JS, the `export default` expression in TS.
	 */
	private getDefaultExportExpression(): Node | undefined {
		if (this.scriptKind !== ScriptKind.JS) {
			const exports = this.config
				.getDefaultExportSymbolOrThrow()
				.getDeclarations()[0] as ExportAssignment;
			return exports.getExpression();
		}

		for (const statement of this.config.getStatements()) {
			const expression = Node.isExpressionStatement(statement)
				? statement.getExpressionIfKind(SyntaxKind.BinaryExpression)
				: undefined;
			if (
				expression &&
				expression.getLeft().getFullText().trim() === "module.exports"
			) {
				return expression.getRight();
			}
		}

		return undefined;
	}

	private getDefaultExportValue(): ObjectLiteralExpression {
		const exportValue = this.unwrapObjectLiteral(
			this.getDefaultExportExpression(),
		);

		if (!exportValue) {
			throw new Error("default export must be an object!");
		}

		return exportValue;
	}

	private isDefineConfigCall(node: Node): node is CallExpression {
		if (!Node.isCallExpression(node)) {
			return false;
		}
		const callee = node.getExpression();
		const name = Node.isPropertyAccessExpression(callee)
			? callee.getName()
			: callee.getText();
		return name === "defineConfig";
	}

	/**
	 * Rewrites a config exporting a plain object to export
	 * `defineConfig({...})` instead, importing it from the CLI.
	 * @returns the new content, or undefined when the config already uses
	 * `defineConfig` or does not export an object literal.
	 */
	public wrapInDefineConfig(): string | undefined {
		const expression = this.getDefaultExportExpression();
		if (!expression || this.containsDefineConfigCall(expression)) {
			return undefined;
		}

		const object = this.unwrapObjectLiteral(expression);
		if (!object) {
			return undefined;
		}

		expression.replaceWithText(`defineConfig(${object.getText()})`);

		if (this.scriptKind === ScriptKind.JS) {
			this.config.insertStatements(
				0,
				`const { defineConfig } = require("nativescript");`,
			);
		} else {
			this.removeUnusedNativeScriptConfigImport();
			this.config.insertImportDeclaration(0, {
				moduleSpecifier: "nativescript",
				namedImports: ["defineConfig"],
			});
		}

		return this.config.getFullText();
	}

	private containsDefineConfigCall(node: Node): boolean {
		return (
			this.isDefineConfigCall(node) ||
			node
				.getDescendantsOfKind(SyntaxKind.CallExpression)
				.some((call) => this.isDefineConfigCall(call))
		);
	}

	/**
	 * `{...} as NativeScriptConfig` was the way to type a config; with the
	 * assertion gone the core import is usually left unused.
	 */
	private removeUnusedNativeScriptConfigImport(): void {
		for (const declaration of this.config.getImportDeclarations()) {
			if (declaration.getModuleSpecifierValue() !== "@nativescript/core") {
				continue;
			}

			for (const specifier of declaration.getNamedImports()) {
				const localName = (
					specifier.getAliasNode() ?? specifier.getNameNode()
				).getText();
				const stillUsed = this.config
					.getDescendantsOfKind(SyntaxKind.Identifier)
					.some(
						(identifier) =>
							identifier.getText() === localName &&
							!identifier.getFirstAncestorByKind(SyntaxKind.ImportDeclaration),
					);
				if (!stillUsed) {
					specifier.remove();
				}
			}

			if (
				!declaration.getNamedImports().length &&
				!declaration.getDefaultImport() &&
				!declaration.getNamespaceImport()
			) {
				declaration.remove();
			}
		}
	}

	/**
	 * Strips the type assertions and parentheses a config may wrap its object in
	 * - `{...} as NativeScriptConfig`, `satisfies`, `<any>{...}`, `({...})`,
	 * `defineConfig({...})` and any nesting of those - none of which change the
	 * exported object.
	 * @returns the object literal, or undefined if the export is not one.
	 * @throws UneditableConfigError when the export is a defineConfig callback.
	 */
	private unwrapObjectLiteral(node: Node | undefined): ObjectLiteralExpression {
		if (!node) {
			return undefined;
		}

		if (Node.isObjectLiteralExpression(node)) {
			return node;
		}

		if (this.isDefineConfigCall(node)) {
			const [config] = node.getArguments();
			if (
				config &&
				(Node.isArrowFunction(config) || Node.isFunctionExpression(config))
			) {
				throw new UneditableConfigError(
					"The config exports a defineConfig callback, which can only be edited by hand.",
				);
			}
			return config ? this.unwrapObjectLiteral(config) : undefined;
		}

		if (
			Node.isParenthesizedExpression(node) ||
			Node.isAsExpression(node) ||
			Node.isSatisfiesExpression(node) ||
			Node.isTypeAssertion(node)
		) {
			return this.unwrapObjectLiteral(node.getExpression());
		}

		return undefined;
	}

	private getProperty(
		key: string,
		parent: ObjectLiteralExpression = null,
	): ObjectLiteralElementLike {
		if (key.includes(".")) {
			const parts = key.split(".");
			const name = parts.shift();
			const property = this.getProperty(name, parent);

			// no android key, add it to parent to root
			if (!property) {
				return undefined;
			}

			const _parent: any = property.getLastChild((child: any) => {
				return Node.isObjectLiteralExpression(child);
			}) as ObjectLiteralExpression;

			if (!_parent) {
				return undefined;
			}

			// add nonExistent.deep to android: {}
			return this.getProperty(parts.join("."), _parent);
		}

		// if we have a parent, we are reading the property from it
		if (parent) {
			// ts-morph's names keep the quotes of 'key' and ['key'].
			return parent.getProperty(
				(property) =>
					!Node.isSpreadAssignment(property) &&
					property.getName().replace(/^\[?(["'])(.*)\1\]?$/, "$2") === key,
			);
		}

		// otherwise we just read it from the root exports object
		return this.getProperty(key, this.getDefaultExportValue());
	}

	private addProperty(
		key: string,
		value: SupportedConfigValues | {},
		parent: ObjectLiteralExpression = null,
	): any {
		if (key.includes(".")) {
			const parts = key.split(".");
			const name = parts.shift();
			let property = this.getProperty(name, parent);

			if (!property) {
				property = this.addProperty(
					name,
					{},
					parent || this.getDefaultExportValue(),
				);
			}

			const _parent: any = property.getLastChild((child: any) => {
				return Node.isObjectLiteralExpression(child);
			}) as ObjectLiteralExpression;

			if (!_parent) {
				throw new Error(`Could not add property '${parts[0]}'.`);
			}

			return this.addProperty(parts.join("."), value, _parent);
		}

		if (parent) {
			return parent.addPropertyAssignment({
				name: key,
				initializer: this.createInitializer(value),
			});
		}

		return this.addProperty(key, value, this.getDefaultExportValue());
	}

	private createStringLiteral(value: string): string {
		const escaped = JSON.stringify(value)
			.slice(1, -1)
			.replace(/\\"/g, '"')
			.replace(/'/g, "\\'");
		return `'${escaped}'`;
	}

	private createInitializer(value: SupportedConfigValues): any {
		if (typeof value === "string") {
			return this.createStringLiteral(value);
		} else if (typeof value === "number" || typeof value === "boolean") {
			return `${value}`;
		} else if (Array.isArray(value)) {
			return `[${value.map((v) => this.createInitializer(v)).join(", ")}]`;
		} else if (typeof value === "object" && value !== null) {
			const properties = Object.entries(value)
				.map(([key, val]) => `${key}: ${this.createInitializer(val)}`)
				.join(", ");
			return `{ ${properties} }`;
		}
		return `{}`;
	}

	private isBooleanLiteralNode(initializer: any): boolean {
		return (
			initializer?.getKind() === SyntaxKind.TrueKeyword ||
			initializer?.getKind() === SyntaxKind.FalseKeyword
		);
	}

	private replaceInitializer(
		initializer: any,
		newValue: SupportedConfigValues,
	) {
		return initializer.replaceWithText(this.createInitializer(newValue));
	}

	private setInitializerValue(
		initializer: any,
		newValue: SupportedConfigValues,
	) {
		if (Node.isStringLiteral(initializer)) {
			if (typeof newValue !== "string") {
				return this.replaceInitializer(initializer, newValue);
			}
			return (initializer as StringLiteral).setLiteralValue(newValue as string);
		}

		if (Node.isNumericLiteral(initializer)) {
			if (typeof newValue !== "number") {
				return this.replaceInitializer(initializer, newValue);
			}
			return (initializer as NumericLiteral).setLiteralValue(
				newValue as number,
			);
		}

		if (this.isBooleanLiteralNode(initializer)) {
			if (typeof newValue !== "boolean") {
				return this.replaceInitializer(initializer, newValue);
			}
			return (initializer as BooleanLiteral).setLiteralValue(
				newValue as boolean,
			);
		}

		if (
			Node.isArrayLiteralExpression(initializer) ||
			Node.isObjectLiteralExpression(initializer)
		) {
			return this.replaceInitializer(initializer, newValue);
		}

		if (Node.isIdentifier(initializer)) {
			return this.setIdentifierValue(initializer as Identifier, newValue);
		}

		throw new Error("Unsupported value type: " + initializer.getKindName());
	}

	private getInitializerValue(initializer: any): any {
		if (Node.isStringLiteral(initializer)) {
			return (initializer as StringLiteral).getLiteralValue();
		}

		if (Node.isNumericLiteral(initializer)) {
			return (initializer as NumericLiteral).getLiteralValue();
		}

		if (this.isBooleanLiteralNode(initializer)) {
			return (initializer as BooleanLiteral).getLiteralValue();
		}

		if (Node.isArrayLiteralExpression(initializer)) {
			return initializer
				.getElements()
				.map((element: any) => this.getInitializerValue(element));
		}

		if (Node.isObjectLiteralExpression(initializer)) {
			const result: Record<string, SupportedConfigValues> = {};
			for (const property of initializer.getProperties()) {
				if (!Node.isPropertyAssignment(property)) {
					continue;
				}
				const name = property.getNameNode().getText().replace(/['\"]/g, "");
				result[name] = this.getInitializerValue(
					property.getInitializerOrThrow(),
				);
			}
			return result;
		}

		if (Node.isIdentifier(initializer)) {
			return this.getIdentifierValue(initializer as Identifier);
		}

		throw new Error("Unsupported value type: " + initializer.getKindName());
	}

	private getIdentifierValue(identifier: Identifier): any {
		const decl = this.config.getVariableDeclarationOrThrow(
			identifier.getText(),
		);
		const initializer = decl.getInitializerOrThrow();

		return this.getInitializerValue(initializer);
	}

	private setIdentifierValue(
		identifier: Identifier,
		newValue: SupportedConfigValues,
	) {
		const decl = this.config.getVariableDeclarationOrThrow(
			identifier.getText(),
		);
		const initializer = decl.getInitializerOrThrow();

		this.setInitializerValue(initializer, newValue);
	}

	private getPropertyValue(objectProperty: ObjectLiteralElementLike) {
		if (!objectProperty) {
			return undefined;
		}

		let initializer;
		if (
			objectProperty instanceof PropertyAssignment ||
			objectProperty instanceof ShorthandPropertyAssignment
		) {
			initializer = objectProperty.getInitializer();
		} else {
			throw new Error(
				"getPropertyValue Unsupported value found: " +
					objectProperty.getKindName(),
			);
		}

		if (Node.isStringLiteral(initializer)) {
			return (initializer as StringLiteral).getLiteralValue();
		}

		if (Node.isNumericLiteral(initializer)) {
			return (initializer as NumericLiteral).getLiteralValue();
		}

		if (this.isBooleanLiteralNode(initializer)) {
			return (initializer as BooleanLiteral).getLiteralValue();
		}

		if (Node.isArrayLiteralExpression(initializer)) {
			return initializer
				.getElements()
				.map((element: any) => this.getInitializerValue(element));
		}

		if (Node.isObjectLiteralExpression(initializer)) {
			const result: Record<string, SupportedConfigValues> = {};
			for (const property of initializer.getProperties()) {
				if (!Node.isPropertyAssignment(property)) {
					continue;
				}
				const name = property.getNameNode().getText().replace(/['\"]/g, "");
				result[name] = this.getInitializerValue(
					property.getInitializerOrThrow(),
				);
			}
			return result;
		}

		if (Node.isIdentifier(initializer)) {
			return this.getIdentifierValue(initializer as Identifier);
		}
	}

	private setPropertyValue(
		objectProperty: any,
		newValue: SupportedConfigValues,
	) {
		let initializer;
		if (
			objectProperty instanceof PropertyAssignment ||
			objectProperty instanceof ShorthandPropertyAssignment
		) {
			initializer = objectProperty.getInitializer();
		} else {
			throw new Error("Unsupported value found.");
		}

		this.setInitializerValue(initializer, newValue);
	}

	/**
	 * @internal
	 */
	getFullText() {
		return this.config.getFullText();
	}

	/**
	 * @internal
	 */
	getValue(key: string) {
		return this.getPropertyValue(this.getProperty(key));
	}

	public setValue(key: string, value: SupportedConfigValues): string {
		const property = this.getProperty(key);

		if (!property) {
			// add new property
			this.addProperty(key, value);
		} else {
			this.setPropertyValue(property, value);
		}

		return this.getFullText();
	}

	public addToArray(key: string, values: SupportedConfigValues[]): string {
		const property = this.getProperty(key);
		if (property) {
			const array = Node.isPropertyAssignment(property)
				? property.getInitializer()
				: undefined;
			if (!Node.isArrayLiteralExpression(array)) {
				throw new UneditableConfigError(
					`${key} isn't an array literal, so it can only be edited by hand.`,
				);
			}
			if (
				[property, ...property.getAncestors()]
					.filter(Node.isPropertyAssignment)
					.some((node) => node.getNextSiblings().some(Node.isSpreadAssignment))
			) {
				throw new UneditableConfigError(
					`The config spreads another object after ${key}, so it can only be edited by hand.`,
				);
			}
			array.addElements(values.map((value) => this.createInitializer(value)));
			return this.getFullText();
		}

		// A spread object may set the key, and a new property would replace it.
		if (
			this.getDefaultExportValue().getProperties().some(Node.isSpreadAssignment)
		) {
			throw new UneditableConfigError(
				`The config spreads another object, so ${key} can only be added by hand.`,
			);
		}

		this.addProperty(key, values);
		return this.getFullText();
	}
}
