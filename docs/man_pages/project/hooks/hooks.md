<% if (isJekyll) { %>---
title: ns hooks
position: 1
---<% } %>

# ns hooks

### Description

Manages the lifecycle hooks of plugins.

### Commands

Usage | Synopsis
---------|---------
List | `$ ns hooks [list]`
Add | `$ ns hooks add [<Plugin>...]`
Install | `$ ns hooks install`
Lock | `$ ns hooks lock`
Verify | `$ ns hooks verify`

#### List

Lists the hooks of the app's plugins, the script each one runs, and whether it runs. Includes plugins declared by a `package.json` above the project, such as the root of a monorepo. Installs nothing.

* **enabled**: `hooks` in the `nativescript.config` lists it.
* **disabled**: `hooks` in the `nativescript.config` has an entry for the plugin that leaves it out.
* **runs from hooks/**: the plugin's install script, or `ns hooks install`, put it in the project's `hooks` folder.
* **doesn't run**: none of these. Preparing the project warns about the ones of its own plugins.

#### Add

Adds the hooks of plugins to `hooks` in the `nativescript.config`. See [ns hooks add](hooks-add.html).

#### Install

Puts the hooks of the plugins in `dependencies` in the project's `hooks` folder, as their install scripts do when the package manager runs them. Skips the plugins that `hooks` in the `nativescript.config` has an entry for, and installs nothing when `cli.autoHooks` is false.

#### Lock

Writes a hash of the script of each plugin hook to `nativescript-lock.json`: the enabled ones and, unless `cli.autoHooks` is false, the ones of the other plugins in `dependencies`. From then on, when a plugin in the file has an enabled hook that is new, or whose script changed, the command fails instead of running it. Run `ns hooks lock --no-hooks` to accept it. Hooks that run from the `hooks` folder are not checked when they run. Files the script loads are not covered.

#### Verify

Checks the same scripts against `nativescript-lock.json`, and fails when one changed or isn't there. The files in the project's `hooks` folder are not checked, so one can still run a script that its plugin no longer publishes. `ns hooks install` does this check first when the project has a `nativescript-lock.json`.

### Notes

* `cli.autoHooks: false` in the `nativescript.config` ignores the project's `hooks` folder, so only the hooks listed in `hooks` run. To run a script of your own, keep it outside that folder, which `ns clean` deletes, and list it:

	```ts
	export default defineConfig({
	  cli: { autoHooks: false },
	  hooks: [
	    { from: '@scope/plugin' },
	    { type: 'before-prepare', script: './tools/generate.js' },
	  ],
	});
	```
* `--no-hooks` runs a command without any hooks.

<% if(isHtml) { %>

### Related Commands

Command | Description
----------|----------
[hooks add](hooks-add.html) | Adds the hooks of plugins to the ones the project runs.
<% } %>
