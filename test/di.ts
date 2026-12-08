import { assert } from "chai";
import {
	Injector,
	inject,
	runInInjectionContext,
	Contract,
	LegacyContract,
	getContractName,
	InjectionToken,
	provide,
	forwardRef,
} from "../lib/common/di";

@LegacyContract({ name: "diTestGreeter" })
abstract class Greeter {
	abstract greet(): string;
}

class GreeterImpl extends Greeter {
	greet(): string {
		return "hello";
	}
}

@LegacyContract({ name: "diTestDevice" })
abstract class Device {
	abstract id: string;
}

describe("di: injection tokens with a factory", () => {
	it("provide themselves, once, for the whole tree", () => {
		let built = 0;
		const token = new InjectionToken<object>({
			factory: () => ({ id: ++built }),
		});
		const root = new Injector();

		assert.isTrue(root.has(token));
		const value = root.createChild().createChild().get(token);
		assert.strictEqual(root.get(token), value);
		assert.strictEqual(built, 1);
	});

	it("run the factory against the root, whichever injector asked", () => {
		const NAME = new InjectionToken<string>("diTestFactoryName");
		const token = new InjectionToken<string>({ factory: () => inject(NAME) });
		const root = new Injector([{ provide: NAME, useValue: "root" }]);
		const child = root.createChild([{ provide: NAME, useValue: "child" }]);

		assert.strictEqual(child.get(token), "root");
	});

	it("give way to a provider, at the root or in a child", () => {
		const token = new InjectionToken<string>({ factory: () => "factory" });
		const root = new Injector([{ provide: token, useValue: "root" }]);
		const child = root.createChild([{ provide: token, useValue: "child" }]);

		assert.strictEqual(root.get(token), "root");
		assert.strictEqual(child.get(token), "child");
	});

	it("respect self and skipSelf", () => {
		const token = new InjectionToken<string>({ factory: () => "factory" });
		const root = new Injector();
		const child = root.createChild();

		assert.isNull(child.get(token, { self: true, optional: true }));
		assert.isNull(root.get(token, { skipSelf: true, optional: true }));
		assert.strictEqual(root.get(token, { self: true }), "factory");
		assert.strictEqual(child.get(token, { skipSelf: true }), "factory");
	});

	it("keep a description as a registry name", () => {
		const token = new InjectionToken<string>("diTestFactoryNamed", {
			factory: () => "factory",
		});
		const root = new Injector();

		assert.strictEqual(root.get(token), "factory");
		assert.strictEqual(root.get("$diTestFactoryNamed"), "factory");
	});

	it("may be retried after a factory that threw", () => {
		let fail = true;
		const token = new InjectionToken<string>({
			factory: () => {
				if (fail) {
					throw new Error("not yet");
				}
				return "built";
			},
		});
		const root = new Injector();

		assert.throws(() => root.get(token), "not yet");
		fail = false;
		assert.strictEqual(root.get(token), "built");
	});

	it("are told apart without names, and reported as tokens", () => {
		const first = new InjectionToken<string>();
		const second = new InjectionToken<string>();
		const root = new Injector([{ provide: first, useValue: "first" }]);

		assert.strictEqual(root.get(first), "first");
		assert.throws(() => root.get(second), "unable to resolve InjectionToken");
	});
});

