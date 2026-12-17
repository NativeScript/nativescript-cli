<% if (isJekyll) { %>---
title: ns config get
position: 2
---<% } %>

# ns config get

### Description

Prints the value for a specific key from the project's NativeScript configuration.

### Commands

Usage | Synopsis
------|-------
General | `$ ns config get <key> [--platform <platform>]`

### Arguments

* `<key>` — The configuration key in dot-notation. Examples: `ios.id`, `runtimeOptions.codeCache`, `bundler`.

### Options

* `--platform` — Evaluates a `defineConfig` function for `android`, `ios`, `visionos` or `tvos`. Without it, the function receives no platform.

### Examples

* `$ ns config get ios.id`
* `$ ns config get runtimeOptions.codeCache`
* `$ ns config get runtimeOptions --platform ios`
* `$ ns config get bundler`

<% if(isHtml) { %>

### Related Commands

Command | Description
----------|----------
[config](config.html) | Lists all configuration values for the current project.
[config set](config-set.html) | Sets the value for the specified configuration key.
<% } %>