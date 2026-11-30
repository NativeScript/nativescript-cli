---
name: cli-options
description: Guidelines for command-line options in the NativeScript CLI. Use whenever adding or changing an option, reading $options, ctx.options or an option group, or passing option values to a service, and when reviewing such a change. Covers defineOptions groups, CliOptions, data objects and how far to modernize code you are already touching.
---

# Command-line options

`defining-commands.md` ("Options", "Option groups", "Injecting a group") is the authority.

Services are moving off the process-wide `$options` object, **in code that is being changed
anyway**. Add no new `$options.x` read.

## Where a value comes from

Use the first that fits:

1. `path`, `log`, `verbose`, `version`, `profileDir`, `analyticsClient`, `config`:
   `inject(CliOptions)`. `help` stays on `$options`.
2. In a command: `ctx.options` or `this.options`.
3. A method that receives an object built for the operation (`buildData`, `prepareData`,
   `liveSyncInfo`, `projectData`, …): a typed field on it.
4. Called by the command itself: a parameter.
5. Otherwise an option group: `defineOptions({ … })` in `lib/option-groups/`, injected.

Anything a watcher or device callback reads, or a nested command may want to change,
belongs in 3 or 4.

## Code you are already changing

| You are | Do |
|---|---|
| adding an option | declare it on the command; give services its value by the order above |
| adding a read to a service | use the order above, even if its other reads use `$options` |
| changing the code around a `$options` read | move that read, if the checks below pass |
| fixing a bug, or touching one line | leave it |

Before moving a read to a group:

- every command that supports the option and reaches the read lists the group
- no command writes the option (the recipe has the search and the known writers)
- nothing calls the method before the command line is parsed, such as from a
  `before-resolveCommand` hook

If one fails, use a data object or leave the read. List the moved options in the pull
request: a hook that assigned to `$options` no longer affects them. That is intended.
Hooks change an operation through its payload.

## Rules for groups

- A command **lists** the group: `options: [Group, { … }]`. Spreading `...Group.schema` does
  not count. A group the typed command does not list reads as its defaults, which is what
  keeps two options with one spelling apart.
- One group per meaning. `--sdk` is a simulator version for one command and an Android
  target for another, so it is two groups. A command cannot list two groups that share a
  spelling; put an option several topics need into a group of its own.
- Keep the object and read it inside methods. Destructuring it in a field or
  constructor reads too early and throws.
- A group is read-only, holds the typed command's values, and nothing changes them later:
  no hook, no command run in process, no assignment to `$options`. In a library process it
  reads as its defaults. Do not mutate an object value such as `env`.
- Never redeclare a `CliOptions` spelling. List `CliOptions` on the command instead.
- In tests, register the value under the group.

Recipe: [moving reads off `$options`](references/moving-reads-off-options.md).
