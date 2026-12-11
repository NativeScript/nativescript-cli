<% if (isJekyll) { %>---
title: ns build tvos
position: 3
---<% } %>

# ns build tvos

### Description

Builds the project for tvOS and produces an `APP` or `IPA` that you can manually deploy in the tvOS Simulator or on an Apple TV.

<% if(isConsole && (isWindows || isLinux)) { %>WARNING: You can run this command only on macOS systems. To view the complete help for this command, run `$ ns help build tvos`<% } %>
<% if((isConsole && isMacOS) || isHtml) { %>
<% if(isHtml) { %>> <% } %>IMPORTANT: Before building for an Apple TV, verify that you have configured a valid pair of certificate and provisioning profile on your macOS system. <% if(isHtml) { %>For more information, see the [Code Signing](https://developer.apple.com/support/code-signing/) and [Maintain Signing Assets](https://help.apple.com/xcode/mac/current/#/dev3a05256b8) sections from the Apple Developer documentation.<% } %>

### Commands

Usage | Synopsis
---|---
General | `$ ns build tvos [--for-device] [--release] [--copy-to <File Path>] [--provision [<UUID/name>]] [--env.*]]`

### Options

* `--release` - If set, produces a release build. Otherwise, produces a debug build.
* `--for-device` - If set, produces an application package that you can deploy on an Apple TV. Otherwise, produces a build that you can run only in the tvOS Simulator.
* `--copy-to` - Specifies the file path where the built `.ipa` will be copied. If it points to a non-existent directory path, it will be created. If the specified value is existing directory, the original file name will be used.
* `--team-id` - If used without parameter, lists all team names and ids. If used with team name or id, it will switch to automatic signing mode and configure the .xcodeproj file of your app. This team id will be further used for codesigning the app.
* `--provision` - If used without parameter, lists all eligible provisioning profiles. If used with UUID or name of your provisioning profile, it will switch to manual signing mode and configure the .xcodeproj file of your app. This provisioning profile will be further used for codesigning the app.
* `--env.*` - Specifies additional flags that the bundler may process. Can be passed multiple times.
* `--force` - If set, skips the application compatibility checks and forces `npm i` to ensure all dependencies are installed. Otherwise, the command will check the application compatibility with the current CLI version and could fail requiring `ns migrate`.
* `--path <Directory>` - Specifies the directory that contains the project. If not set, the project is searched for in the current directory and all directories above it.

The build reads its Info.plist and build.xcconfig from `App_Resources/tvOS`, which is created with defaults when the project has none.

<% } %>

<% if(isHtml) { %>

### Command Limitations

* You can run the `$ ns build tvos` command only on macOS systems.

### Related Commands

Command | Description
----------|----------
[build ios](build-ios.html) | Builds the project for iOS and produces an APP or IPA that you can manually deploy in the iOS Simulator or on device, respectively.
[build](build.html) | Builds the project for the selected target platform and produces an application package that you can manually deploy on device or in the native emulator.
[run tvos](run-tvos.html) | Runs your project on a connected Apple TV or in the tvOS Simulator.
[test tvos](test-tvos.html) | Runs the tests in your project in the tvOS Simulator or on Apple TV devices.
<% } %>
