# Moving reads off `$options`

For reads in code you are already changing. Read "Option groups",
"Injecting a group" and "Process-level options" in `defining-commands.md` first.
The worked example is `lib/helpers/android-bundle-validator-helper.ts` with
`lib/option-groups/android-bundle-options.ts`.

## 1. Choose where each value comes from

Use the order in the skill. A group is for values that would otherwise be threaded
through callers that do not use them.

## 2. Stop before a group if the option is written

A group is read-only and fixed when the typed command is parsed, so it does not see
assignments to `$options`. Check with:

```sh
rg -n -t ts '\$options\.(argv\.)?\w+(\.\w+)?\s*=[^=>]|\.\.\.(this\.)?\$options\.argv' lib
```

The second pattern finds commands that copy the whole command line with one value
changed (`{ ...$options.argv, watch: false }`). Known writers:

| Option | Writer |
|---|---|
| `platformOverride`, `watch` | `lib/commands/open.ts` |
| `env` | `lib/commands/test.ts` |
| `hostProjectPath`, `hostProjectModuleName` | `lib/commands/embedding/embed.ts` |
| `release`, `provision` | `lib/commands/appstore-upload.ts` |

Change the writer to pass the value before moving a reader to a group. A data object
is fine as long as it is filled in after the write. Also leave `$options.argv`
(whole-line reads) and `$options.options` alone.

**Hooks** that assign to `$options` stop affecting a moved option. That is intended: a hook
changes an operation through its payload. When hooks have a reason to change the value
(SDK versions, build settings), prefer a data object they receive. Name the moved options
in the pull request.

**Early reads**: a group also throws when a method runs before the command line is
parsed, for example from a `before-resolveCommand` hook. A service such code may
call keeps `$options`, or uses `CliOptions`.

A command run in process does not change a group. A command that dispatches
another, or needs a service to act on different values, passes them as parameters.

## 3. Edit

1. Declare the group in `lib/option-groups/<topic>-options.ts`. One group per topic
   shared by its readers, not one per service, and only options that the same
   commands declare: a command that uses a group declares all of it. One spelling with
   two meanings (`sdk`) needs two groups.

   ```ts
   export const AndroidBundleOptions = defineOptions({ aab: booleanOption() });
   ```

   Copy the type, alias, default and sensitivity from the commands that declare the
   option and from the table in `lib/options.ts`. A group's `default` is only used
   when the typed command does not give the option a value.
2. List the group in **every command that supports the option** and can reach the read:
   `options: [Group, { … }]`. Do not spread `...Group.schema`: an unlisted group reads as
   its defaults. Remove the option from the command's inline schema. Many options are
   declared by no command and only sit in the table in `lib/options.ts`; find the commands
   by following the read to its callers. Never redeclare a `CliOptions` spelling.
3. In the service: `private options = inject(AndroidBundleOptions)`, then
   `this.options.aab` **inside methods**. Do not destructure or read it in a field or
   constructor: services are often built before the command line is parsed, and
   reading that early throws.
4. Remove the `$options` parameter when nothing else in the class uses it. If the
   class is constructed with `new` or has subclasses, see the
   cli-dependency-injection skill.
5. Do not mutate an object value such as `env`; the contents are shared.
6. Leave `$options` and `IOptions` registered and typed: hooks and plugins use them.

## 4. Verify

In tests, provide the value:
`injector.register({ provide: Group, useValue: { aab: true } })`. Without it, reading the
group off a stub registered as `"options"` throws `readGroupOption is not a function`.

```sh
npx tsc --noEmit -p tsconfig.json
npm run build && npx vitest run
```

Run the real command with and without the flag, in a scratch project:
`node bin/ns <command> --path <project> --profileDir <scratch dir> --disableAnalytics`.
When that needs a device or an SDK, resolve the service from `dist/lib/bootstrap` instead
and say so. Watch for a value memoised by `@cache()`.

Report which rule each read used, which reads stayed and why.
