import * as path from "path";
import { v5 as uuidv5 } from "uuid";

// The last WiX release whose binaries are plain MS-RL; later binaries come under a
// maintenance-fee agreement that the CLI should not accept on its users' behalf.
export const WIX_VERSION = "5.0.2";

export const NSIS_VERSION = "3.13";
export const NSIS_URL = `https://downloads.sourceforge.net/project/nsis/NSIS%203/${NSIS_VERSION}/nsis-${NSIS_VERSION}.zip`;
export const NSIS_SHA256 =
	"ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8";

const TIMESTAMP_URL = "http://timestamp.digicert.com";

/**
 * Imported after the app's csproj (CustomAfterMicrosoftCommonTargets) for an unpackaged build.
 * Without a package, the plugins' WinRT classes are only activatable when the exe's own manifest
 * lists them. Plugins add them to Package.appxmanifest as InProcessServer entries just before
 * Build, after the exe exists, so this runs after Build: the Windows App SDK's own
 * appx-to-app-manifest task turns the entries into activatableClass ones, and mt merges them into
 * the output exe. Merging from the intermediate apphost keeps a rebuild from adding them twice.
 */
export const UNPACKAGED_TARGETS = `<Project>
  <ItemGroup>
    <AppxManifest Remove="@(AppxManifest)" />
  </ItemGroup>
  <Target Name="NSUnpackagedWinRTRegistration"
          AfterTargets="Build"
          Condition="Exists('$(MSBuildProjectDirectory)\\Package.appxmanifest')">
    <PropertyGroup>
      <_NSWinRTManifest>$(IntermediateOutputPath)NativeScript.WinRT.manifest</_NSWinRTManifest>
      <_NSAppExe>$(OutDir)$(AssemblyName).exe</_NSAppExe>
    </PropertyGroup>
    <GenerateAppManifestFromAppx RedirectDlls="false"
                                 MsixContentDir="$(MSBuildProjectDirectory)"
                                 InAppxManifest="$(MSBuildProjectDirectory)\\Package.appxmanifest"
                                 OutAppManifest="$(_NSWinRTManifest)" />
    <Exec Command="&quot;$(ManifestTool)&quot; -nologo -inputresource:&quot;$(AppHostIntermediatePath)&quot;;#1 -manifest &quot;$(_NSWinRTManifest)&quot; -outputresource:&quot;$(_NSAppExe)&quot;;#1" />
  </Target>
</Project>
`;

export function unpackagedBuildArgs(
	outputDir: string,
	targetsPath: string,
): string[] {
	return [
		"--output",
		outputDir,
		"-p:WindowsPackageType=None",
		"-p:WindowsAppSDKSelfContained=true",
		"-p:SelfContained=true",
		`-p:CustomAfterMicrosoftCommonTargets=${targetsPath}`,
	];
}

export interface IInstallerMetadata {
	appId: string;
	productName: string;
	manufacturer: string;
	version: string;
	upgradeCode: string;
	exeName: string;
}

function attribute(xml: string, element: string, name: string): string | null {
	const tag = new RegExp(`<(?:\\w+:)?${element}\\b[^>]*>`, "s").exec(xml);
	const value = tag && new RegExp(`\\s${name}="([^"]*)"`).exec(tag[0]);
	return value ? decodeXml(value[1]) : null;
}

function elementText(
	xml: string,
	parent: string,
	element: string,
): string | null {
	const block = new RegExp(
		`<(?:\\w+:)?${parent}\\b[^>]*>(.*?)</(?:\\w+:)?${parent}>`,
		"s",
	).exec(xml);
	const value =
		block &&
		new RegExp(`<(?:\\w+:)?${element}>([^<]*)</(?:\\w+:)?${element}>`).exec(
			block[1],
		);
	return value ? decodeXml(value[1].trim()) : null;
}

function decodeXml(value: string): string {
	return value
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");
}

// Template placeholders and ms-resource: references mean the value isn't a usable literal.
function literal(value: string | null): string | null {
	if (!value || /^__\w+__$/.test(value) || value.startsWith("ms-resource:")) {
		return null;
	}
	return value;
}

/**
 * MSI ProductVersion is major.minor.build (255.255.65535), the stricter of the two installers. A
 * fourth field is allowed but ignored when deciding whether a version is an upgrade.
 */
export function installerVersion(version: string): string {
	const parts = version.split(".");
	const limits = [255, 255, 65535, 65535];
	const valid =
		parts.length >= 1 &&
		parts.length <= 4 &&
		parts.every((p, i) => /^\d+$/.test(p) && Number(p) <= limits[i]);
	if (!valid) {
		throw new Error(
			`The app version "${version}" can't be an installer version, which must be major.minor.build with major and minor up to 255 and build up to 65535. Set Identity Version in App_Resources/Windows/Package.appxmanifest.`,
		);
	}
	return version;
}

