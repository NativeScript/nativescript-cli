<% if (isJekyll) { %>---
title: ns typings
position: 25
---<% } %>

# ns typings

### Description

Generates TypeScript typings for native APIs into `typings/<platform>` in the project.

Without arguments, the command builds the project and the runtime writes typings for everything the app compiles against: the platform SDK and every native dependency. On Android, `--jar`, `--aar` or Gradle dependencies limit the typings to those libraries instead.

With an Android runtime that supports it (9.2 and later), the typings come in two forms: `ns:native` modules (`ns!<library>.d.ts`) and globals over them (`global!<library>.d.ts`). Reference `typings/android/android.d.ts` from the project to use both.

### Commands

Usage | Synopsis
---|---
Generate Android typings for the project | `$ ns typings android [--copy-to <Path>]`
Generate Android typings for libraries | `$ ns typings android [<Group:Artifact>...] [--jar <Jar>...] [--aar <Aar>...] [--copy-to <Path>]`
Generate iOS typings for the project | `$ ns typings ios [--copy-to <Path>]`

### Options

* `--jar` - Path to a .jar file to generate typings for. Repeat it, or list several paths after it, for more than one. (Android only)
* `--aar` - Path to an .aar file to generate typings for. Repeat it, or list several paths after it, for more than one. (Android only)
* `--filter` - Regex to filter typings (Currently unsupported) (iOS only)
* `--copy-to` - Copy generated typings to the specified folder

Each `<Group:Artifact>` argument is a Gradle dependency, such as `com.google.code.gson:gson`, whose .jar and .aar files are picked from the Gradle cache. You select the versions to use from a list. Put these before `--jar` and `--aar`, which take every path that follows them. (Android only)

<% if((isConsole && isMacOS) || isHtml) { %>### Arguments
`<Platform>` is the target mobile platform for which you want to generate typings. You can set the following target platforms:
 * `android` - Generate typings for android.
 * `ios` - Generate typings for iOS.



### Related Commands

Command | Description
----------|----------
[appstore](../../publishing/appstore.html) | Lists applications registered in iTunes Connect.
[appstore upload](../../publishing/appstore-upload.html) | Uploads project to iTunes Connect.
[build android](build-android.html) | Builds the project for Android and produces an APK that you can manually deploy on device or in the native emulator.
[build ios](build-ios.html) | Builds the project for iOS and produces an APP or IPA that you can manually deploy in the iOS Simulator or on device, respectively.
[build tvos](build-tvos.html) | Builds the project for tvOS and produces an APP or IPA that you can manually deploy in the tvOS Simulator or on Apple TV, respectively.
[build](build.html) | Builds the project for the selected target platform and produces an application package that you can manually deploy on device or in the native emulator.
[debug android](debug-android.html) | Debugs your project on a connected Android device or in a native emulator.
[debug ios](debug-ios.html) | Debugs your project on a connected iOS device or in a native emulator.
[debug](debug.html) | Debugs your project on a connected device or in a native emulator.
[deploy](deploy.html) | Builds and deploys the project to a connected physical or virtual device.
[run android](run-android.html) | Runs your project on a connected Android device or in a native Android emulator, if configured.
[run ios](run-ios.html) | Runs your project on a connected iOS device or in the iOS Simulator, if configured.
[run tvos](run-tvos.html) | Runs your project on a connected Apple TV or in the tvOS Simulator.
[test init](test-init.html) | Configures your project for unit testing with a selected framework.
[test android](test-android.html) | Runs the tests in your project on Android devices or native emulators.
[test ios](test-ios.html) | Runs the tests in your project on iOS devices or the iOS Simulator.
[test tvos](test-tvos.html) | Runs the tests in your project in the tvOS Simulator or on Apple TV devices.
<% } %>