describe("di: tokens and resolution", () => {
	it("resolves one singleton via the class, the name, and the $-prefixed name", () => {
		const injector = new Injector([provide(Greeter, GreeterImpl)]);

		const byClass = injector.get(Greeter);
		assert.instanceOf(byClass, GreeterImpl);
		assert.strictEqual(injector.get("diTestGreeter"), byClass);
		assert.strictEqual(injector.get("$diTestGreeter"), byClass);
	});

	it("does not treat an implementation class as a token via its inherited contract name", () => {
		const injector = new Injector([provide(Greeter, GreeterImpl)]);

		assert.throws(() => injector.get(<any>GreeterImpl), /unable to resolve/);
	});

	describe("contracts without a name", () => {
		it("resolve by the class only", () => {
			@Contract()
			abstract class Unnamed {}
			class UnnamedImpl extends Unnamed {}
			const injector = new Injector([provide(Unnamed, UnnamedImpl)]);

			assert.instanceOf(injector.get(Unnamed), UnnamedImpl);
			assert.isUndefined(getContractName(Unnamed));
			assert.isFalse(injector.has("Unnamed"));
		});

		it("stay distinct when two classes share a class name", () => {
			const declare = () => {
				@Contract()
				abstract class SameName {}
				return SameName;
			};
			const first = declare();
			const second = declare();
			const injector = new Injector([
				{ provide: first, useValue: "first" },
				{ provide: second, useValue: "second" },
			]);

			assert.strictEqual(injector.get(first), <any>"first");
			assert.strictEqual(injector.get(second), <any>"second");
		});

		it("name the class when unresolvable", () => {
			@Contract()
			abstract class Unregistered {}

			assert.throws(
				() => new Injector().get(Unregistered),
				"unable to resolve Unregistered",
			);
		});
	});

	it("still names a contract declared with the deprecated Contract({ name })", () => {
		@Contract({ name: "diTestDeprecatedForm" })
		abstract class DeprecatedForm {}
		class DeprecatedFormImpl extends DeprecatedForm {}
		const injector = new Injector([
			provide(DeprecatedForm, DeprecatedFormImpl),
		]);

		assert.equal(getContractName(DeprecatedForm), "diTestDeprecatedForm");
		assert.strictEqual(
			injector.get("diTestDeprecatedForm"),
			injector.get(DeprecatedForm),
		);
	});

	it("throws on a duplicate contract name at declaration time", () => {
		assert.throws(() => {
			@LegacyContract({ name: "diTestGreeter" })
			abstract class Duplicate {}
			void Duplicate;
		}, /already used/);
	});

	it("resolves a duplicated contract copy (same name, different class object) to the same provider", () => {
		const injector = new Injector([provide(Greeter, GreeterImpl)]);
		const original = injector.get(Greeter);

		// Simulates what a duplicated CLI copy's decorator does: same Symbol.for
		// key, its own class object, its own registry.
		abstract class DuplicatedCopy {}
		Object.defineProperty(
			DuplicatedCopy,
			Symbol.for("nativescript:di:contractName"),
			{ value: "diTestGreeter" },
		);

		assert.strictEqual(injector.get(<any>DuplicatedCopy), original);
	});
});

