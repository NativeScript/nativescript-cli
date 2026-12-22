<% if (isJekyll) { %>---
title: ns test ios
position: 22
---<% } %>

# ns test ios

### Description

Runs the tests in your project on connected iOS devices or the iOS Simulator.<% if(isConsole && isMacOS) { %> Your project must already be configured for unit testing by running `$ ns test init`.<% } %>

<% if(isConsole && (isLinux || isWindows)) { %>WARNING: You can run this command only on macOS systems. To view the complete help for this command, run `$ ns help test ios`<% } %> 

### Commands

Usage | Synopsis
------|-------
Run tests on all connected devices | `$ ns test ios [--watch] [--debug-brk]`
Run tests on a selected device | `$ ns test ios --device <Device ID> [--watch] [--debug-brk]`
Run tests in the iOS Simulator | `$ ns test ios --emulator [--watch] [--debug-brk]`

<% if((isConsole && isMacOS) || isHtml) { %>

### Options

* `--watch` - Enabled by default; when you save changes to the project, changes are automatically synchronized to the connected device and tests are re-ran. Pass `--no-watch` to run the tests once. Defaults to disabled in CI environments (when the `CI` or `JENKINS_HOME` environment variable is set).
* `--device` - Specifies the serial number or the index of the connected device on which you want to run tests. To list all connected devices, grouped by platform, run `$ ns device`. You cannot set `--device` and `--emulator` simultaneously. `<Device ID>` is the device index or identifier as listed by the `$ ns device` command.
* `--emulator` - Runs tests on the iOS Simulator. You cannot set `--device` and `--emulator` simultaneously.
* `--debug-brk` - Runs the tests under the debugger. The debugger will break just before your tests are executed, so you have a chance to place breakpoints.
* `--log <Level>` - Sets how much of the application output is printed. By default only its JavaScript output is shown. `debug` and above add everything else the app logs, like Xcode's console - its native code and the system frameworks it uses, and its standard output and error, such as `print()` output, labeled `stdout:` and `stderr:`. Standard output and error are only forwarded in debug builds, and standard error only on physical devices; in the simulator, `NSLog` output reaches the log without it. `trace` and `all` add debug level entries as well. `--log` also sets the verbosity of the CLI's own output, so each of these levels prints the CLI's diagnostic messages too.
* `--force` - If set, skips the application compatibility checks and forces `npm i` to ensure all dependencies are installed. Otherwise, the command will check the application compatibility with the current CLI version and could fail requiring `ns migrate`.

<% } %>

<% if(isHtml) { %>

### Prerequisites

* Verify that [you have configured your project for unit testing](test-init.html).
* Verify that [you have stored your unit tests in `app` &#8594; `tests`](http://docs.nativescript.org/testing).
* Verify that [you have configured your system and devices properly](http://docs.nativescript.org/testing).

### Related Commands

Command | Description
--------|------------
[test init](test-init.html) | Configures your project for unit testing with a selected framework.
[test android](test-android.html) | Runs the tests in your project on Android devices or native emulators.
[test visionos](test-visionos.html) | Runs the tests in your project in the visionOS Simulator or on Apple Vision Pro devices.
[test tvos](test-tvos.html) | Runs the tests in your project in the tvOS Simulator or on Apple TV devices.
<% } %>
