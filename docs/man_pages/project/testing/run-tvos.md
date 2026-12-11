<% if (isJekyll) { %>---
title: ns run tvos
position: 13
---<% } %>

# ns run tvos

### Description

Runs your project on a connected Apple TV or in the tvOS Simulator. This is shorthand for prepare, build and deploy. While your app is running, prints the output from the application in the console and watches for changes in your code. Once a change is detected, it synchronizes the change with all selected devices and restarts/refreshes the application.

<% if(isConsole && (isWindows || isLinux)) { %>WARNING: You can run this command only on macOS systems. To view the complete help for this command, run `$ ns help run tvos`<% } %>
<% if((isConsole && isMacOS) || isHtml) { %>
<% if(isHtml) { %>> <% } %>IMPORTANT: Before building for an Apple TV, verify that you have configured a valid pair of certificate and provisioning profile on your macOS system. <% if(isHtml) { %>For more information, see the [Code Signing](https://developer.apple.com/support/code-signing/) and [Maintain Signing Assets](https://help.apple.com/xcode/mac/current/#/dev3a05256b8) sections from the Apple Developer documentation.<% } %>

### Commands

Usage | Synopsis
---|---
Run in the tvOS Simulator | `$ ns run tvos [--release] [--justlaunch] [--env.*]]`
Run on a selected simulator or Apple TV | `$ ns run tvos --device <Device ID> [--release] [--env.*]]`
Start a simulator and run the app inside it | `$ ns run tvos --emulator [--release] [--env.*]]`

### Options

* `--device` - Specifies the simulator or Apple TV to run the app on. `<Device ID>` is the index or `Device Identifier` of the target as listed by the `$ ns device tvos --available-devices` command. An Apple TV paired with Xcode over the network can also be selected by its CoreDevice identifier or name, as listed by `xcrun devicectl list devices`. On such a device, every change triggers a full rebuild and reinstall; application output is not printed, and HMR and debugger attachment are not available.
* `--emulator` - If set, runs the app in the tvOS Simulator. It will start a simulator if none is already running.
* `--justlaunch` - If set, does not print the application output in the console.
* `--clean` - If set, forces the complete rebuild of the native application.
* `--no-watch` - If set, changes in your code will not be reflected during the execution of this command.
* `--release` - If set, produces a release build by running webpack in production mode and native build in release mode. Otherwise, produces a debug build.
* `--no-hmr` - Disables Hot Module Replacement (HMR). In this case, when a change in the code is applied, CLI will transfer the modified files and restart the application.
* `--env.*` - Specifies additional flags that the bundler may process. Can be passed multiple times.
* `--force` - If set, skips the application compatibility checks and forces `npm i` to ensure all dependencies are installed. Otherwise, the command will check the application compatibility with the current CLI version and could fail requiring `ns migrate`.

<% } %>
<% if(isHtml) { %>

### Command Limitations

* You can run `$ ns run tvos` only on macOS systems.
* You cannot use `--device` and `--emulator` simultaneously.

### Related Commands

Command | Description
----------|----------
[build tvos](build-tvos.html) | Builds the project for tvOS and produces an APP or IPA that you can manually deploy in the tvOS Simulator or on Apple TV, respectively.
[run ios](run-ios.html) | Runs your project on a connected iOS device or in the iOS Simulator, if configured.
[run](run.html) | Runs your project on a connected device or in the native emulator for the selected platform.
[test tvos](test-tvos.html) | Runs the tests in your project in the tvOS Simulator or on Apple TV devices.
<% } %>
