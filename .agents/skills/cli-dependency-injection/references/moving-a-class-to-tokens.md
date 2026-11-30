# Moving a class to tokens

For a class you are already changing. Uses tokens that exist; see
[giving a service a contract](giving-a-service-a-contract.md) for a missing one.

## 1. Pick the replacements

For every dependency of the file:

| Today | Replacement |
|---|---|
| `private $fs: IFileSystem` and a contract exists | field `private fs = inject(FileSystem)` |
| `$injector` | `inject(Injector)` |
| `inject("logger")` | `inject(Logger)` |
| `injector.get("logger")`, `injector.resolve("logger")` | `.get(Logger)` on the same injector: do not turn it into `inject()`, it may run after an `await` |
| `$x`, `inject("x")` or `get("x")` with no contract for `x` | leave it, or give `x` a contract first |
| `$options` | leave it; see the cli-options skill |
| a runtime value (`device`, `identifier`) | leave it as a constructor parameter |

Find the tokens with
`rg -A1 'Contract\(|new InjectionToken' lib/contracts lib/common/contracts`. Import
a token from the module that declares it, never through `lib/contracts/index.ts`.
Check the file against the open pull requests, as the contract recipe shows.

A partly migrated class is fine: `$` parameters and `inject()` fields reach the
same instance.

## 2. Check for these before editing

1. **`new X(...)`**: `rg 'new X\(' lib test`. `inject()` throws outside an injection
   context, so such a call has to become `injector.resolve(X)` or
   `runInInjectionContext(injector, () => new X(...))`.
2. **Per-call overrides**: search `rg 'resolve\(X,' lib test`. `resolve(X, { $logger: stub })`
   reaches `$` parameters only. `inject()` ignores it *silently* and gets the registered service. Change
   it to `createInstance(X, [{ provide: Logger, useValue: stub }])`, or leave that
   dependency as a parameter. A runtime value passed this way keeps working.
3. **Subclasses**: `rg 'extends X\b' lib test`, and the class's own base. When a base
   constructor loses a parameter, every `super(...)` call changes in the same
   commit.
4. **Use after an `await`, or later in a method**: `inject()` is valid only in field
   initializers, constructors and factories. For a late or conditional lookup,
   hold `inject(Injector)` and call `get()`. A cycle between two services is
   broken the same way; keep an existing late `$injector.resolve` late.
5. **`@hook` methods**: never rename a parameter of the method. Parameter names are
   the hook's payload. Keep `$hooksService` (or `$injector`) as it is: without
   it the decorator falls back to the process-wide injector and the test's stub
   is bypassed.
6. **`@exported` classes**: the registered name must not change. It is resolved on
   every public API call.
7. **Tests that assign `service.$x = stub`**: they stop having an effect. Register
   the stub on the test injector instead.

## 3. Edit

- Field initializers run before the constructor body, so a field can be used there.
- In services the field has no `$`: `private osInfo = inject(OsInfo)`. In commands
  keep the `$` the file already uses.
- Delete the interface import the parameter used, if nothing else needs it.
- Do not touch registrations, do not rename the class, and do not reformat lines
  you did not change.
- Fields resolve after `$` parameters. If a constructor has side effects, check that
  the order in which its dependencies are built does not matter.
- `service.$x` is gone for anyone reading it from outside: search for it.
- Behaviour must not change. Bugs noticed on the way are reported, not fixed.

## 4. Verify

```sh
npx tsc --noEmit -p tsconfig.json
npm run build && npx vitest run
```

Tests run from `dist/`, so always build first. Then check the class itself: resolve it
from `dist/lib/bootstrap` and call what you touched, or run a command that reaches
it with `node bin/ns`. If it has no tests and needs a device, add a small unit test
of the method you touched, and say what was not exercised.

Report what moved, what stayed on strings and why.
