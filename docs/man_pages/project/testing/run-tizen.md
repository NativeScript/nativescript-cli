<% if (isJekyll) { %>---
title: ns run tizen
position: 14
---<% } %>

# ns run tizen

### Description

Runs your project on a connected Samsung TV. This is shorthand for prepare, build, deploy and launch. While your app is running, prints the output from the application in the console and watches for changes in your code. Once a change is detected, it synchronizes the change with the running application.

### Commands

Usage | Synopsis
---|---
Run on all connected TVs | `$ ns run tizen [--release] [--justlaunch] [--env.*]`
Run on a selected connected TV | `$ ns run tizen --device <Device ID> [--release] [--justlaunch] [--env.*]`

### Options

* `--device` - Specifies a connected TV. `<Device ID>` is the index or `Device Identifier` as listed by the `$ ns device tizen` command.
* `--justlaunch` - If set, does not print the application output in the console.
* `--release` - If set, produces a release build. Otherwise, produces a debug build.
* `--no-hmr` - Disables Hot Module Replacement (HMR). When a change in the code is applied, CLI will transfer the modified files and restart the application.
* `--env.*` - Specifies additional flags that the bundler may process. Can be passed multiple times.
* `--force` - If set, skips the application compatibility checks and forces `npm i` to ensure all dependencies are installed.

<% if(isHtml) { %>

### Prerequisites

* [Tizen Studio](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/installing-tv-sdk.html). Set `TIZEN_STUDIO` to its folder when it isn't in the default one.
* A Samsung TV with Tizen 8.0 or later: models from 2024 on, and older ones updated to it.
* The TV in Developer Mode: open **Apps**, press 1 2 3 4 5 on the remote, turn Developer Mode on, enter this computer's IP address, and restart the TV.
* A connection to the TV. Set `NS_TIZEN_TV` to the TV's IP address and CLI connects to it, or run `sdb connect <IP address>`.
* TVs only install signed apps, see [build tizen](build-tizen.html).

### Command Limitations

* TVs don't show CLI the output of release builds, and release builds don't get live changes.

### Related Commands

Command | Description
----------|----------
[build tizen](build-tizen.html) | Builds the project for Samsung TVs.
[debug tizen](debug-tizen.html) | Debugs your project on a connected Samsung TV.
[run](run.html) | Runs your project on a connected device or in the native emulator for the selected platform.
<% } %>
