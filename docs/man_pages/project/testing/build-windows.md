<% if (isJekyll) { %>---
title: ns build windows
position: 4
---<% } %>

# ns build windows

### Description

Builds the project for Windows. A debug build produces the app layout in `platforms/windows/<Project Name>/bin`, which `$ ns run windows` registers on the local machine (this requires Developer Mode). A release build produces an MSIX package (`.msix`, `.msixbundle` or `.msixupload`) in `platforms/windows/<Project Name>/AppPackages` that you can sideload on Windows 10/11 machines or submit to the Microsoft Store. A release build with `--msi` or `--nsis` produces an installer (`.msi` or `-setup.exe`) in `platforms/windows/<Project Name>/Installers` instead.

<% if(isConsole && (isLinux || isMacOS)) { %>WARNING: You can run this command only on Windows systems. To view the complete help for this command, run `$ ns help build windows`<% } %>
<% if((isConsole && isWindows) || isHtml) { %>
### Commands

Usage | Synopsis
---|---
General | `$ ns build windows [--release [--certificate <File Path> --certificate-password <Password>] [--certificate-thumbprint <Thumbprint>] [--store-upload] [--msix-bundle] [--msi] [--nsis]] [--arch <Architecture>] [--copy-to <File Path>] [--env.*]`

### Options

* `--release` - If set, produces a release build and packages it as an MSIX. By default this produces a sideloadable `.msix` (sign it with the `--certificate*` options); pass `--store-upload` to produce a `.msixupload` bundle for the Microsoft Store instead. Without `--release`, produces a debug build (not an MSIX package) that includes the Chrome DevTools inspector.
* `--certificate` - Specifies the file path to the code-signing certificate (`.pfx`) used to sign the release MSIX. Path is resolved relative to the project directory if not absolute. Used together with `--release`.
* `--certificate-password` - Provides the password for the certificate specified with `--certificate`.
* `--certificate-thumbprint` - Signs the release MSIX using an already-installed certificate identified by its thumbprint, instead of a `.pfx` file. Used together with `--release`. Takes precedence over `--certificate`.
* `--store-upload` - When set with `--release`, produces an unsigned `.msixupload` bundle for submission to the Microsoft Store (the Store re-signs it). No local certificate is required.
* `--msix-bundle` (or `--msixbundle`) - When set with `--release`, produces an MSIX bundle (`.msixbundle`). Implied by `--store-upload`.
* `--msi` - When set with `--release`, produces an `.msi` installer instead of an MSIX package. The app is built unpackaged and self-contained, with its own copy of .NET and the Windows App SDK, so it runs on machines without either installed. The installer installs per user into `%LOCALAPPDATA%\Programs` without administrator rights, or per machine into Program Files when run with `msiexec /i <file> ALLUSERS=1`. It adds a Start menu shortcut and an Apps & features entry, and a newer version replaces the installed one. The `--certificate*` options sign both the app and the installer. The name, publisher and version come from `Package.appxmanifest`; set `windows.upgradeCode` (a GUID) in `nativescript.config` to keep upgrades working if the app id changes. The first `--msi` build installs the WiX Toolset 5 into the CLI's profile folder.
* `--nsis` - When set with `--release`, produces a `-setup.exe` installer built with NSIS from the same unpackaged, self-contained app as `--msi`; pass both to get both. It installs per user into `%LOCALAPPDATA%\Programs` without administrator rights, adds a Start menu shortcut and an Apps & features entry, replaces an older installed version and refuses an older one, and uninstalls only the files it installed. The `--certificate*` options sign the app, the installer and its uninstaller. The first `--nsis` build downloads NSIS into the CLI's profile folder and checks it against a pinned hash.
* `--arch` - Sets the target architecture for the build (for example `x64`, `arm64`). Defaults to `x64`.
* `--copy-to` - Specifies the file path where the built package will be copied. If it points to a non-existent directory path, it will be created. If the specified value is an existing directory, the original file name will be used.
* `--env.*` - Specifies additional flags that the bundler may process. Can be passed multiple times. Supported additional flags:
    *   `--env.aot` - creates Ahead-Of-Time build (Angular only).
    *   `--env.uglify` - provides basic obfuscation and smaller app size.
    *   `--env.report` - creates a Webpack report inside a `report` folder in the root folder.
    *   `--env.sourceMap` - creates inline source maps.
* `--force` - If set, skips the application compatibility checks and forces `npm i` to ensure all dependencies are installed.

<% } %>

<% if(isHtml) { %>

### Prerequisites

* Windows 10 version 1809 (build 17763) or later.
* [.NET 10 SDK](https://dotnet.microsoft.com/download) or later. The CLI builds the project with `dotnet build`, Visual Studio is not required.

### Command Limitations

* You can run `$ ns build windows` only on Windows systems.
* A `--release` build without `--store-upload`, `--certificate` or `--certificate-thumbprint` produces an unsigned `.msix` that cannot be installed until it is signed.
* An unsigned `.msi` or `-setup.exe` installs, but Windows warns that its publisher is unknown.
* `--msi` and `--nsis` cannot be combined with `--store-upload` or `--msix-bundle`. Without package identity, the app cannot use `ms-appx:///` URIs or other APIs that require a package.

### Related Commands

Command | Description
----------|----------
[build android](build-android.html) | Builds the project for Android and produces an APK.
[build ios](build-ios.html) | Builds the project for iOS and produces an APP or IPA.
[build](build.html) | Builds the project for the selected target platform.
[debug windows](debug-windows.html) | Debugs your project on the local Windows machine.
[run windows](run-windows.html) | Runs your project on the local Windows machine.
[run android](run-android.html) | Runs your project on a connected Android device or in a native Android emulator, if configured.
[run ios](run-ios.html) | Runs your project on a connected iOS device or in the iOS Simulator, if configured.
[run](run.html) | Runs your project on a connected device or in the native emulator for the selected platform.
<% } %>
