import { assert } from "chai";
import * as path from "path";
import { isSupportedNodeVersion } from "../lib/common/verify-node-version";

const repoRoot = path.join(__dirname, "..", "..");
const supportedRange = require(path.join(repoRoot, "package.json")).engines
	.node;
const { resolveNodeVersions } = require(
	path.join(repoRoot, "scripts", "node-versions.js"),
);

describe("Node.js version support", () => {
	// A range with gaps or an upper bound makes the CLI warn on releases it runs on.
	it("declares a bare minimum in engines.node", () => {
		assert.match(supportedRange, /^>=\d+\.\d+\.\d+$/);
	});

	for (const version of [
		"22.12.0",
		"23.5.0",
		"24.0.0",
		"26.15.0",
		"27.0.0-alpha.0.3.0",
		"28.0.0-nightly20271020abcdef",
		"40.0.0",
	]) {
		it(`supports ${version}`, () => {
			assert.isTrue(isSupportedNodeVersion(version, supportedRange));
		});
	}

	for (const version of ["18.20.8", "20.20.2", "22.11.0"]) {
		it(`does not support ${version}`, () => {
			assert.isFalse(isSupportedNodeVersion(version, supportedRange));
		});
	}
});

describe("scripts/node-versions", () => {
	const schedule = {
		"v0.12": { start: "2015-02-06", end: "2016-12-31" },
		v24: { start: "2025-05-06", lts: "2025-10-28", end: "2028-04-30" },
		v25: { start: "2025-10-15", end: "2026-06-01" },
		v26: { start: "2026-05-05", lts: "2026-10-28", end: "2029-04-30" },
		v22: { start: "2024-04-24", lts: "2024-10-29", end: "2027-04-30" },
	};
	const resolve = (today: string) =>
		resolveNodeVersions(schedule, ">=22.12.0", today);

	it("treats a line as upcoming until its LTS date", () => {
		assert.deepStrictEqual(resolve("2026-10-27"), {
			lts: ["22.x", "24.x"],
			upcoming: ["26.x"],
			required: ["22.12.0", "22.x", "24.x"],
			all: ["22.12.0", "22.x", "24.x", "26.x"],
			latest: "24.x",
		});
	});

	it("requires a line from its LTS date", () => {
		const { lts, upcoming, latest } = resolve("2026-10-28");
		assert.deepStrictEqual(lts, ["22.x", "24.x", "26.x"]);
		assert.deepStrictEqual(upcoming, []);
		assert.equal(latest, "26.x");
	});

	it("drops a line at its end of life", () => {
		assert.deepStrictEqual(resolve("2027-04-30").lts, ["24.x", "26.x"]);
	});

	it("rejects an engines range that is not a bare minimum", () => {
		assert.throws(
			() => resolveNodeVersions(schedule, "^22.22.2 || >=26.0.0", "2026-12-15"),
			/bare minimum/,
		);
	});
});