export function upgradeCode(appId: string): string {
	return uuidv5(`nativescript:windows:msi:${appId}`, uuidv5.URL).toUpperCase();
}

/** The name, publisher and version the MSIX would carry, read from the built Package.appxmanifest. */
export function installerMetadata(
	manifestXml: string,
	options: {
		appId: string;
		projectName: string;
		exeName: string;
		upgradeCode?: string | null;
	},
): IInstallerMetadata {
	const productName =
		literal(attribute(manifestXml, "VisualElements", "DisplayName")) ??
		literal(elementText(manifestXml, "Properties", "DisplayName")) ??
		options.projectName;
	const manufacturer =
		literal(elementText(manifestXml, "Properties", "PublisherDisplayName")) ??
		productName;
	const version = installerVersion(
		literal(attribute(manifestXml, "Identity", "Version")) ?? "1.0.0",
	);
	return {
		appId: options.appId,
		productName,
		manufacturer,
		version,
		upgradeCode: options.upgradeCode || upgradeCode(options.appId),
		exeName: options.exeName,
	};
}

export function msiFileName(meta: IInstallerMetadata, arch: string): string {
	return `${meta.exeName}_${meta.version}_${arch}.msi`;
}

export function setupFileName(meta: IInstallerMetadata, arch: string): string {
	return `${meta.exeName}_${meta.version}_${arch}-setup.exe`;
}

function escapeWxs(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/\$/g, "$$$$");
}

/**
 * Installs per user into %LOCALAPPDATA%\Programs without elevation, or per machine into Program
 * Files with ALLUSERS=1. A newer version replaces the installed one and an older one is refused.
 */
export function renderWxs(meta: IInstallerMetadata, sourceDir: string): string {
	const name = escapeWxs(meta.productName);
	const exe = escapeWxs(`${meta.exeName}.exe`);
	const source = escapeWxs(sourceDir.replace(/[\\/]+$/, ""));
	return `<Wix xmlns="http://wixtoolset.org/schemas/v4/wxs">
  <Package Name="${name}" Manufacturer="${escapeWxs(meta.manufacturer)}" Version="${meta.version}"
           UpgradeCode="${meta.upgradeCode}" Scope="perUserOrMachine">
    <MajorUpgrade AllowSameVersionUpgrades="yes" DowngradeErrorMessage="A newer version of [ProductName] is already installed." />
    <MediaTemplate EmbedCab="yes" />
    <Icon Id="AppIcon" SourceFile="${source}\\${exe}" />
    <Property Id="ARPPRODUCTICON" Value="AppIcon" />

    <StandardDirectory Id="ProgramFiles6432Folder">
      <Directory Id="INSTALLFOLDER" Name="${name}">
        <Files Include="${source}\\**" />
      </Directory>
    </StandardDirectory>

    <StandardDirectory Id="ProgramMenuFolder">
      <Component Id="StartMenuShortcut">
        <Shortcut Id="AppShortcut" Name="${name}" Target="[INSTALLFOLDER]${exe}"
                  WorkingDirectory="INSTALLFOLDER" Icon="AppIcon" />
        <RegistryValue Root="HKCU" Key="Software\\NativeScript\\${escapeWxs(meta.appId)}"
                       Name="StartMenuShortcut" Type="integer" Value="1" KeyPath="yes" />
      </Component>
    </StandardDirectory>
  </Package>
</Wix>
`;
}

export function wixToolDir(profileDir: string): string {
	return path.join(profileDir, "windows", "wix", WIX_VERSION);
}

export function nsisToolDir(profileDir: string): string {
	return path.join(profileDir, "windows", "nsis", NSIS_VERSION);
}

export function makensisPath(profileDir: string): string {
	return path.join(
		nsisToolDir(profileDir),
		`nsis-${NSIS_VERSION}`,
		"makensis.exe",
	);
}

/** Downloads the NSIS zip, checks it against the pinned hash and unpacks it. */
export function nsisInstallScript(): string {
	return [
		"$ErrorActionPreference = 'Stop'",
		"$ProgressPreference = 'SilentlyContinue'",
		"[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
		"New-Item -ItemType Directory -Force $env:NS_NSIS_DIR | Out-Null",
		"$zip = Join-Path $env:NS_NSIS_DIR 'nsis.zip'",
		// SourceForge answers browser user agents, PowerShell's included, with an HTML page.
		"Invoke-WebRequest -UseBasicParsing -UserAgent 'nativescript-cli' -Uri $env:NS_NSIS_URL -OutFile $zip",
		"$hash = (Get-FileHash -Algorithm SHA256 $zip).Hash",
		'if ($hash -ne $env:NS_NSIS_SHA256) { Remove-Item $zip; throw "The NSIS download has SHA-256 $hash, expected $env:NS_NSIS_SHA256." }',
		"Expand-Archive -Force $zip $env:NS_NSIS_DIR",
		"Remove-Item $zip",
	].join("\n");
}

