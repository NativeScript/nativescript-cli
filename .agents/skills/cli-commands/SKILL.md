---
name: cli-commands
description: Guidelines for NativeScript CLI commands. Use whenever adding or editing an `ns` command, its options, params, providers, help page, registration or tests, and when reviewing such a change. Covers defineCommand, `extends Command(...)` and running one command from another.
---

# Commands

`defining-commands.md` is the authority. Read the section for whatever you use.
Built-in commands have all been migrated: do not add an `ICommand` class. When editing
a command, apply these rules to what you change and leave the rest.

## 1. Choose the form

- **`defineCommand({ … })`** by default: a few services and a short handler.
- **`class X extends Command({ … })`** when the command has internal structure:
  state shared by `canExecute` and `run`, several private steps, or enough
  collaborators that fields read better. Converting an existing command needs a
  reason of that kind; both forms are supported and behave the same. Do not
  convert one because you are nearby.

Where a sibling command disagrees with the rules below, follow the rules. Look at a
command of the same shape before writing one: `lib/commands/clean.ts`,
`lib/commands/platform-clean.ts` (class), `lib/commands/install.ts` (process-level
options), `lib/commands/run.ts` (several platforms).

## 2. Rules

- **Options**: declare with `booleanOption()`, `stringOption()` and the rest, and
  read them from `ctx.options` or `this.options`, never from `$options`. Extract a
  shared schema with `satisfies CommandOptionsSchema`, not a type annotation.
- **Process-level options** (`--path`, `--log`, …) are not redeclared. List
  `CliOptions`: `options: [CliOptions, { … }]`.
- **Options a service also reads** belong in an option group, which the command lists; see
  the cli-options skill.
- **Services**: `inject(Token)` at the top of the handler, or in fields in the class
  form. After an `await`, use `ctx.injector.get(Token)`. Never build a shared
  "services" object, and do not pass one to helpers: each helper injects or receives
  what it uses.
- **A project**: `providers: [provideProject()]` instead of checking by hand.
- **Arguments**: declare `params`. `canExecute` adds checks; it does not replace
  the `params` policy.
- **Failing**: `ctx.fail(message)` or `this.context.fail(message)`.
- **Another command**: `CommandsService.runCommand(...)`, awaited. It parses the
  same command line; it takes no options of its own, so pass data to services
  directly when their values must differ.
- **Platform families**: one definition registered per platform with a provider for
  the platform, not subclasses.
- **Help** lives in `docs/man_pages/<area>/`, in a file named after the command with
  `|` as `-` (`config|get` is `config/config-get.md`). Copy a sibling's layout, header
  included, and add the command to the area's other "Related Commands" tables. A
  definition's `description` is not shown there. Pages are copied by the build. Do
  not rename a command without moving its page.
- **`--json`**: declare `json: booleanOption()`, print one JSON document and nothing
  else, through the same logger the command's other output uses.
- Hooks fire as `before-<name>` and `after-<name>`, so a name is public behaviour.

## 3. Register

In `lib/bootstrap.ts`, with the type argument and a lazy `require`:

```ts
registerBuiltInCommand<
	typeof import("./commands/clean").cleanCommandDefinition
>("clean", () => require("./commands/clean").cleanCommandDefinition);
```

Never import the command module at the top of the bootstrap except as a type.

## 4. Test

Build the command with `createCommandFromDefinition(definition, injector)` and stub
its services on a `Yok` test injector (see `test/commands/provide-project.ts`). Option
values come from the stub: `injector.register("options", { json: true })`. Cover the
arguments policy, a refused `canExecute` and each option that changes behaviour.

```sh
npx tsc --noEmit -p tsconfig.json
npm run build && npx vitest run
node bin/ns <command> --help
node bin/ns <command> --path <project> --profileDir <scratch dir> --disableAnalytics
```

Also run it outside a project when it needs one, and with a stray argument.
