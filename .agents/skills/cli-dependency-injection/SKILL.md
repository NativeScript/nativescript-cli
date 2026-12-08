---
name: cli-dependency-injection
description: Guidelines for dependency injection in the NativeScript CLI. Use whenever adding or editing a class, service, controller or helper under lib/ that takes dependencies, registers with the injector, declares a contract or token, or is resolved by name, and when reviewing such a change. Covers inject(), @Contract, @LegacyContract, InjectionToken, providers and how far to modernize code you are already touching.
---

# Dependency injection

`dependency-injection.md` at the repository root is the authority on the API. These
are the rules for using it here.

The CLI is moving from string-based injection (`$name` parameters, `resolve("name")`) to
typed tokens, **a little at a time, in code that is being changed anyway**. Both reach the
same instance, so a class may mix them for as long as it needs to.

## New code

- Depend on a token: `private fs = inject(FileSystem)`, or
  `inject(Token)` at the top of a command handler. Add no `$` parameter and no string
  lookup for a service that has a token.
- A new service declares `@Contract()` in `lib/contracts/internal/`, with no name, an
  implementation called `*Impl`, and a lazy registration in the bootstrap:
  `injector.register(provideLazy(Thing, () => require("./path").ThingImpl))`.
- An implementation `implements` its contract. A contract holds only abstract members,
  so there is nothing to inherit, and the class stays free to extend its own base.
  `extends` is for a contract that carries shared code; adding code to a contract is a
  decision to ask about. A test stub may extend one.
- A value that is not a class takes an `InjectionToken`; give it a `factory` if it can
  provide itself.
- Do not bundle services into one object that is passed around.

## Internal and public contracts

| | Internal | Public |
|---|---|---|
| Lives in | `lib/contracts/internal/` | `lib/contracts/`, exported from `index.ts` |
| For | the CLI's own plumbing | extension and hook authors |
| Its shape | may change in any release | covered by semver |
| Changing a member | change it, and its callers | additive only; deprecate before removing |
| Documentation | optional | JSDoc on every member, and a row in `dependency-injection.md` |
| Mentions in signatures | anything | public contracts and published types only |

- **Internal is the default.** Making a contract public, or exporting anything new from
  `nativescript/contracts`, is a maintainer's decision: ask first, with the author's use
  case. Expose the smallest useful shape. Moving an internal contract out later is easy;
  taking a public one back is a breaking change.
- `lib/common/contracts/` holds the injector facade's own contracts. Those exported
  through `lib/contracts/index.ts` are public; the rest are internal.
- **A name does not make a contract public.** `@LegacyContract({ name })` keeps a string
  spelling working. Hooks may still resolve an internal service by that string, so do not
  drop or change the name, but its members carry no promise.
- A public contract is named today, because an extension with its own copy of the CLI
  cannot resolve one without a name.
- Changing the interface of an internal service is the moment to give it a contract.
  Changing a public contract is an API change: say so in the pull request.

## Code you are already changing

| You are | Do |
|---|---|
| adding a dependency to a class | `inject()` the new one; leave the others |
| changing a class whose dependencies have tokens | move them if every condition below holds |
| changing a service's interface | give it an internal contract, if it has none |
| changing a public contract | additive changes only, or ask |
| fixing a bug, or touching one line | leave the injection alone |
| not otherwise changing a file | leave it alone |

Move dependencies only when all of these hold:

- the class is constructed by the injector everywhere: no `new X(...)`, no
  `resolve(X, { $name })`, no subclass that calls `super($name)`
- tests cover what you touch, or you add them
- no open pull request changes the same lines
- the move is small next to your change; put it in its own commit and mention it in
  the pull request

When one does not hold, leave the class as it is and finish your change. Do not widen it.

## Traps

- `provide(Token, Impl)` while `Impl` still takes `$` parameters builds it with
  `undefined`, silently. Keep `register("name", Impl)` until none are left.
- `inject()` ignores `resolve(X, { $name: stub })` overrides, silently.
- `inject()` throws outside a field initializer, constructor or factory, and after an
  `await`. For a late lookup hold `inject(Injector)`.
- Parameter names of `@hook` methods are the hook's payload. Never rename them, and keep
  `$hooksService` on such a class.
- A registered string name is public: hooks resolve it, and `@exported` methods do on
  every call. Keep it, with `@LegacyContract({ name })`.
- A class with `@performanceLog` methods keeps its class name.
- Importing an implementation in the bootstrap or a contract defeats lazy loading.

## Recipes

- [Moving a class to tokens](references/moving-a-class-to-tokens.md)
- [Giving a service a contract](references/giving-a-service-a-contract.md)