describe("di: InjectionToken", () => {
	// A module namespace object — the case that has no class to decorate.
	const moduleValue = { parse: () => "parsed" };
	const MODULE_TOKEN = new InjectionToken<typeof moduleValue>(
		"diTestModuleToken",
	);

	it("resolves one singleton via the token, the name, and the $-prefixed name", () => {
		const injector = new Injector([
			{ provide: MODULE_TOKEN, useValue: moduleValue },
		]);

		assert.strictEqual(injector.get(MODULE_TOKEN), moduleValue);
		assert.strictEqual(injector.get("diTestModuleToken"), moduleValue);
		assert.strictEqual(injector.get("$diTestModuleToken"), moduleValue);
	});

	it("finds a registration made under the legacy name only", () => {
		// The shape lib/node/xcode.ts registers today: a name, no token in sight.
		const injector = new Injector([
			{ provide: "diTestModuleToken", useValue: moduleValue },
		]);

		assert.strictEqual(injector.get(MODULE_TOKEN), moduleValue);
	});

	it("resolves a factory-backed token to one instance across all spellings", () => {
		let builds = 0;
		const injector = new Injector([
			{
				provide: MODULE_TOKEN,
				useFactory: () => {
					builds++;
					return moduleValue;
				},
			},
		]);

		const first = injector.get(MODULE_TOKEN);
		assert.strictEqual(injector.get("diTestModuleToken"), first);
		assert.strictEqual(injector.get("$diTestModuleToken"), first);
		assert.equal(builds, 1);
	});

	it("strips a leading $ from the description", () => {
		const token = new InjectionToken("$diTestDollarToken");

		assert.equal(token.description, "diTestDollarToken");
		const injector = new Injector([{ provide: token, useValue: moduleValue }]);
		assert.strictEqual(injector.get("diTestDollarToken"), moduleValue);
	});

	it("resolves through a child scope, which can shadow it by name", () => {
		const childValue = { parse: () => "child" };
		const root = new Injector([
			{ provide: MODULE_TOKEN, useValue: moduleValue },
		]);
		const child = root.createChild();

		assert.strictEqual(child.get(MODULE_TOKEN), moduleValue);

		const shadowing = root.createChild([
			{ provide: "diTestModuleToken", useValue: childValue },
		]);
		assert.strictEqual(shadowing.get(MODULE_TOKEN), childValue);
		assert.strictEqual(root.get(MODULE_TOKEN), moduleValue);
	});

	it("honours optional on a miss", () => {
		const injector = new Injector();

		assert.isNull(injector.get(MODULE_TOKEN, { optional: true }));
		runInInjectionContext(injector, () => {
			assert.isNull(inject(MODULE_TOKEN, { optional: true }));
		});
	});

	it("names the token in an unresolvable error", () => {
		const injector = new Injector();

		assert.throws(
			() => injector.get(MODULE_TOKEN),
			/unable to resolve InjectionToken\(diTestModuleToken\)/,
		);
	});

	it("names the token in a cyclic dependency report", () => {
		const CYCLE_TOKEN = new InjectionToken("diTestCycleToken");
		class CycleConsumer {
			constructor(public $diTestCycleToken: any) {}
		}
		const injector = new Injector([
			{ provide: CYCLE_TOKEN, useLegacyClass: CycleConsumer },
		]);

		assert.throws(
			() => injector.get(CYCLE_TOKEN),
			/InjectionToken\(diTestCycleToken\) -> InjectionToken\(diTestCycleToken\)/,
		);
	});

	it("throws on a duplicate description at construction time", () => {
		assert.throws(
			() => new InjectionToken("diTestModuleToken"),
			/already used by an injection token/,
		);
	});

	it("throws when a description collides with a contract name", () => {
		assert.throws(
			() => new InjectionToken("diTestGreeter"),
			/already used by contract 'Greeter'/,
		);
	});

	it("throws when a contract name collides with a token description", () => {
		assert.throws(() => {
			@LegacyContract({ name: "diTestModuleToken" })
			abstract class Collides {}
			void Collides;
		}, /already used by an injection token/);
	});

	it("recognizes a token minted by a duplicated copy of the module", () => {
		const injector = new Injector([
			{ provide: MODULE_TOKEN, useValue: moduleValue },
		]);

		// Same Symbol.for marker, its own object — what a second CLI copy mints.
		const duplicatedCopy = {};
		Object.defineProperty(
			duplicatedCopy,
			Symbol.for("nativescript:di:injectionTokenName"),
			{ value: "diTestModuleToken" },
		);

		assert.strictEqual(injector.get(<any>duplicatedCopy), moduleValue);
	});
});

describe("di: lazy providers", () => {
	it("does not invoke the loader until first get()", () => {
		let loads = 0;
		const injector = new Injector([
			{
				provide: "lazyThing",
				useLazyClass: () => {
					loads++;
					return GreeterImpl;
				},
			},
		]);

		assert.equal(loads, 0);
		const first = injector.get("lazyThing");
		assert.equal(loads, 1);
		assert.strictEqual(injector.get("lazyThing"), first);
		assert.equal(loads, 1);
	});

	it("consumes a pending side-effect loader once, expecting it to register the resolver", () => {
		let loads = 0;
		const injector = new Injector();
		injector.register({
			provide: "lazyRequired",
			useLazyRequire: () => {
				loads++;
				injector.register({
					provide: "lazyRequired",
					useLegacyClass: class LazyRequiredThing {},
				});
			},
		});

		const instance = injector.get("lazyRequired");
		assert.isOk(instance);
		assert.equal(loads, 1);
		assert.strictEqual(injector.get("lazyRequired"), instance);
		assert.equal(loads, 1);
	});
});

