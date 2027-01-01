<% if (isJekyll) { %>---
title: ns debug tizen
position: 14
---<% } %>

# ns debug tizen

### Description

Runs your project on a connected Samsung TV, forwards the Chrome DevTools inspector of the app to this machine and prints the DevTools URL.

### Commands

Usage | Synopsis
---|---
Debug on a connected TV | `$ ns debug tizen [--device <Device ID>] [--start] [--timeout <seconds>] [--env.*]`

### Options

* `--device` - Specifies a connected TV. `<Device ID>` is the index or `Device Identifier` as listed by the `$ ns device tizen` command.
* `--start` - Attaches to the already running app instead of starting it.
* `--timeout` - Seconds to wait for the inspector. Defaults to 90.
* `--no-hmr` - Disables Hot Module Replacement (HMR).
* `--env.*` - Specifies additional flags that the bundler may process. Can be passed multiple times.

<% if(isHtml) { %>

### Prerequisites

* A TV that [run tizen](run-tizen.html) works with.

### Command Limitations

* `--debug-brk` is not supported.
* Apps with the QuickJS runtime (`@nativescript/tizen-quickjs`) can't be debugged.

### Related Commands

Command | Description
----------|----------
[run tizen](run-tizen.html) | Runs your project on a connected Samsung TV.
[build tizen](build-tizen.html) | Builds the project for Samsung TVs.
[debug](debug.html) | Debugs your project on a connected device or in a native emulator.
<% } %>
