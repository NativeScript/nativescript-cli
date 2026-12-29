<% if (isJekyll) { %>---
title: ns build harmonyos
position: 13
---<% } %>

# ns build harmonyos

### Description

Builds the project for HarmonyOS with DevEco Studio's tools. The output is a `.hap` package in `platforms/harmonyos/build/outputs/debug`. With `--release` it is in `platforms/harmonyos/build/outputs/release`, together with the `.app` package for AppGallery.

### Commands

Usage | Synopsis
---|---
Build for HarmonyOS | `$ ns build harmonyos [--release] [--arch <arm64|x64>] [--env.*]`

### Options

* `--release` - If set, produces a release build and the `.app` package for AppGallery. Otherwise, produces a debug build.
* `--arch` - `arm64`, the default, for devices and the emulator on Apple silicon, or `x64` for DevEco Studio's emulator on Intel and AMD computers.
* `--env.*` - Specifies additional flags that the bundler may process. Can be passed multiple times.
* `--force` - If set, skips the application compatibility checks and forces `npm i` to ensure all dependencies are installed.

<% if(isHtml) { %>

### Prerequisites

* [DevEco Studio](https://developer.huawei.com/consumer/en/deveco-studio/) or Huawei's command line tools. Set `DEVECO_HOME` when they aren't in the default folder: on macOS to the app's `Contents`, otherwise to the folder that has `sdk` in it.

### Signing

Devices only install signed packages. There are two ways to sign them:

* Open `platforms/harmonyos` in DevEco Studio, sign in, and turn on **File > Project Structure > Signing Configs > Automatically generate signature**. Later builds use the same signature, until the platform is removed.
* Put a `signing.json5` into `App_Resources/HarmonyOS`. Its content is an entry of `signingConfigs` in `build-profile.json5`.

### App_Resources/HarmonyOS

Its files are laid over the DevEco Studio project in `platforms/harmonyos`, for example `entry/src/main/module.json5` for permissions. ArkTS files in `entry/src/main/ets` can be loaded from JavaScript. C and C++ code goes to `src`.

### Related Commands

Command | Description
----------|----------
[run harmonyos](run-harmonyos.html) | Runs your project on a connected HarmonyOS device or emulator.
[debug harmonyos](debug-harmonyos.html) | Debugs your project on a connected HarmonyOS device or emulator.
[build](build.html) | Builds the project for the selected target platform.
<% } %>
