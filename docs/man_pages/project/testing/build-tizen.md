<% if (isJekyll) { %>---
title: ns build tizen
position: 14
---<% } %>

# ns build tizen

### Description

Builds the project for Samsung TVs. The output is a signed `.tpk` package in `platforms/tizen/build/outputs/debug`, or in `platforms/tizen/build/outputs/release` with `--release`.

### Commands

Usage | Synopsis
---|---
Build for Samsung TVs | `$ ns build tizen [--release] [--env.*]`

### Options

* `--release` - If set, produces a release build. Otherwise, produces a debug build, which this computer can change and debug while it runs.
* `--env.*` - Specifies additional flags that the bundler may process. Can be passed multiple times.
* `--force` - If set, skips the application compatibility checks and forces `npm i` to ensure all dependencies are installed.

<% if(isHtml) { %>

### Prerequisites

* [Tizen Studio](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/installing-tv-sdk.html). Set `TIZEN_STUDIO` to its folder when it isn't in the default one.

### Signing

TVs only install signed packages, and only when the certificate lists the TV. Make a Samsung certificate profile in Tizen Studio's Certificate Manager while the TV is connected. CLI signs with the active profile, or with the one `tizen.certificateProfile` names in `nativescript.config`.

### App id

`tizen.id` in `nativescript.config` is the package's id, which is the app's `id` by default. It can have letters, digits, underscores and dashes, in parts separated by dots.

### App_Resources/Tizen

Its files are laid over the app's package. Plugins have the same folders in `platforms/tizen`.

* `tizen-manifest.xml` - Privileges and features. CLI fills in `__PACKAGE__` and `__NAME__`.
* `shared/res/icon.png` - The app's icon.
* `lib/*.so` and `bin/*.dll` - Native libraries for 32-bit ARM and .NET assemblies of the app.

### Related Commands

Command | Description
----------|----------
[run tizen](run-tizen.html) | Runs your project on a connected Samsung TV.
[debug tizen](debug-tizen.html) | Debugs your project on a connected Samsung TV.
[build](build.html) | Builds the project for the selected target platform.
<% } %>
