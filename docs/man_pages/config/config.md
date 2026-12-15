<% if (isJekyll) { %>---
title: ns config
position: 1
---<% } %>

# ns config

### Description

View and manage your project's NativeScript configuration stored in `nativescript.config.(js|ts)` (or legacy `nsconfig.json`).

### Commands

Usage | Synopsis
------|---------
List all config | `$ ns config`
Get a value | `$ ns config get <key>`
Set a value | `$ ns config set <key> <value>`

### Examples

* `$ ns config` — prints all configuration values.
* `$ ns config get ios.id` — prints the iOS bundle identifier.
* `$ ns config set android.codeCache true` — enables Android V8 code cache.

### Notes

* Keys use dot-notation, for example: `ios.id`, `android.codeCache`, `bundler`.
* The config can export `defineConfig(...)` from `nativescript`, passing either the config or a function that returns it. The function is called with the invocation the config is read for — `command`, `platform`, `release`, `env` (the `--env.*` values) and `projectDir` — and must return synchronously. Use `mergeConfig` from `nativescript` to combine it with configs shipped by plugins:

	```ts
	import { defineConfig, mergeConfig } from 'nativescript';
	import { pluginConfig } from 'some-plugin/config';

	export default defineConfig((env) =>
	  mergeConfig({ id: 'org.nativescript.app', appPath: 'src' }, pluginConfig(env)),
	);
	```
* Tools that read the config call `loadConfig({ projectDir, env })` from `nativescript` instead of evaluating the file. In a process started by the CLI, such as the bundler, `env` defaults to the running command.
* Values are parsed as JSON when possible. Use quotes for strings with spaces.

<% if(isHtml) { %>

### Related Commands

Command | Description
----------|----------
[config get](config-get.html) | Prints the value for the specified configuration key.
[config set](config-set.html) | Sets the value for the specified configuration key.
<% } %>