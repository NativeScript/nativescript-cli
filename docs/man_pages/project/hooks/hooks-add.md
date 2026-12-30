<% if (isJekyll) { %>---
title: ns hooks add
position: 2
---<% } %>

# ns hooks add

### Description

Adds the hooks of plugins to `hooks` in the `nativescript.config`, so that they run without a file in the project's `hooks` folder. Prints the scripts it enables.

### Commands

Usage | Synopsis
------|-------
Choose from the hooks that have no entry | `$ ns hooks add`
Add every hook of some plugins | `$ ns hooks add <Plugin>...`

### Arguments

* `<Plugin>` — The name of an installed package, found from the project directory upwards, or a path relative to the project.

### Examples

* `$ ns hooks add`
* `$ ns hooks add @nativescript/unit-test-runner`

### Notes

* It writes entries such as these. Without `types`, every hook of the plugin runs, including the ones that later versions add. An empty list runs none, and stops the warning about them:

	```ts
	export default defineConfig({
	  hooks: [
	    { from: '@nativescript/unit-test-runner' },
	    { from: '@scope/plugin', types: ['before-prepare'] },
	    { from: '@scope/other', types: [] },
	  ],
	});
	```
* When the config can't be edited automatically, such as one that exports a function, it prints the entries to add and fails.

<% if(isHtml) { %>

### Related Commands

Command | Description
----------|----------
[hooks](hooks.html) | Manages the lifecycle hooks of plugins.
<% } %>
