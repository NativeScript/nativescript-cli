# Giving a service a contract

Read the "Tokens", "Internal contracts" and "Registering"
sections of `dependency-injection.md` first. The worked example is
`lib/contracts/internal/os-info.ts` with `lib/common/os-info.ts`.

## 1. Survey

For a service registered as `thing`:

```sh
rg -n '"\$?thing"|\$thing\b' lib test          # registration, lookups, stubs
rg -n 'interface IThing\b' lib                  # the declared shape
rg -n '\bThing\b' lib test                      # imports, subclasses, new Thing()
```

List the open pull requests that touch a file:

```sh
R=NativeScript/nativescript-cli
for n in $(gh pr list -R $R --state open --limit 200 --json number -q '.[].number'); do
  gh api --paginate "repos/$R/pulls/$n/files" -q ".[].filename" | sed "s|^|$n |"
done | grep -F lib/services/thing.ts
```

If one changes the service's shape, pick another service or ask.

## 2. Classify

| Kind | What to do |
|---|---|
| Class with one interface | this recipe |
| Interface shared by several registrations (package managers, platform services, log filters) | one token class per registration, merged with the interface: `@LegacyContract({ name }) export abstract class X {}` plus `export interface X extends IShared {}`; leave the interface alone |
| Value that is not a class (a module, a function) | `InjectionToken`, not a contract |
| `shared: false` registration | keep it transient: `{ provide: Token, useClass: Impl, shared: false }` |
| Class that does not satisfy its interface | stop and report; fix conformance in its own change |
| Nothing uses it | stop and report; hooks can still resolve it by name |

## 3. Choose the decorator and the place

- **`@LegacyContract({ name })`** when the service already has a string name. Hooks
  and `$` parameters resolve it, so the name stays exactly as registered.
- **`@Contract()`** when it never had one, and for new services. Without a name it
  cannot be resolved by string, or through an extension's own copy of the CLI.
- **`lib/contracts/internal/`** is the default; the skill says what separates it from a
  public contract. A test fails if a class in it is exported from
  `nativescript/contracts`.

A contract file imports only the decorator and types. It must stay free of side
effects, so it never imports `lib/common/yok` or an implementation.

## 4. Edit

1. Declare the contract with the members of the interface, moving their JSDoc.
   Correct JSDoc that does not describe the member. For an inherited interface
   such as `EventEmitter`, merge it:
   `export interface Thing extends NodeJS.EventEmitter {}` next to the class.
2. Make the interface an alias:
   `/** @deprecated Kept so existing annotations compile; use the {@link Thing} contract. */`
   `interface IThing extends Thing {}`, with an `import type` at the top of the
   declaration file. A `.d.ts` without any `import` or `export` is ambient, and
   the import turns it into a module: wrap **everything** in it in
   `declare global { … }`, as `lib/definitions/prompter.d.ts` does.
3. Rename the class to `ThingImpl implements Thing` (not `extends`; see the skill) and
   fix imports of the class,
   tests included. A class with `@performanceLog` methods keeps its name: the
   decorator reports it. The old class export disappears for deep `require()`s;
   say so in the pull request.
4. Register it:
   - no `$` constructor parameters left: `injector.register(provide(Thing, ThingImpl))`
   - any left: keep `injector.register("thing", ThingImpl)`. With `provide()` they
     are **silently `undefined`**, because the class is built with no arguments.
5. Leave the `injector.require("thing", "./path")` line in the bootstrap. Never
   import an implementation there: modules must stay lazy. A service with no
   string name is registered there with
   `injector.register(provideLazy(Thing, () => require("./path").ThingImpl))`,
   and its module registers nothing.
6. Leave the service's own `$` parameters, and its consumers, unless you are
   changing them anyway; then see
   [moving a class to tokens](moving-a-class-to-tokens.md). Both spellings reach the same instance, so
   consumers can move before or after.

Keep `@exported` and `@hook` usages and their names unchanged.

## 5. Verify

```sh
npx tsc --noEmit -p tsconfig.json
npx tsc -p tsconfig.release.json --noEmit
npm run build && npx vitest run
```

Add a test to `test/contracts.ts`: for a service registered with `provide()`, that the
class, the name and the `$`-spelling resolve to one instance, as `OsInfo` does. With
a by-name registration that needs stubs, assert `getContractName(Thing)` instead.

Check the real registration, and that it is still lazy (both lines must print as
shown):

```sh
node -e '
require("./dist/lib/bootstrap");
const { injector } = require("./dist/lib/common/yok");
const { Thing } = require("./dist/lib/contracts/internal/thing");
const loaded = () => Object.keys(require.cache).some((k) => k.endsWith("services/thing.js"));
console.log(loaded()); // false
const a = injector.get(Thing);
console.log(loaded(), a === injector.resolve("$thing")); // true true
process.exit();'
```

Report the decorator and folder you chose and why, the consumers left on strings,
and any open pull request that overlaps.
