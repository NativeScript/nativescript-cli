import { assert } from "chai";
import * as path from "path";
import {
	decodeDataUrl,
	findFrameLocations,
	getSourceMappingUrl,
	getUrlPort,
	getViteFsFilePath,
	WeightedLru,
} from "../../lib/services/log-source-map-helpers";

describe("log-source-map-helpers", () => {
	describe("findFrameLocations", () => {
		it("finds every location on a line, parenthesized or bare", () => {
			const line =
				"Error: x at a (file:///app/bundle.js:1:2) at file:///app/vendor.js:30:40 b@http://192.168.1.2:5173/src/a.ts?t=1:5:6";
			assert.deepEqual(
				findFrameLocations(line).map((frame) => ({
					url: frame.url,
					line: frame.line,
					column: frame.column,
					text: line.slice(frame.start, frame.end),
				})),
				[
					{
						url: "file:///app/bundle.js",
						line: 1,
						column: 1,
						text: "file:///app/bundle.js:1:2",
					},
					{
						url: "file:///app/vendor.js",
						line: 30,
						column: 39,
						text: "file:///app/vendor.js:30:40",
					},
					{
						url: "http://192.168.1.2:5173/src/a.ts?t=1",
						line: 5,
						column: 5,
						text: "http://192.168.1.2:5173/src/a.ts?t=1:5:6",
					},
				],
			);
		});

		it("reads an IPv6 host and an https URL", () => {
			const [frame] = findFrameLocations(
				"at x (https://[::1]:5173/@fs/a/b.ts:3:4)",
			);
			assert.equal(frame.url, "https://[::1]:5173/@fs/a/b.ts");
			assert.equal(frame.line, 3);
			assert.equal(frame.column, 3);
		});

		it("reads an IPv6 host with all-digit groups", () => {
			const line = "at x (https://[fd12:3456:7890::1]:5173/src/a.ts:3:4)";
			const frames = findFrameLocations(line);
			assert.lengthOf(frames, 1);
			assert.equal(frames[0].url, "https://[fd12:3456:7890::1]:5173/src/a.ts");
			assert.equal(frames[0].line, 3);
			assert.equal(frames[0].column, 3);
			assert.equal(line.slice(frames[0].end), ")");
		});

		it("reads the `line: N, column: M` form, quoted either way", () => {
			for (const line of [
				"file:'file:///data/data/id/files/app/bundle.js', line: 10, column: 7",
				'File: "file:///data/data/id/files/app/bundle.js", line: 10, column: 7',
			]) {
				const [frame] = findFrameLocations(line);
				assert.equal(frame.url, "file:///data/data/id/files/app/bundle.js");
				assert.equal(frame.line, 10);
				assert.equal(frame.column, 6);
				assert.match(line.slice(frame.end), /^$/);
			}
		});

		it("reads the column of `File: (…)` as 0-based", () => {
			const [frame] = findFrameLocations("File: (file:///app/bundle.js:10:7)");
			assert.equal(frame.column, 7);
		});

		it("ignores lines without a location", () => {
			for (const line of [
				"plain text",
				"see https://docs.nativescript.org/",
				"at com.tns.Runtime.callJSMethodNative(Runtime.java:1203)",
				"file:///app/bundle.js:0:1",
			]) {
				assert.deepEqual(findFrameLocations(line), [], line);
			}
		});

		it("reads a URL that holds another URL whole", () => {
			const [frame] = findFrameLocations(
				"at x (http://localhost:5173/a.js?from=file:///b.js:1:2)",
			);
			assert.equal(frame.url, "http://localhost:5173/a.js?from=file:///b.js");
		});

		it("scans a long line of URL prefixes without a location in linear time", () => {
			for (const piece of [
				"file:///x/",
				"http://[",
				"https://[::1:",
				"file:///a:1:",
			]) {
				const line = piece.repeat(Math.ceil((160 * 1024) / piece.length));
				const started = process.hrtime.bigint();
				const frames = findFrameLocations(line);
				const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
				assert.deepEqual(frames, [], piece);
				assert.isBelow(elapsedMs, 100, piece);
			}
		});

		it("finds a location after a long run of URL prefixes", () => {
			const line = `${"file:///x/".repeat(1000)} at a (file:///app/bundle.js:1:2)`;
			assert.deepEqual(
				findFrameLocations(line).map((frame) => frame.url),
				["file:///app/bundle.js"],
			);
		});
	});

	describe("getUrlPort", () => {
		it("reads an explicit port and defaults to the scheme's", () => {
			assert.equal(getUrlPort(new URL("http://127.0.0.1:5173/a.js")), 5173);
			assert.equal(getUrlPort(new URL("http://127.0.0.1:80/a.js")), 80);
			assert.equal(getUrlPort(new URL("https://127.0.0.1:443/a.js")), 443);
			assert.equal(getUrlPort(new URL("https://127.0.0.1:80/a.js")), 80);
			assert.equal(getUrlPort(new URL("http://127.0.0.1:443/a.js")), 443);
		});
	});

	describe("getViteFsFilePath", () => {
		it("makes a Windows path of a drive-letter path", () => {
			assert.equal(
				getViteFsFilePath("/@fs/C:/work/linked/src/main.ts", path.win32),
				"C:\\work\\linked\\src\\main.ts",
			);
		});

		it("keeps a POSIX path as it is", () => {
			assert.equal(
				getViteFsFilePath("/@fs/work/linked/src/main.ts", path.posix),
				"/work/linked/src/main.ts",
			);
			assert.equal(
				getViteFsFilePath("/@fs/C:/work/main.ts", path.posix),
				"/C:/work/main.ts",
			);
		});
	});

	describe("getSourceMappingUrl", () => {
		it("reads both comment styles", () => {
			assert.equal(
				getSourceMappingUrl("x\n//# sourceMappingURL=a.js.map\n"),
				"a.js.map",
			);
			assert.equal(
				getSourceMappingUrl("x\n/*# sourceMappingURL=a.css.map */"),
				"a.css.map",
			);
			assert.equal(
				getSourceMappingUrl("x\n//@ sourceMappingURL=old.js.map"),
				"old.js.map",
			);
		});

		it("takes the last directive", () => {
			assert.equal(
				getSourceMappingUrl(
					'var s = "\\n//# sourceMappingURL=" + x;\n//# sourceMappingURL=first.map\n//# sourceMappingURL=last.map',
				),
				"last.map",
			);
		});

		it("returns absolute and data URLs whole", () => {
			assert.equal(
				getSourceMappingUrl(
					"x\n//# sourceMappingURL=file:///Users/me/p/.ns-vite-build/ios/bundle.mjs.map",
				),
				"file:///Users/me/p/.ns-vite-build/ios/bundle.mjs.map",
			);
			assert.equal(
				getSourceMappingUrl(
					"x\n//# sourceMappingURL=data:application/json;base64,eyJ2IjozfQ==",
				),
				"data:application/json;base64,eyJ2IjozfQ==",
			);
		});

		it("returns null without a directive", () => {
			assert.isNull(getSourceMappingUrl("var x = 1;"));
			assert.isNull(getSourceMappingUrl('var s = "//# sourceMappingURL=";'));
		});
	});

	describe("decodeDataUrl", () => {
		it("decodes base64 and percent-encoded payloads", () => {
			const json = '{"version":3,"sources":["a b.ts"]}';
			assert.equal(
				decodeDataUrl(
					`data:application/json;charset=utf-8;base64,${Buffer.from(json).toString("base64")}`,
				),
				json,
			);
			assert.equal(
				decodeDataUrl(`data:application/json,${encodeURIComponent(json)}`),
				json,
			);
		});
	});

	describe("WeightedLru", () => {
		it("evicts the least recently used entries past either bound", () => {
			const lru = new WeightedLru<string, number>(3, 10);
			lru.set("a", 1, 4);
			lru.set("b", 2, 4);
			lru.get("a");
			lru.set("c", 3, 4);
			assert.isFalse(lru.has("b"));
			assert.isTrue(lru.has("a"));
			assert.isTrue(lru.has("c"));

			lru.set("d", 4, 1);
			lru.set("e", 5, 1);
			assert.isFalse(lru.has("a"));
			assert.deepEqual(
				["c", "d", "e"].map((key) => lru.get(key)),
				[3, 4, 5],
			);
		});

		it("keeps a single entry heavier than the bound", () => {
			const lru = new WeightedLru<string, number>(3, 10);
			lru.set("a", 1, 100);
			assert.equal(lru.get("a"), 1);
		});
	});
});