describe("di: per-level lookup order", () => {
	it("a child's string-keyed override shadows the parent for class-token consumers", () => {
		const root = new Injector([
			{ provide: Device, useValue: { id: "shared-singleton" } },
		]);
		const child = root.createChild([
			{ provide: "diTestDevice", useValue: { id: "per-call" } },
		]);

		// The class key misses in the child; the name fallback must hit the
		// child's entry BEFORE lookup delegates to the parent — otherwise the
		// per-call override is silently skipped.
		assert.equal(child.get(Device).id, "per-call");
		assert.equal(child.get("diTestDevice").id, "per-call");
		assert.equal(root.get(Device).id, "shared-singleton");
	});
});

describe("di: child scopes", () => {
	it("hydrated children see the payload, fall back for services, and stay isolated", () => {
		const loggerValue = { log: true };
		const payloadA = { args: ["a"] };
		const payloadB = { args: ["b"] };

		const root = new Injector([{ provide: "logger", useValue: loggerValue }]);
		const childA = root.createChild([
			{ provide: "hookArgs", useValue: payloadA },
		]);
		const childB = root.createChild([
			{ provide: "hookArgs", useValue: payloadB },
		]);

		assert.strictEqual(childA.get("hookArgs"), payloadA);
		assert.strictEqual(childA.get("$hookArgs"), payloadA);
		assert.strictEqual(childB.get("hookArgs"), payloadB);
		assert.strictEqual(childA.get("logger"), loggerValue);
		assert.throws(() => root.get("hookArgs"), /unable to resolve/);
	});

	it("inject(Injector) returns the nearest injector", () => {
		const root = new Injector();
		const child = root.createChild();

		runInInjectionContext(child, () => {
			assert.strictEqual(inject(Injector), child);
		});
		runInInjectionContext(root, () => {
			assert.strictEqual(inject(Injector), root);
		});
	});
});

describe("di: forwardRef", () => {
	it("defers a token reference from provider-literal creation to registration", () => {
		let LateToken: any;
		// The literal is built while the binding is still unassigned — the thunk
		// is only read when the injector processes the provider.
		const providers = [
			{ provide: forwardRef(() => LateToken), useClass: GreeterImpl },
		];
		LateToken = Greeter;

		const injector = new Injector(providers);

		const instance = injector.get(Greeter);
		assert.instanceOf(instance, GreeterImpl);
		assert.strictEqual(injector.get("diTestGreeter"), instance);
	});

	it("resolves forwardRef tokens at lookup and inside inject()", () => {
		const injector = new Injector([provide(Greeter, GreeterImpl)]);
		const direct = injector.get(Greeter);

		assert.strictEqual(injector.get(forwardRef(() => Greeter)), direct);
		runInInjectionContext(injector, () => {
			assert.strictEqual(inject(forwardRef(() => Greeter)), direct);
		});
	});
});

