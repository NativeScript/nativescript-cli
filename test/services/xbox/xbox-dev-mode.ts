import { assert } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { XboxDeviceFileSystem } from "../../../lib/common/mobile/xbox/xbox-device-file-system";
import {
	hasDebugHostSlot,
	markDebugHost,
} from "../../../lib/services/xbox/debug-host";
import { XboxDeviceLiveSyncService } from "../../../lib/services/livesync/xbox-device-livesync-service";
import { XboxProjectService } from "../../../lib/services/xbox-project-service";
import { LoggerStub } from "../../stubs";

const manifest = (capabilities: string) =>
	`<Package>\n  <Applications>\n    <Application Id="App" />\n  </Applications>\n${capabilities}</Package>\n`;

const withPrivateNetwork = (text: string): string =>
	(XboxProjectService.prototype as any).withPrivateNetwork.call({}, text);

describe("Xbox dev mode", () => {
	describe("debug manifests", () => {
		it("adds privateNetworkClientServer next to the existing capabilities", () => {
			const result = withPrivateNetwork(
				manifest(
					`  <Capabilities>\n    <Capability Name="internetClient" />\n  </Capabilities>\n`,
				),
			);
			assert.match(
				result,
				/<Capabilities>\s*<Capability Name="privateNetworkClientServer" \/>\s*<Capability Name="internetClient" \/>\s*<\/Capabilities>/,
			);
		});

		it("keeps a manifest that already has it", () => {
			const text = manifest(
				`  <Capabilities>\n    <Capability Name="privateNetworkClientServer" />\n  </Capabilities>\n`,
			);
			assert.equal(withPrivateNetwork(text), text);
		});

		it("fills an empty Capabilities element", () => {
			assert.include(
				withPrivateNetwork(manifest("  <Capabilities />\n")),
				`<Capabilities>\n    <Capability Name="privateNetworkClientServer" />\n  </Capabilities>`,
			);
		});

		it("adds Capabilities right after Applications when there are none", () => {
			assert.match(
				withPrivateNetwork(manifest("  <Extensions />\n")),
				/<\/Applications>\s*<Capabilities>\s*<Capability Name="privateNetworkClientServer" \/>\s*<\/Capabilities>\s*<Extensions \/>/,
			);
		});
	});

	describe("debug host flag", () => {
		let root: string;
		const exe = (contents: Buffer) => {
			const file = path.join(root, "NativeScriptXbox.exe");
			fs.writeFileSync(file, contents);
			return file;
		};
		const slot = (flag: number) =>
			Buffer.concat([
				Buffer.from("MZ...."),
				Buffer.from("NSXBOX:DEBUGHOST"),
				Buffer.from([flag]),
				Buffer.from("....."),
			]);

		beforeEach(() => {
			root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-xbox-host-"));
		});

		afterEach(() => {
			fs.rmSync(root, { recursive: true, force: true });
		});

		it("sets the flag byte after the marker", () => {
			const file = exe(slot(0));
			assert.isTrue(hasDebugHostSlot(file));
			assert.isTrue(markDebugHost(file, true));
			assert.deepEqual(fs.readFileSync(file), slot(1));
			assert.isTrue(markDebugHost(file, false));
			assert.deepEqual(fs.readFileSync(file), slot(0));
		});

		it("leaves a host without the flag alone", () => {
			const file = exe(Buffer.from("MZ an older host"));
			assert.isFalse(hasDebugHostSlot(file));
			assert.isFalse(markDebugHost(file, true));
			assert.equal(fs.readFileSync(file, "utf8"), "MZ an older host");
		});

		it("refuses an exe with two markers", () => {
			const file = exe(Buffer.concat([slot(0), slot(0)]));
			assert.isFalse(hasDebugHostSlot(file));
			assert.isFalse(markDebugHost(file, true));
		});

		it("treats a missing exe as having no flag", () => {
			assert.isFalse(hasDebugHostSlot(path.join(root, "missing.exe")));
		});
	});

	describe("putFile", () => {
		let root: string;
		let uploads: { stage: string; appId: string; files: string[] }[];
		let fileSystem: XboxDeviceFileSystem;

		beforeEach(() => {
			root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-xbox-"));
			uploads = [];
			fileSystem = new XboxDeviceFileSystem(<any>{
				upload: async (stage: string, appId: string, files: string[]) => {
					uploads.push({ stage, appId, files });
				},
			});
		});

		afterEach(() => {
			fs.rmSync(root, { recursive: true, force: true });
		});

		it("uploads a file written into a staged loose folder", async () => {
			const stage = path.join(root, "bin", "App");
			fs.mkdirSync(path.join(stage, "app"), { recursive: true });
			fs.writeFileSync(
				path.join(stage, "AppxManifest.xml"),
				'<Package><Identity Name="org.nativescript.app" /></Package>',
			);
			const local = path.join(root, "dev-server.json");
			fs.writeFileSync(local, "{}");
			const target = path.join(stage, "app", "dev-server.json");

			await fileSystem.putFile(local, target, "org.nativescript.app");

			assert.equal(fs.readFileSync(target, "utf8"), "{}");
			assert.deepEqual(uploads, [
				{ stage, appId: "org.nativescript.app", files: [target] },
			]);
		});

		it("only copies a file outside any stage", async () => {
			const local = path.join(root, "dev-server.json");
			fs.writeFileSync(local, "{}");
			const target = path.join(root, "app", "dev-server.json");

			await fileSystem.putFile(local, target, "org.nativescript.app");

			assert.isTrue(fs.existsSync(target));
			assert.deepEqual(uploads, []);
		});
	});

	describe("device live sync", () => {
		const service = new XboxDeviceLiveSyncService(
			<any>{},
			<any>{ deviceInfo: {}, applicationManager: {} },
			<any>new LoggerStub(),
		);

		it("lets a Vite HMR app pull changes instead of restarting", async () => {
			const hmr = <any>{ useHotModuleReload: true };
			assert.isTrue(
				await service.tryRefreshApplication(<any>{ bundler: "vite" }, hmr),
			);
			assert.isFalse(await service.shouldRestart(<any>{}, hmr));
		});

		it("restarts without HMR, after a full sync, or under webpack", async () => {
			assert.isTrue(
				await service.shouldRestart(
					<any>{},
					<any>{ useHotModuleReload: false },
				),
			);
			assert.isTrue(
				await service.shouldRestart(
					<any>{},
					<any>{ useHotModuleReload: true, isFullSync: true },
				),
			);
			assert.isFalse(
				await service.tryRefreshApplication(
					<any>{ bundler: "webpack" },
					<any>{ useHotModuleReload: true },
				),
			);
		});
	});
});