export interface IInstalledFile {
	/** Relative to the staged app, backslash separated. */
	path: string;
	size: number;
}

// Text for an NSIS string: $ starts a variable and $\" is an escaped quote.
function esc(value: string): string {
	return value
		.replace(/[\r\n]+/g, " ")
		.replace(/\$/g, "$$$$")
		.replace(/"/g, '$\\"');
}

/**
 * A per-user installer like the MSI's default: %LOCALAPPDATA%\Programs, no elevation, a Start menu
 * shortcut and an Apps & features entry. Installing over an older version runs its uninstaller
 * first; an older version than the installed one is refused. The uninstaller deletes the files it
 * installed one by one, so a folder the user picked keeps anything else in it.
 */
export function renderNsis(
	meta: IInstallerMetadata,
	options: {
		sourceDir: string;
		files: IInstalledFile[];
		outFile: string;
		/** Command that signs the file `%1`, run on the uninstaller as it is written. */
		signUninstaller?: string;
	},
): string {
	const name = esc(meta.productName);
	const exe = esc(`${meta.exeName}.exe`);
	const key = `"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${esc(meta.appId)}"`;
	const productVersion = [...meta.version.split("."), "0", "0", "0"]
		.slice(0, 4)
		.join(".");
	const estimatedKb = Math.ceil(
		options.files.reduce((total, f) => total + f.size, 0) / 1024,
	);
	const dirs = new Set<string>();
	for (const file of options.files) {
		const parts = file.path.split("\\");
		for (let i = 1; i < parts.length; i++) {
			dirs.add(parts.slice(0, i).join("\\"));
		}
	}
	const deepestFirst = [...dirs].sort(
		(a, b) => b.split("\\").length - a.split("\\").length || b.localeCompare(a),
	);
	const source = esc(options.sourceDir.replace(/[\\/]+$/, ""));

	return [
		"Unicode true",
		"ManifestDPIAware true",
		"SetCompressor /SOLID lzma",
		"RequestExecutionLevel user",
		'!include "MUI2.nsh"',
		'!include "LogicLib.nsh"',
		'!include "WordFunc.nsh"',
		"",
		`Name "${name}"`,
		`OutFile "${esc(options.outFile)}"`,
		`InstallDir "$LOCALAPPDATA\\Programs\\${name}"`,
		`InstallDirRegKey HKCU ${key} "InstallLocation"`,
		`VIProductVersion "${productVersion}"`,
		`VIAddVersionKey "ProductName" "${name}"`,
		`VIAddVersionKey "CompanyName" "${esc(meta.manufacturer)}"`,
		`VIAddVersionKey "FileDescription" "${name} Setup"`,
		`VIAddVersionKey "FileVersion" "${meta.version}"`,
		`VIAddVersionKey "ProductVersion" "${meta.version}"`,
		`VIAddVersionKey "LegalCopyright" "© ${esc(meta.manufacturer)}"`,
		`BrandingText "${name} ${meta.version}"`,
		...(options.signUninstaller
			? [`!uninstfinalize '${options.signUninstaller}' = 0`]
			: []),
		"",
		`!define MUI_FINISHPAGE_RUN "$INSTDIR\\${exe}"`,
		"!insertmacro MUI_PAGE_DIRECTORY",
		"!insertmacro MUI_PAGE_INSTFILES",
		"!insertmacro MUI_PAGE_FINISH",
		"!insertmacro MUI_UNPAGE_CONFIRM",
		"!insertmacro MUI_UNPAGE_INSTFILES",
		'!insertmacro MUI_LANGUAGE "English"',
		"",
		"Function .onInit",
		`  ReadRegStr $0 HKCU ${key} "DisplayVersion"`,
		'  ${If} $0 != ""',
		`    \${VersionCompare} $0 "${meta.version}" $1`,
		"    ${If} $1 == 1",
		`      MessageBox MB_ICONSTOP "A newer version of ${name} is already installed." /SD IDOK`,
		"      SetErrorLevel 2",
		"      Quit",
		"    ${EndIf}",
		"  ${EndIf}",
		"FunctionEnd",
		"",
		"Section",
		`  ReadRegStr $0 HKCU ${key} "InstallLocation"`,
		'  ${If} $0 != ""',
		'  ${AndIf} ${FileExists} "$0\\uninstall.exe"',
		`    ExecWait '"$0\\uninstall.exe" /S _?=$0'`,
		'    Delete "$0\\uninstall.exe"',
		'    RMDir "$0"',
		"  ${EndIf}",
		'  SetOutPath "$INSTDIR"',
		`  File /r "${source}\\*"`,
		'  WriteUninstaller "$INSTDIR\\uninstall.exe"',
		`  CreateShortcut "$SMPROGRAMS\\${name}.lnk" "$INSTDIR\\${exe}"`,
		`  WriteRegStr HKCU ${key} "DisplayName" "${name}"`,
		`  WriteRegStr HKCU ${key} "DisplayVersion" "${meta.version}"`,
		`  WriteRegStr HKCU ${key} "Publisher" "${esc(meta.manufacturer)}"`,
		`  WriteRegStr HKCU ${key} "InstallLocation" "$INSTDIR"`,
		`  WriteRegStr HKCU ${key} "DisplayIcon" "$INSTDIR\\${exe}"`,
		`  WriteRegStr HKCU ${key} "UninstallString" '"$INSTDIR\\uninstall.exe"'`,
		`  WriteRegStr HKCU ${key} "QuietUninstallString" '"$INSTDIR\\uninstall.exe" /S'`,
		`  WriteRegDWORD HKCU ${key} "NoModify" 1`,
		`  WriteRegDWORD HKCU ${key} "NoRepair" 1`,
		`  WriteRegDWORD HKCU ${key} "EstimatedSize" ${estimatedKb}`,
		"SectionEnd",
		"",
		'Section "Uninstall"',
		...options.files.map((f) => `  Delete "$INSTDIR\\${esc(f.path)}"`),
		...deepestFirst.map((d) => `  RMDir "$INSTDIR\\${esc(d)}"`),
		'  Delete "$INSTDIR\\uninstall.exe"',
		'  RMDir "$INSTDIR"',
		`  Delete "$SMPROGRAMS\\${name}.lnk"`,
		`  DeleteRegKey HKCU ${key}`,
		"SectionEnd",
		"",
	].join("\n");
}

export interface ISigningOptions {
	certificate?: string;
	certificatePassword?: string;
	certificateThumbprint?: string;
}

/**
 * Authenticode-signs files through PowerShell, which takes the PFX password from the environment
 * rather than the command line. Works for .exe and .msi alike.
 */
export function signScript(): string {
	return [
		"$ErrorActionPreference = 'Stop'",
		"if ($env:NS_SIGN_THUMBPRINT) {",
		"  $cert = @('Cert:\\CurrentUser\\My', 'Cert:\\LocalMachine\\My') | ForEach-Object { Get-Item (Join-Path $_ $env:NS_SIGN_THUMBPRINT) -ErrorAction SilentlyContinue } | Select-Object -First 1",
		'  if (-not $cert) { throw "No certificate with thumbprint $env:NS_SIGN_THUMBPRINT in the CurrentUser or LocalMachine My store." }',
		"} else {",
		"  $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($env:NS_SIGN_PFX, $env:NS_SIGN_PASSWORD)",
		"}",
		"foreach ($file in $env:NS_SIGN_FILES.Split('|')) {",
		`  $sig = Set-AuthenticodeSignature -FilePath $file -Certificate $cert -HashAlgorithm SHA256 -TimestampServer '${TIMESTAMP_URL}'`,
		// An untrusted chain (a test certificate) reports UnknownError yet still signs.
		'  if (-not $sig.SignerCertificate) { throw "Signing $file failed: $($sig.StatusMessage)" }',
		"}",
	].join("\n");
}

/**
 * A batch file that signs the file passed as its argument, for NSIS to run on the uninstaller as
 * it writes it. The encoded command is too long for an NSIS command string.
 */
export function signCommandFile(): string {
	return [
		"@echo off",
		'set "NS_SIGN_FILES=%~1"',
		`powershell.exe -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand ${encodePowerShell(signScript())}`,
		"",
	].join("\r\n");
}

export function encodePowerShell(script: string): string {
	return Buffer.from(script, "utf16le").toString("base64");
}

export function signEnv(
	files: string[],
	signing: ISigningOptions,
	projectDir: string,
): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		NS_SIGN_FILES: files.join("|"),
	};
	if (signing.certificateThumbprint) {
		env.NS_SIGN_THUMBPRINT = signing.certificateThumbprint;
	} else {
		env.NS_SIGN_PFX = path.isAbsolute(signing.certificate)
			? signing.certificate
			: path.join(projectDir, signing.certificate);
		env.NS_SIGN_PASSWORD = signing.certificatePassword ?? "";
	}
	return env;
}
