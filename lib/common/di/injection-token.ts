import { mintTokenName } from "./contract";

/**
 * Mirrors CONTRACT_NAME's `Symbol.for` reasoning: an extension's duplicated
 * copy of this module must read the marker off tokens minted by the running
 * copy, which a unique `Symbol()` would hide.
 */
export const INJECTION_TOKEN_NAME = Symbol.for(
	"nativescript:di:injectionTokenName",
);

/** Same `Symbol.for` reasoning as INJECTION_TOKEN_NAME. */
export const INJECTION_TOKEN_FACTORY = Symbol.for(
	"nativescript:di:injectionTokenFactory",
);

export interface InjectionTokenOptions<T = any> {
	/**
	 * Builds the value when the token is resolved and nothing provides it. Runs
	 * once, in the root injector's injection context, and the root keeps the
	 * result. A provider registered for the token is used instead.
	 */
	factory?: () => T;
}

/**
 * A typed DI token for a dependency that is not a class — an imported module
 * namespace, a plain value, a function. `@Contract` covers services, which
 * have an abstract class to decorate; this covers everything else.
 *
 * The description doubles as the legacy registry name, exactly as a contract's
 * name does, so a token is a typed alias over the registration it names:
 *
 * ```ts
 * const XCODE = new InjectionToken<typeof import("nativescript-dev-xcode")>(
 * 	"xcode",
 * );
 * inject(XCODE); // finds register("xcode", …) untouched
 * ```
 *
 * Without a description the token is resolved by identity alone. With a
 * `factory` it needs no registration:
 *
 * ```ts
 * const CLOCK = new InjectionToken<Clock>({ factory: () => new Clock() });
 * ```
 */
export class InjectionToken<T = any> {
	/**
	 * Phantom, never assigned: with no member mentioning `T` the type parameter
	 * is erased and every token becomes assignable to every other one.
	 */
	declare private readonly resolvedType: T;

	constructor(options?: InjectionTokenOptions<T>);
	/**
	 * @param description Canonical registry name. A leading `$` is stripped, so
	 * the token always keys the same record the string spellings do.
	 */
	constructor(description: string, options?: InjectionTokenOptions<T>);
	constructor(
		descriptionOrOptions?: string | InjectionTokenOptions<T>,
		namedOptions?: InjectionTokenOptions<T>,
	) {
		const named = typeof descriptionOrOptions === "string";
		const options = named
			? namedOptions
			: <InjectionTokenOptions<T>>descriptionOrOptions;
		if (options && options.factory) {
			Object.defineProperty(this, INJECTION_TOKEN_FACTORY, {
				value: options.factory,
				writable: false,
				enumerable: false,
				configurable: false,
			});
		}
		if (!named) {
			return;
		}

		const description = <string>descriptionOrOptions;
		const name = description[0] === "$" ? description.slice(1) : description;
		mintTokenName(name, this);
		Object.defineProperty(this, INJECTION_TOKEN_NAME, {
			value: name,
			writable: false,
			enumerable: false,
			configurable: false,
		});
	}

	/** The registry name, or undefined for a token without one. */
	public get description(): string | undefined {
		return (<any>this)[INJECTION_TOKEN_NAME];
	}

	public toString(): string {
		return this.description === undefined
			? "InjectionToken"
			: `InjectionToken(${this.description})`;
	}
}

/**
 * Reads the constructor-set name. Own-property check, and by marker rather
 * than `instanceof`, so tokens minted by a duplicated copy of this module are
 * still recognized.
 */
export function getInjectionTokenName(token: any): string | undefined {
	if (
		token !== null &&
		typeof token === "object" &&
		Object.prototype.hasOwnProperty.call(token, INJECTION_TOKEN_NAME)
	) {
		return token[INJECTION_TOKEN_NAME];
	}
	return undefined;
}

/** Reads the constructor-set factory, by marker as the name is. */
export function getInjectionTokenFactory(token: any): (() => any) | undefined {
	if (
		token !== null &&
		typeof token === "object" &&
		Object.prototype.hasOwnProperty.call(token, INJECTION_TOKEN_FACTORY)
	) {
		return token[INJECTION_TOKEN_FACTORY];
	}
	return undefined;
}