describe("di: cross-copy injection context", () => {
	// inject.js has no runtime imports, so a copied file loaded from another
	// path is a genuine second instance of the module — the same situation as
	// a nested nativescript install serving a hook or extension module.
	const loadSecondCopy = (): any => {
		const fs = require("fs");
		const os = require("os");
		const path = require("path");
		const source = require.resolve("../lib/common/di/inject.js");
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-di-copy-"));
		const target = path.join(dir, "inject.js");
		fs.copyFileSync(source, target);
		return require(target);
	};

	it("a second copy's inject() resolves against the running copy's context, with a one-time warning", () => {
		const copyB = loadSecondCopy();
		const warnings: string[] = [];
		const loggerValue = {
			warn: (message: string) => warnings.push(message),
		};
		const injector = new Injector([
			{ provide: "logger", useValue: loggerValue },
		]);

		runInInjectionContext(injector, () => {
			// The running copy serving its own context never warns.
			assert.strictEqual(inject("logger"), loggerValue);
			assert.equal(warnings.length, 0);

			// The second copy resolves through the shared slot — and warns once.
			assert.strictEqual(copyB.inject("logger"), loggerValue);
			assert.strictEqual(copyB.inject("logger"), loggerValue);
		});

		assert.equal(warnings.length, 1);
		assert.include(warnings[0], "second copy of the NativeScript CLI");
		assert.include(warnings[0], "peerDependency");
	});

	it("a second copy outside any context still throws the teaching error", () => {
		const copyB = loadSecondCopy();
		assert.throws(() => copyB.inject("logger"), /injection context/);
	});
});

describe("di: inject options", () => {
	it("optional resolves to null for an unknown token, and normally for a known one", () => {
		const injector = new Injector([provide(Greeter, GreeterImpl)]);

		assert.isNull(injector.get("nothing-here", { optional: true }));
		assert.instanceOf(injector.get(Greeter, { optional: true }), GreeterImpl);

		runInInjectionContext(injector, () => {
			assert.isNull(inject("nothing-here", { optional: true }));
		});
	});

	it("optional does not swallow a found-but-misconfigured record", () => {
		const injector = new Injector([
			{ provide: "brokenLiteral", useValue: {}, shared: false },
		]);

		assert.throws(
			() => injector.get("brokenLiteral", { optional: true }),
			/no resolver registered/,
		);
	});

	it("skipSelf escapes a child scope's shadowing entry", () => {
		const root = new Injector([
			{ provide: "logger", useValue: { from: "root" } },
		]);
		const child = root.createChild([
			{ provide: "logger", useValue: { from: "payload" } },
		]);

		assert.equal(child.get<any>("logger").from, "payload");
		assert.equal(child.get<any>("logger", { skipSelf: true }).from, "root");
		// On the root there is no parent to skip to.
		assert.isNull(root.get("logger", { skipSelf: true, optional: true }));
	});

	it("self refuses parent fallthrough", () => {
		const root = new Injector([{ provide: "rootOnly", useValue: { tag: 1 } }]);
		const child = root.createChild([
			{ provide: "childOnly", useValue: { tag: 2 } },
		]);

		assert.equal(child.get<any>("childOnly", { self: true }).tag, 2);
		assert.throws(
			() => child.get("rootOnly", { self: true }),
			/unable to resolve/,
		);
		assert.isNull(child.get("rootOnly", { self: true, optional: true }));
	});

	it("rejects combining self and skipSelf", () => {
		const injector = new Injector();
		assert.throws(
			() => injector.get("anything", { self: true, skipSelf: true }),
			/cannot combine self and skipSelf/,
		);
	});
});

describe("di: cycles", () => {
	it("reports the full resolution path", () => {
		class CycleA {
			constructor(public $cycleB: any) {}
		}
		class CycleB {
			constructor(public $cycleA: any) {}
		}
		const injector = new Injector([
			{ provide: "cycleA", useLegacyClass: CycleA },
			{ provide: "cycleB", useLegacyClass: CycleB },
		]);

		assert.throws(
			() => injector.get("cycleA"),
			/Cyclic dependency detected on dependency 'cycleA'.*cycleA -> cycleB -> cycleA/,
		);
	});
});

