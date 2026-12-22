<% if (isJekyll) { %>---
title: ns plugin scan
position: 9
---<% } %>

# ns plugin scan

### Description

Finds every installed package that has native code or a bundler config (`nativescript.webpack.js` or `nativescript.vite.mjs`), and shows whether the app includes it. Use it to find what `package.json`, `nativeDependencies` or the bundler config leaves out, such as plugins declared only at the root of a monorepo.

It looks in every `node_modules` from the project directory upwards. It changes nothing, and a package that isn't included is not an error: the app may not use it.

### Commands

Usage | Synopsis
------|-------
General | `$ ns plugin scan [--json]`

### Options

* `--json` - Prints the result as JSON.
* `--env.*` - Passed to the `nativescript.config` as for a build. For example, `--env.unitTesting` shows what `ns test` includes.

<% if(isHtml) { %>

### What counts as included

* **Native code**: the package is among the `dependencies` in `package.json`, or in `nativeDependencies` when the `nativescript.config` sets it, or is a dependency of one of those. When several versions of a package are found, only one is used.
* **Bundler config**: the package is listed in the app's `package.json`. This is what the bundlers do by default. Only configs for the bundler the app uses count, and rspack uses `nativescript.webpack.js`. What `webpack.config.js` or `vite.config.ts` selects instead isn't taken into account.

### Related Commands

Command | Description
----------|----------
[plugin](plugin.html) | Lets you manage the plugins for your project.
[plugin add](plugin-add.html) | Installs the specified plugin and its dependencies.
[plugin remove](plugin-remove.html) | Uninstalls the specified plugin and its dependencies.
<% } %>
