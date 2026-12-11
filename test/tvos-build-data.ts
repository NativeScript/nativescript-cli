import { assert } from "chai";
import { IOSBuildData } from "../lib/data/build-data";

describe("tvOS distribution build data", () => {
	it("turns the parsed --for-appstore flag into a device distribution build", () => {
		const build = new IOSBuildData("/review", "tvos", {
			forAppstore: true,
			release: true,
		});
		assert.isTrue(build.buildForAppStore);
		assert.isTrue(build.buildForDevice);
		assert.isTrue(build.release);
	});
	it("leaves iOS App Store builds off the device signing path", () => {
		const build = new IOSBuildData("/review", "ios", {
			buildForAppStore: true,
			release: true,
		});
		assert.isTrue(build.buildForAppStore);
		assert.isNotTrue(build.buildForDevice);
	});
	it("preserves simulator builds without distribution flags", () => {
		const build = new IOSBuildData("/review", "tvos", { emulator: true });
		assert.isNotTrue(build.buildForAppStore);
		assert.isNotTrue(build.buildForDevice);
	});
});