describe("di: transients and disposal", () => {
	it("shared:false constructs per resolution, retains every instance, and disposes in reverse order", () => {
		const disposed: number[] = [];
		let seq = 0;
		const injector = new Injector([
			{
				provide: "transientThing",
				shared: false,
				useFactory: () => {
					const id = ++seq;
					return {
						id,
						dispose: () => disposed.push(id),
					};
				},
			},
		]);

		const first = injector.get<any>("transientThing");
		const second = injector.get<any>("transientThing");
		assert.notStrictEqual(first, second);

		injector.dispose();
		assert.deepEqual(disposed, [2, 1]);
	});

	it("disposes shared singletons in reverse instantiation order", () => {
		const disposed: string[] = [];
		const injector = new Injector([
			{
				provide: "firstService",
				useFactory: () => ({ dispose: () => disposed.push("first") }),
			},
			{
				provide: "secondService",
				useFactory: () => ({ dispose: () => disposed.push("second") }),
			},
		]);

		injector.get("firstService");
		injector.get("secondService");
		injector.dispose();

		assert.deepEqual(disposed, ["second", "first"]);
	});
});

describe("di: createInstance", () => {
	class MidDep {
		constructor(public $leafDep: any) {}
	}

	class EntryConsumer {
		constructor(
			public $midDep: any,
			public $leafDep: any,
		) {}
	}

	it("resolves annotated $-params, with per-call providers shadowing one level only", () => {
		const root = new Injector([
			{ provide: "leafDep", useValue: { tag: "root-leaf" } },
			{ provide: "midDep", useLegacyClass: MidDep },
		]);

		const instance = root.createInstance(EntryConsumer, [
			{ provide: "leafDep", useValue: { tag: "override-leaf" } },
		]);

		assert.equal(instance.$leafDep.tag, "override-leaf");
		// The nested dependency is constructed by its owning injector, so the
		// per-call override must not leak into it — Yok's bag never propagated.
		assert.equal(instance.$midDep.$leafDep.tag, "root-leaf");
	});

	it("applies a raw ctorArguments bag with own-key semantics and no $ normalization", () => {
		const root = new Injector([
			{ provide: "leafDep", useValue: { tag: "root-leaf" } },
			{ provide: "midDep", useLegacyClass: MidDep },
		]);
		const fakeMid = { fake: "mid" };

		const instance = root.createInstance(EntryConsumer, [], {
			$midDep: fakeMid,
		});

		assert.strictEqual(instance.$midDep, fakeMid);
		assert.equal(instance.$leafDep.tag, "root-leaf");
	});

	it("invokes lowercase resolvers as factories instead of new-ing them", () => {
		const injector = new Injector([
			{
				provide: "factoryMade",
				useLegacyClass: function makeThing() {
					return { viaFactory: true };
				},
			},
		]);

		assert.isTrue(injector.get<any>("factoryMade").viaFactory);
	});
});

describe("di: inject()", () => {
	it("works in field initializers during construction", () => {
		class UsesInject {
			public greeter = inject(Greeter);
			public injector = inject(Injector);
		}
		const injector = new Injector([
			provide(Greeter, GreeterImpl),
			{ provide: "usesInject", useClass: UsesInject },
		]);

		const instance = injector.get<UsesInject>("usesInject");
		assert.instanceOf(instance.greeter, GreeterImpl);
		assert.strictEqual(instance.injector, injector);
	});

	it("throws outside an injection context", () => {
		assert.throws(() => inject(Greeter), /injection context/);
	});

	it("restores the previous context, including across nesting", () => {
		const outer = new Injector();
		const inner = new Injector();

		runInInjectionContext(outer, () => {
			runInInjectionContext(inner, () => {
				assert.strictEqual(inject(Injector), inner);
			});
			assert.strictEqual(inject(Injector), outer);
		});
		assert.throws(() => inject(Injector), /injection context/);
	});
});

