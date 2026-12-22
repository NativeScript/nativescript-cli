<% if (isJekyll) { %>---
title: ns live
position: 2
---<% } %>

# ns live

### Description

Creates a project on preview.nativescript.org, opens its browser IDE and runs it live: on your phone through NativeScript Preview, or on this Mac, Windows PC or Linux desktop. Edits from the IDE or its AI agent hot-reload the app. Run the command again in the same folder to reopen the project.

The project's keys are saved to `.ns-edge.json` in the current folder, or the `--path` folder: keep it private and out of git. Without a create token the project is free: a few hosted agent turns a day, no backend, deleted after 30 days unused.

`ns live` runs `npx @nativescript/edge-cli@latest live`. `npx nativescript live` and `npx @nativescript/edge-cli live` do the same without the NativeScript CLI installed. For the live CLI's full help, run `ns live help` or `npx @nativescript/edge-cli --help`.

### Commands

Usage | Synopsis
---|---
Creates a phone project and prints a QR code for NativeScript Preview | `ns live`
Creates a phone project with a framework: `--ng`, `--react`, `--vue`, `--svelte` or `--solid` | `ns live --react`
Creates a desktop project and runs it here, streamed into the IDE | `ns live --desktop`
Creates an Electron project and runs it on this Mac or Windows PC | `ns live --electron`
Creates an Expo Desktop project and runs it on this Mac or Windows x64 PC | `ns live --expo`
Starts from a copy of a shared project | `ns live --from <sample>`
Lists the samples `--from` can start from | `ns live samples [<words>] [--tag <tag>]`
Submits this folder's project to the samples | `ns live submit <name> [--title <t>] [--description <d>] [--tags <t,t>]`
Shows where the submission stands, or withdraws it | `ns live submit [--withdraw]`
Uploads this folder's project files in one transaction | `ns live push`
Pushes, then streams every save to the project | `ns live watch`
Downloads the project's files, plus what a local `ns run` needs | `ns live pull`
Prints the pairing QR code again | `ns live qr`
Creates a project on a server without opening the IDE | `ns live create --server <url> [--token <t>]`
Prints the live CLI's full help | `ns live help`

A word right after `live` is the live CLI's command: `ns live samples` runs `npx @nativescript/edge-cli@latest samples`. Without one, the flags go to `live`.

### Options

* `--ng`, `--react`, `--vue`, `--svelte`, `--solid` - Picks the framework of a phone project. Without one, it's plain TypeScript with XML views.
* `--desktop` - Runs the app on this Mac, Windows PC or Linux desktop, with that OS's own controls. `--mac`, `--windows` and `--linux` are the same.
* `--electron` - Runs an Electron app on this Mac or Windows PC.
* `--expo` - Runs an Expo Desktop app on this Mac or Windows x64 PC.
* `--from <sample>` - Starts from a copy of a shared project: a sample's name, its link or its id.
* `--new` - Creates another project instead of reopening this folder's. A flag for a different kind of project than the folder's asks for it.
* `--no-open` - Doesn't open the IDE in the browser.
* `--allow-eval` - With `--desktop`, `--electron`, `--expo` or `--nitroui`, lets the project's agent run code on this computer. `--exact`, `--one` and `--nsh` allow it unless you add `--no-allow-eval`.
* `--token <token>` - A create token for a full project (also read from `NS_EDGE_CREATE_TOKEN`).
* `--server <url>` - Another ns-edge server than preview.nativescript.org (also read from `NS_EDGE_SERVER`).
* `--path <directory>` - Runs in that folder instead of the current one.

Alpha hosts, on an Apple Silicon Mac: `--nitroui` (NitroUI, with `--sim` for the iOS Simulator), `--exact` (Exact, macOS 26 or later), `--one` (One in the iOS Simulator with Xcode 27, or `--target macos` on macOS 27) and `--nsh` (Native Shell).

### Prerequisites

* Node.js 22.15 or later.
* To run the app on this computer: an Apple Silicon Mac with macOS 14.4 or later, a Windows 10 (1903 or later) or Windows 11 PC, or a Linux desktop with GTK 4. `--electron` runs on the Mac and Windows, `--expo` on the Mac and Windows x64.
* For a phone project: NativeScript Preview on the phone.
