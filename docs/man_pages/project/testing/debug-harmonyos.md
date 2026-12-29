<% if (isJekyll) { %>---
title: ns debug harmonyos
position: 13
---<% } %>

# ns debug harmonyos

### Description

Runs your project on a connected HarmonyOS device or emulator, forwards the Chrome DevTools inspector of the app to this machine (port 9229 or the next free one, or `$NS_HARMONYOS_INSPECTOR_PORT`) and prints the DevTools URL.

### Commands

Usage | Synopsis
---|---
Debug on a connected device | `$ ns debug harmonyos [--device <Device ID>] [--start] [--timeout <seconds>] [--env.*]`

### Options

* `--device` - Specifies a connected device or emulator. `<Device ID>` is the index or `Device Identifier` as listed by the `$ ns device harmonyos` command.
* `--start` - Attaches to the already running app instead of starting it.
* `--timeout` - Seconds to wait for the inspector. Defaults to 90.
* `--no-hmr` - Disables Hot Module Replacement (HMR).
* `--env.*` - Specifies additional flags that the bundler may process. Can be passed multiple times.

<% if(isHtml) { %>

### Prerequisites

* [DevEco Studio](https://developer.huawei.com/consumer/en/deveco-studio/) or Huawei's command line tools. Set `DEVECO_HOME` when they aren't in the default folder: on macOS to the app's `Contents`, otherwise to the folder that has `sdk` in it.
* A device with USB debugging turned on, or a running emulator. `hdc list targets` has to list it, `hdc tconn <address>` adds one over the network.
* Devices only install signed apps, see [build harmonyos](build-harmonyos.html).

### Command Limitations

* `--debug-brk` is not supported.
* Apps with the QuickJS runtime (`@nativescript/harmonyos-quickjs`) can't be debugged.

### Related Commands

Command | Description
----------|----------
[run harmonyos](run-harmonyos.html) | Runs your project on a connected HarmonyOS device or emulator.
[build harmonyos](build-harmonyos.html) | Builds the project for HarmonyOS.
[debug](debug.html) | Debugs your project on a connected device or in a native emulator.
<% } %>
