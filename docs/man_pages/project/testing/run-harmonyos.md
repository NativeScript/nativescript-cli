<% if (isJekyll) { %>---
title: ns run harmonyos
position: 13
---<% } %>

# ns run harmonyos

### Description

Runs your project on a connected HarmonyOS device or emulator. This is shorthand for prepare, build, deploy and launch. While your app is running, prints the output from the application in the console and watches for changes in your code. Once a change is detected, it synchronizes the change with the running application.

### Commands

Usage | Synopsis
---|---
Run on all connected devices | `$ ns run harmonyos [--release] [--justlaunch] [--env.*]`
Run on a selected connected device | `$ ns run harmonyos --device <Device ID> [--release] [--justlaunch] [--env.*]`

### Options

* `--device` - Specifies a connected device or emulator. `<Device ID>` is the index or `Device Identifier` as listed by the `$ ns device harmonyos` command, or the name of an emulator from `$ ns device harmonyos --available-devices`, which is started if needed.
* `--justlaunch` - If set, does not print the application output in the console.
* `--release` - If set, produces a release build. Otherwise, produces a debug build.
* `--no-hmr` - Disables Hot Module Replacement (HMR). When a change in the code is applied, CLI will transfer the modified files and restart the application.
* `--arch` - `arm64` or `x64`. Defaults to the architecture of the device.
* `--env.*` - Specifies additional flags that the bundler may process. Can be passed multiple times.
* `--force` - If set, skips the application compatibility checks and forces `npm i` to ensure all dependencies are installed.

<% if(isHtml) { %>

### Prerequisites

* [DevEco Studio](https://developer.huawei.com/consumer/en/deveco-studio/) or Huawei's command line tools. Set `DEVECO_HOME` when they aren't in the default folder: on macOS to the app's `Contents`, otherwise to the folder that has `sdk` in it.
* A device with USB debugging turned on, or a running emulator. `hdc list targets` has to list it, `hdc tconn <address>` adds one over the network.
* Devices only install signed apps, see [build harmonyos](build-harmonyos.html).

### Command Limitations

* When no device is connected, the newest emulator created in DevEco Studio's Device Manager is started.

### Related Commands

Command | Description
----------|----------
[build harmonyos](build-harmonyos.html) | Builds the project for HarmonyOS.
[debug harmonyos](debug-harmonyos.html) | Debugs your project on a connected HarmonyOS device or emulator.
[run](run.html) | Runs your project on a connected device or in the native emulator for the selected platform.
<% } %>
