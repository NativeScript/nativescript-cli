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
List all config | `$ ns config [--platform <platform>]`
Get a value | `$ ns config get <key> [--platform <platform>]`
Set a value | `$ ns config set <key> <value>`

### Examples

* `$ ns config` — prints all configuration values.
* `$ ns config --platform android` — prints the configuration a `defineConfig` function returns for Android.
* `$ ns config get ios.id` — prints the iOS bundle identifier.
* `$ ns config set runtimeOptions.codeCache true` — enables Android V8 code cache.

### Notes

* Keys use dot-notation, for example: `ios.id`, `runtimeOptions.codeCache`, `bundler`.
* `runtimeOptions` holds the options the iOS and Android runtimes read at launch. When preparing a platform, the CLI writes them into the app's `package.json` where that platform's runtime reads them, and leaves out the ones only the other runtime reads. The rest of the config stays out of the app, except keys the CLI doesn't know, which are still copied. Runtime options set at their old places, such as `android.v8Flags`, still work, with a warning. Use a `defineConfig` function to give a platform different values:

	```ts
	export default defineConfig(({ platform }) => ({
	  runtimeOptions: {
	    wrapperLifetime: { mode: platform === 'ios' ? 'rooted' : 'canary' },
	  },
	}));
	```
* The config can export `defineConfig(...)` from `nativescript`, passing either the config or a function that returns it. The function is called with the invocation the config is read for — `command`, `platform`, `release`, `test` (true for `ns test` and with `--env.unitTesting`), `env` (the `--env.*` values) and `projectDir` — and must return synchronously. Use `mergeConfig` from `nativescript` to combine it with configs shipped by plugins:

	```ts
	import { defineConfig, mergeConfig } from 'nativescript';
	import { pluginConfig } from 'some-plugin/config';

	export default defineConfig((env) =>
	  mergeConfig({ id: 'org.nativescript.app', appPath: 'src' }, pluginConfig(env)),
	);
	```
* `platform` is undefined when the invocation doesn't target a single platform: `ns run` with no platform, `ns clean`, `ns config` without `--platform`, and so on. Only `runtimeOptions` is always evaluated for a platform (when the CLI prepares one, and in the bundler). Don't make other keys depend on `platform`; per-platform settings belong under `ios`, `android`, `visionos` or `tvos`.
* `nativeDependencies` selects the packages whose native code goes into the app, in place of the `dependencies` in the project's `package.json`. It is a list, or a function that receives the names in `dependencies` and returns the list. An entry is a package name, found from the project directory upwards, or a path relative to it. The dependencies of each package are still included, and a package that can't be found is an error. It installs nothing, and doesn't change what the bundler puts in the app. `ns plugin scan` shows which installed packages it leaves out. In a monorepo, an app can use packages declared at the root, and leave out of other builds what only its unit tests need:

	```ts
	export default defineConfig(({ test }) => ({
	  nativeDependencies: (dependencies) => [
	    ...dependencies,
	    '@nativescript/camera',
	    '../../libs/my-plugin',
	    ...(test ? ['@nativescript/unit-test-runner'] : []),
	  ],
	}));
	```
* `hooks` lists the hooks to run: scripts of the project, as `{ type, script }`, and the hooks of a plugin, as `{ from }` with the package's name or path. `types` limits a plugin's to some of them, and an empty list runs none. `ns hooks add` adds plugins to it. The files in the project's `hooks` folder run first, unless `cli.autoHooks` is false:

	```ts
	export default defineConfig({
	  cli: { autoHooks: false },
	  hooks: [
	    { from: '@nativescript/unit-test-runner', types: ['after-prepare'] },
	    { type: 'before-prepare', script: './tools/generate.js' },
	  ],
	});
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