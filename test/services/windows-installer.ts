import * as path from "path";
import { assert } from "chai";
import {
	msiFileName,
	renderNsis,
	setupFileName,
	signCommandFile,
	installerMetadata,
	installerVersion,
	renderWxs,
	signEnv,
	unpackagedBuildArgs,
	upgradeCode,
} from "../../lib/services/windows-installer";

const manifest = (
	identity: string,
	properties: string,
	visual: string,
) => `<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
         xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10">
  <Identity Name="org.example.app" Publisher="CN=Example" ${identity} />
  <Properties>${properties}<Logo>Assets\\StoreLogo.png</Logo></Properties>
  <Applications>
    <Application Id="App" Executable="App.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements ${visual} Description="An app" Square150x150Logo="a.png" Square44x44Logo="b.png" BackgroundColor="transparent" />
    </Application>
  </Applications>
</Package>`;

const options = {
	appId: "org.example.app",
	projectName: "ExampleApp",
	exeName: "ExampleApp",
};

describe("Windows installers", () => {
	describe("installerMetadata", () => {
		it("takes the name, publisher and version the MSIX would carry", () => {
			const meta = installerMetadata(
				manifest(
					'Version="2.3.4.0"',
					"<DisplayName>Package Name</DisplayName><PublisherDisplayName>Example &amp; Co</PublisherDisplayName>",
					'DisplayName="Example App"',
				),
				options,
			);
			assert.equal(meta.productName, "Example App");
			assert.equal(meta.manufacturer, "Example & Co");
			assert.equal(meta.version, "2.3.4.0");
			assert.equal(meta.upgradeCode, upgradeCode("org.example.app"));
		});

		it("skips template placeholders and resource references", () => {
			const meta = installerMetadata(
				manifest(
					'Version="1.0.0.0"',
					"<DisplayName>ms-resource:AppName</DisplayName><PublisherDisplayName>__PUBLISHER__</PublisherDisplayName>",
					'DisplayName="__PROJECT_NAME__"',
				),
				options,
			);
			assert.equal(meta.productName, "ExampleApp");
			assert.equal(meta.manufacturer, "ExampleApp");
		});

		it("keeps a configured upgrade code", () => {
			const code = "11111111-2222-3333-4444-555555555555";
			const meta = installerMetadata(
				manifest('Version="1.0.0.0"', "", 'DisplayName="App"'),
				{ ...options, upgradeCode: code },
			);
			assert.equal(meta.upgradeCode, code);
		});
	});

	describe("installerVersion", () => {
		it("accepts versions within the MSI limits", () => {
			assert.equal(installerVersion("255.255.65535"), "255.255.65535");
			assert.equal(installerVersion("1.2.3.4"), "1.2.3.4");
		});

		it("rejects versions an MSI can't carry", () => {
			assert.throws(() => installerVersion("256.0.0"), /installer version/);
			assert.throws(() => installerVersion("1.0.70000"), /installer version/);
			assert.throws(() => installerVersion("1.0.0-beta"), /installer version/);
			assert.throws(() => installerVersion("1.2.3.4.5"), /installer version/);
		});
	});

	describe("upgradeCode", () => {
		it("is stable per app id, so new versions upgrade the installed one", () => {
			assert.equal(
				upgradeCode("org.example.app"),
				upgradeCode("org.example.app"),
			);
			assert.notEqual(
				upgradeCode("org.example.app"),
				upgradeCode("org.example.other"),
			);
			assert.match(
				upgradeCode("org.example.app"),
				/^[0-9A-F]{8}-[0-9A-F]{4}-5[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/,
			);
		});
	});

	describe("renderWxs", () => {
		const meta = {
			appId: "org.example.app",
			productName: "Tom & Jerry",
			manufacturer: "Acme <Ltd>",
			version: "1.2.3",
			upgradeCode: "11111111-2222-3333-4444-555555555555",
			exeName: "TomJerry",
		};

		it("installs per user unless ALLUSERS=1, and upgrades in place", () => {
			const wxs = renderWxs(meta, "C:\\build\\out\\");
			assert.include(wxs, 'Scope="perUserOrMachine"');
			assert.include(wxs, '<MajorUpgrade AllowSameVersionUpgrades="yes"');
			assert.include(wxs, 'UpgradeCode="11111111-2222-3333-4444-555555555555"');
			assert.include(wxs, '<Files Include="C:\\build\\out\\**" />');
			assert.include(wxs, 'Target="[INSTALLFOLDER]TomJerry.exe"');
		});

		it("escapes XML and preprocessor syntax", () => {
			const wxs = renderWxs(meta, "C:\\a$(b)\\out");
			assert.include(wxs, 'Name="Tom &amp; Jerry"');
			assert.include(wxs, 'Manufacturer="Acme &lt;Ltd&gt;"');
			assert.include(wxs, "C:\\a$$(b)\\out\\**");
		});
	});

	it("names the installer like the MSIX packages", () => {
		assert.equal(
			msiFileName(
				{
					appId: "a",
					productName: "A",
					manufacturer: "A",
					version: "1.2.3",
					upgradeCode: "",
					exeName: "App",
				},
				"arm64",
			),
			"App_1.2.3_arm64.msi",
		);
	});

	it("builds unpackaged and self-contained", () => {
		const args = unpackagedBuildArgs("C:\\out", "C:\\t.targets");
		assert.includeMembers(args, [
			"-p:WindowsPackageType=None",
			"-p:WindowsAppSDKSelfContained=true",
			"-p:SelfContained=true",
			"-p:CustomAfterMicrosoftCommonTargets=C:\\t.targets",
		]);
		assert.equal(args[args.indexOf("--output") + 1], "C:\\out");
	});

	describe("signEnv", () => {
		it("passes the PFX password through the environment", () => {
			const env = signEnv(
				["a.exe", "b.msi"],
				{ certificate: "certs/app.pfx", certificatePassword: "secret" },
				path.join("/", "proj"),
			);
			assert.equal(env.NS_SIGN_FILES, "a.exe|b.msi");
			assert.equal(env.NS_SIGN_PFX, path.join("/", "proj", "certs", "app.pfx"));
			assert.equal(env.NS_SIGN_PASSWORD, "secret");
			assert.isUndefined(env.NS_SIGN_THUMBPRINT);
		});

		it("prefers a thumbprint from the certificate store", () => {
			const env = signEnv(
				["a.exe"],
				{ certificate: "app.pfx", certificateThumbprint: "ABC123" },
				"/proj",
			);
			assert.equal(env.NS_SIGN_THUMBPRINT, "ABC123");
			assert.isUndefined(env.NS_SIGN_PFX);
		});
	});

	describe("renderNsis", () => {
		const meta = {
			appId: "org.example.app",
			productName: 'Tom & "Jerry" $1',
			manufacturer: "Acme",
			version: "1.2.3",
			upgradeCode: "",
			exeName: "TomJerry",
		};
		const files = [
			{ path: "TomJerry.exe", size: 2048 },
			{ path: "app\\bundle.js", size: 1024 },
			{ path: "app\\assets\\a.png", size: 1 },
		];
		const nsi = renderNsis(meta, {
			sourceDir: "C:\\out\\x64\\",
			files,
			outFile: "C:\\Installers\\TomJerry_1.2.3_x64-setup.exe",
		});

		it("installs per user and registers an uninstaller", () => {
			assert.include(nsi, "RequestExecutionLevel user");
			assert.include(
				nsi,
				'InstallDir "$LOCALAPPDATA\\Programs\\Tom & $\\"Jerry$\\" $$1"',
			);
			assert.include(nsi, 'File /r "C:\\out\\x64\\*"');
			assert.include(
				nsi,
				'"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\org.example.app"',
			);
			assert.include(nsi, '"DisplayVersion" "1.2.3"');
			assert.include(nsi, '"EstimatedSize" 4');
			assert.include(nsi, 'VIProductVersion "1.2.3.0"');
			assert.include(nsi, 'BrandingText "Tom & $\\"Jerry$\\" $$1 1.2.3"');
		});

		it("refuses a downgrade and replaces an older version", () => {
			assert.match(nsi, /\$\{VersionCompare\} \$0 "1\.2\.3" \$1/);
			assert.include(nsi, `ExecWait '"$0\\uninstall.exe" /S _?=$0'`);
		});

		it("uninstalls only the files it installed, deepest folders first", () => {
			const uninstall = nsi.slice(nsi.indexOf('Section "Uninstall"'));
			assert.include(uninstall, 'Delete "$INSTDIR\\app\\assets\\a.png"');
			assert.notInclude(uninstall, "RMDir /r");
			assert.isBelow(
				uninstall.indexOf('RMDir "$INSTDIR\\app\\assets"'),
				uninstall.indexOf('RMDir "$INSTDIR\\app"'),
			);
		});

		it("signs the uninstaller only when asked to", () => {
			assert.notInclude(nsi, "!uninstfinalize");
			const signed = renderNsis(meta, {
				sourceDir: "C:\\out",
				files,
				outFile: "C:\\o.exe",
				signUninstaller: '"C:\\w\\sign.cmd" "%1"',
			});
			assert.include(signed, `!uninstfinalize '"C:\\w\\sign.cmd" "%1"' = 0`);
			assert.include(signCommandFile(), 'set "NS_SIGN_FILES=%~1"');
		});

		it("names the setup like Tauri's", () => {
			assert.equal(setupFileName(meta, "x64"), "TomJerry_1.2.3_x64-setup.exe");
		});
	});
});
