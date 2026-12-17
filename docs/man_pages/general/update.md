<% if (isJekyll) { %>---
title: ns update
position: 16
---<% } %>

# ns update

### Description

Updates the project with the latest versions of iOS/Android runtimes, cross-platform modules, "@nativescript/webpack" and the NativeScript CLI (`nativescript`), then installs the project's dependencies.

The CLI is added to the project's `devDependencies` when it is missing. It follows the tag passed to the command (`latest` when a version or range is passed, since CLI versions do not follow the runtimes'), and is never set below the running CLI when that version is published. Once it is installed, `ns` run inside the project uses that copy. When the running CLI is the project's own copy, `node_modules` is kept instead of being removed.

A `nativescript.config.(js|ts)` that exports a plain object keeps working. After a successful install, the command asks whether to rewrite it to export `defineConfig({...})` from `nativescript`. NativeScript CLI versions before 9.2 cannot read the result, so everyone working on the project, and its CI, needs 9.2 or later. Outside an interactive terminal the config is left alone unless you pass `--define-config`. The rewrite is skipped when the installed CLI is older than the running one.

In order to get the latest development release instead, pass `next` as argument:
`ns update next`

You can also switch to specific version by passing it to the command:
`ns update 5.0.0`

**NOTE:** The provided version should be an existing version of the project template for this project type.

### Commands

Usage | Synopsis
------|-------
General | `$ ns update [<version>] [--define-config]`

### Options

* `--define-config` - Rewrites a plain object config to use `defineConfig` without asking. Pass `--no-define-config` to skip the question.

<% if(isHtml) { %>

### Related Commands

Command | Description
----------|----------
[usage-reporting](usage-reporting.html) | Configures anonymous usage reporting for the NativeScript CLI.
[error-reporting](error-reporting.html) | Configures anonymous error reporting for the NativeScript CLI.
[autocomplete](autocomplete.html) | Prints your current command-line completion settings. If disabled, prompts you to enable it.
[help](help.html) | Lists the available commands or shows information about the selected command.
[doctor](doctor.html) | Checks your system for configuration problems which might prevent the NativeScript CLI from working properly.
[proxy](proxy.html) | Displays proxy settings.
[proxy clear](proxy-clear.html) | Clears proxy settings.
[proxy set](proxy-set.html) | Sets proxy settings.
[update](update.html) | Updates the project with the latest versions of iOS/Android runtimes and cross-platform modules.
<% } %>