describe("di: register semantics", () => {
	it("a non-shared object literal has no resolver — Yok quirk preserved", () => {
		const injector = new Injector([
			{ provide: "literalTransient", useValue: {}, shared: false },
		]);

		assert.throws(
			() => injector.get("literalTransient"),
			/no resolver registered/,
		);
	});

	it("re-registering a shared value replaces the cached instance", () => {
		const injector = new Injector([{ provide: "config", useValue: { v: 1 } }]);
		assert.equal(injector.get<any>("config").v, 1);

		injector.register({ provide: "config", useValue: { v: 2 } });
		assert.equal(injector.get<any>("config").v, 2);
	});

	it("re-registering a resolver keeps an already-cached instance", () => {
		const injector = new Injector([
			{ provide: "svc", useFactory: () => ({ v: 1 }) },
		]);
		const first = injector.get("svc");

		injector.register({ provide: "svc", useFactory: () => ({ v: 2 }) });
		assert.strictEqual(injector.get("svc"), first);
	});

	it("a contract registration joins an existing record under the same name", () => {
		const injector = new Injector([
			{ provide: "diTestGreeter", useValue: { preexisting: true } },
		]);
		const cached = injector.get("diTestGreeter");

		injector.register(provide(Greeter, GreeterImpl));

		// Mutate-not-replace: the class key now aliases the same record, whose
		// cached instance wins over the newly registered resolver.
		assert.strictEqual(injector.get(Greeter), cached);
	});

	it("enumerates registered names by prefix", () => {
		const injector = new Injector([
			{ provide: "commands.build", useValue: {} },
			{ provide: "commands.run", useValue: {} },
			{ provide: "unrelated", useValue: {} },
		]);

		assert.sameMembers(injector.getRegisteredNames("commands."), [
			"commands.build",
			"commands.run",
		]);
	});
});

describe("di: type providers", () => {
	it("registers a bare class as a provider of itself", () => {
		class Widget {}
		const injector = new Injector([Widget]);

		const first = injector.get(Widget);
		assert.instanceOf(first, Widget);
		assert.strictEqual(injector.get(Widget), first);

		class Gadget {}
		injector.register(Gadget);
		assert.instanceOf(injector.get(Gadget), Gadget);
		assert.instanceOf(injector.createChild([Widget]).get(Widget), Widget);
	});
});

describe("di: multi providers", () => {
	const HOOKS = new InjectionToken<string[]>("diTestMultiHooks");

	it("collects every multi provider for a token into an array, in order", () => {
		const injector = new Injector([
			{ provide: HOOKS, multi: true, useValue: "first" },
			{ provide: HOOKS, multi: true, useFactory: () => "second" },
		]);
		injector.register({ provide: HOOKS, multi: true, useValue: "third" });

		assert.deepEqual(injector.get(HOOKS), ["first", "second", "third"]);
	});

	it("resolves each entry once and answers optional lookups", () => {
		let built = 0;
		const injector = new Injector([
			{
				provide: HOOKS,
				multi: true,
				useFactory: () => {
					built++;
					return "built";
				},
			},
		]);

		injector.get(HOOKS);
		injector.get(HOOKS);

		assert.equal(built, 1);
		assert.isNull(new Injector([]).get(HOOKS, { optional: true }));
	});

	it("lets a child's entries shadow the parent's array", () => {
		const parent = new Injector([
			{ provide: HOOKS, multi: true, useValue: "parent" },
		]);
		const child = parent.createChild([
			{ provide: HOOKS, multi: true, useValue: "child" },
		]);

		assert.deepEqual(child.get(HOOKS), ["child"]);
		assert.deepEqual(parent.createChild([]).get(HOOKS), ["parent"]);
	});

	it("refuses to mix multi and single providers on one token", () => {
		assert.throws(
			() =>
				new Injector([
					{ provide: HOOKS, multi: true, useValue: "a" },
					{ provide: HOOKS, useValue: "b" },
				]),
			/takes multi providers/,
		);
		assert.throws(
			() =>
				new Injector([
					{ provide: HOOKS, useValue: "b" },
					{ provide: HOOKS, multi: true, useValue: "a" },
				]),
			/registered as a single provider/,
		);
	});
});
