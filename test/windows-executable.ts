import { assert } from "chai";
import { getWindowsExecutableName } from "../lib/common/mobile/windows/windows-executable";

describe("getWindowsExecutableName", () => {
	it("is the project name", () => {
		assert.equal(getWindowsExecutableName("TestApp"), "TestApp");
	});

	it("renames a project named nativescript, as the template's csproj does", () => {
		assert.equal(getWindowsExecutableName("nativescript"), "nativescriptApp");
		assert.equal(getWindowsExecutableName("NativeScript"), "NativeScriptApp");
	});
});
