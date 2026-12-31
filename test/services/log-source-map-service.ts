import { Yok } from "../../lib/common/yok";
import { assert } from "chai";
import * as crypto from "crypto";
import * as fs from "fs";
import * as http from "http";
import * as https from "https";
import { AddressInfo } from "net";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import * as _ from "lodash";
import { LogSourceMapService } from "../../lib/services/log-source-map-service";
import { DevicePlatformsConstants } from "../../lib/common/mobile/device-platforms-constants";
import { FileSystem } from "../../lib/common/file-system";
import { stringReplaceAll } from "../../lib/common/helpers";
import { LoggerStub } from "../stubs";
import { IInjector } from "../../lib/common/definitions/yok";
import { IDictionary, IFileSystem } from "../../lib/common/declarations";

let runtimeVersion = "6.0.0";
function createTestInjector(): IInjector {
	const testInjector = new Yok();
	testInjector.register("projectDataService", {
		getProjectData: () => {
			return {
				getAppDirectoryRelativePath: () => {
					return "src";
				},
				projectIdentifiers: {
					android: "org.nativescript.sourceMap",
					ios: "org.nativescript.sourceMap",
				},
				projectDir: "projectDir",
			};
		},
		getRuntimePackage: (projectDir: string, platform: any): any => {
			return {
				version: runtimeVersion,
			};
		},
	});
	testInjector.register("platformsDataService", {
		getPlatformData: (platform: string) => {
			return {
				appDestinationDirectoryPath: path.join(
					__dirname,
					"..",
					"files",
					"sourceMapBundle",
					platform.toLowerCase(),
				),
				frameworkPackageName: `tns-${platform.toLowerCase()}`,
			};
		},
	});
	testInjector.register("fs", FileSystem);
	testInjector.register("devicePlatformsConstants", DevicePlatformsConstants);
	testInjector.register("logger", LoggerStub);
	testInjector.register("logSourceMapService", LogSourceMapService);
	testInjector.register("options", {
		hostProjectModuleName: "app",
	});

	return testInjector;
}

function toPlatformSep(filePath: string) {
	return stringReplaceAll(filePath, "/", path.sep);
}

const testCases: IDictionary<
	Array<{
		caseName: string;
		message: string;
		expected: string;
		runtimeVersion?: string;
	}>
> = {
	android: [
		{
			caseName: "trace message",
			message:
				"JS: at module.exports.push../main-view-model.ts.HelloWorldModel.onTap (file:///data/data/org.nativescript.sourceMap/files/app/bundle.js:303:17)",
			expected: `JS: at module.exports.push../main-view-model.ts.HelloWorldModel.onTap file: ${toPlatformSep(
				"src/main-view-model.ts",
			)}:30:17\n`,
		},
		{
			caseName: "error message",
			message:
				"System.err: 	Frame: function:'module.exports.push../main-view-model.ts.HelloWorldModel.onTap', file:'file:///data/data/org.nativescript.sourceMap/files/app/bundle.js', line: 304, column: 15",
			expected: `System.err: 	Frame: function:'module.exports.push../main-view-model.ts.HelloWorldModel.onTap', file:'file: ${toPlatformSep(
				"src/main-view-model.ts",
			)}:31:15\n`,
		},
		{
			caseName: "error message no match",
			message:
				"System.err: 	Frame: function:'module.exports.push../main-view-model.ts.HelloWorldModel.onTap', file:'file:///data/data/org.nativescript.sourceMap/files/app/bundle.js', line: 400, column: 15",
			expected:
				"System.err: 	Frame: function:'module.exports.push../main-view-model.ts.HelloWorldModel.onTap', file:'file:///data/data/org.nativescript.sourceMap/files/app/bundle.js', line: 400, column: 15\n",
		},
		{
			caseName: "no file match",
			message:
				"System.err: 	at com.tns.Runtime.dispatchCallJSMethodNative(Runtime.java:1203)",
			expected:
				"System.err: 	at com.tns.Runtime.dispatchCallJSMethodNative(Runtime.java:1203)\n",
		},
		// External maps
		{
			caseName: "trace message (external map)",
			message:
				"JS: at onTap (file:///data/data/org.nativescript.sourceMap/files/app/external.js:12:22)",
			expected: `JS: at onTap file: ${toPlatformSep(
				"src/external-test.js",
			)}:3:19\n`,
		},
		{
			caseName: "error message (external map)",
			message:
				"System.err: 	Frame: function:'./external-test.js.onTap', file:'file:///data/data/org.nativescript.sourceMap/files/app/external.js', line: 13, column: 32",
			expected: `System.err: 	Frame: function:'./external-test.js.onTap', file:'file: ${toPlatformSep(
				"src/external-test.js",
			)}:4:5\n`,
		},
	],
	ios: [
		{
			caseName: "console message",
			message: "CONSOLE LOG file:///app/bundle.js:294:20: Test.",
			expected: `CONSOLE LOG file: ${toPlatformSep(
				"src/main-view-model.ts",
			)}:29:20 Test.\n`,
		},
		{
			caseName: "trace message",
			message: "CONSOLE TRACE file:///app/bundle.js:295:22: Test",
			expected: `CONSOLE TRACE file: ${toPlatformSep(
				"src/main-view-model.ts",
			)}:30:22 Test\n`,
		},
		{
			caseName: "error message",
			message: "file:///app/bundle.js:296:32: JS ERROR Error: Test",
			expected: `file: ${toPlatformSep(
				"src/main-view-model.ts",
			)}:31:32 JS ERROR Error: Test\n`,
		},
		{
			caseName: "error stack trace",
			message: "onTap@file:///app/bundle.js:296:32",
			expected: `onTap@file: ${toPlatformSep(
				"src/main-view-model.ts",
			)}:31:32\n`,
		},
		{
			caseName: "error message no match",
			message: "file:///app/bundle.js:400:32: JS ERROR Error: Test",
			expected: "file:///app/bundle.js:400:32: JS ERROR Error: Test\n",
		},
		{
			caseName: "error stack trace (new runtime)",
			runtimeVersion: "6.1.0",
			message: "onTap(file:///app/bundle.js:296:22)",
			expected: `onTap(file: ${toPlatformSep(
				"src/main-view-model.ts",
			)}:31:19)\n`,
		},
		// External maps
		{
			caseName: "console message (external map)",
			message: "CONSOLE LOG file:///app/external.js:11:20: Test.",
			expected: `CONSOLE LOG file: ${toPlatformSep(
				"src/external-test.js",
			)}:2:17 Test.\n`,
		},
		{
			caseName: "trace message (external map)",
			message: "CONSOLE TRACE file:///app/external.js:12:22: Test",
			expected: `CONSOLE TRACE file: ${toPlatformSep(
				"src/external-test.js",
			)}:3:19 Test\n`,
		},
		{
			caseName: "error message (external map)",
			message: "file:///app/external.js:13:32: JS ERROR Error: Test",
			expected: `file: ${toPlatformSep(
				"src/external-test.js",
			)}:4:5 JS ERROR Error: Test\n`,
		},
		{
			caseName: "error stack trace (external map)",
			message: "onTap@file:///app/external.js:13:32",
			expected: `onTap@file: ${toPlatformSep("src/external-test.js")}:4:5\n`,
		},
	],
};

describe("log-source-map-service", () => {
	describe("replaceWithOriginalFileLocations", () => {
		let logSourceMapService: Mobile.ILogSourceMapService;
		let testInjector: IInjector;
		beforeEach(async () => {
			runtimeVersion = "6.0.0";
			testInjector = createTestInjector();
			logSourceMapService = testInjector.resolve("logSourceMapService");
			const originalFilesLocation = path.join(
				__dirname,
				"..",
				"files",
				"sourceMapBundle",
			);
			const fs = testInjector.resolve<IFileSystem>("fs");
			const files = fs.enumerateFilesInDirectorySync(originalFilesLocation);
			for (const file of files) {
				if (file.endsWith(".map")) {
					continue;
				}

				await logSourceMapService.setSourceMapConsumerForFile(file);
			}
		});

		_.forEach(testCases, (cases, platform) => {
			describe(platform, () => {
				_.forEach(cases, (testCase) => {
					it(testCase.caseName, () => {
						if (testCase.runtimeVersion) {
							runtimeVersion = testCase.runtimeVersion;
						}

						const result = logSourceMapService.replaceWithOriginalFileLocations(
							platform.toLowerCase(),
							testCase.message,
							{ logLevel: "info", projectDir: "test" },
						);
						assert.equal(result, testCase.expected);
					});
				});
			});
		});
	});
});

const BASE64 =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function vlq(value: number): string {
	let rest = value < 0 ? (-value << 1) | 1 : value << 1;
	let out = "";
	do {
		let digit = rest & 31;
		rest >>>= 5;
		if (rest > 0) {
			digit |= 32;
		}
		out += BASE64[digit];
	} while (rest > 0);
	return out;
}

interface ITokenLocation {
	/** 1-based. */
	line: number;
	/** 0-based. */
	column: number;
}

function locate(code: string, token: string): ITokenLocation {
	const index = code.indexOf(token);
	if (index === -1) {
		throw new Error(`${token} is not in the fixture`);
	}
	const before = code.slice(0, index).split("\n");
	return { line: before.length, column: before[before.length - 1].length };
}

interface IOriginal {
	/** The path the map lists. */
	source: string;
	code: string;
}

/**
 * A source map that maps the first occurrence of each generated token to the
 * first occurrence of its original token in `sources[sourceIndex]`.
 */
function createMap(
	generatedCode: string,
	sources: IOriginal[],
	tokens: Array<[string, string, number]>,
): string {
	const segments = tokens
		.map(([generated, original, source]) => ({
			generated: locate(generatedCode, generated),
			source,
			original: locate(sources[source].code, original),
		}))
		.sort(
			(a, b) =>
				a.generated.line - b.generated.line ||
				a.generated.column - b.generated.column,
		);

	const lines: string[] = [];
	let lineSegments: string[] = [];
	let currentLine = 1;
	let previousColumn = 0;
	let previous = { source: 0, line: 0, column: 0 };
	for (const segment of segments) {
		while (currentLine < segment.generated.line) {
			lines.push(lineSegments.join(","));
			lineSegments = [];
			currentLine++;
			previousColumn = 0;
		}
		lineSegments.push(
			vlq(segment.generated.column - previousColumn) +
				vlq(segment.source - previous.source) +
				vlq(segment.original.line - 1 - previous.line) +
				vlq(segment.original.column - previous.column),
		);
		previousColumn = segment.generated.column;
		previous = {
			source: segment.source,
			line: segment.original.line - 1,
			column: segment.original.column,
		};
	}
	lines.push(lineSegments.join(","));

	return JSON.stringify({
		version: 3,
		sources: sources.map((s) => s.source),
		sourcesContent: sources.map((s) => s.code),
		names: [],
		mappings: lines.join(";"),
	});
}

function writeFile(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content);
}

function base64DataUrl(map: string): string {
	return `data:application/json;charset=utf-8;base64,${Buffer.from(map).toString("base64")}`;
}

const MAIN_TS = `import { helper } from "./util";

export function onTap() {
	console.log("tapped");
	throw new Error("boom");
}
`;

const UTIL_TS = `export function helper() {
	return missing.value;
}
`;

// What a bundler makes of util.ts and main.ts: both on one line.
const BUNDLE_JS = `"use strict";
function helper(){return missing.value}function onTap(){console.log("tapped");throw new Error("boom")}
`;

const BUNDLE_TOKENS: Array<[string, string, number]> = [
	["function helper", "export function helper", 0],
	["return", "return", 0],
	["missing", "missing", 0],
	["function onTap", "export function onTap", 1],
	["console", "console", 1],
	["throw", "throw", 1],
	["new", "new", 1],
];

/** A V8 frame location (1-based line and column) of a token in BUNDLE_JS. */
function v8Location(token: string): string {
	const { line, column } = locate(BUNDLE_JS, token);
	return `${line}:${column + 1}`;
}

/** The remapped location of a token, 1-based, as the CLI prints it. */
function originalLocation(file: string, code: string, token: string): string {
	const { line, column } = locate(code, token);
	return `file: ${toPlatformSep(file)}:${line}:${column + 1}`;
}

const inMain = (token: string) =>
	originalLocation("src/main.ts", MAIN_TS, token);
const inUtil = (token: string) =>
	originalLocation("src/util.ts", UTIL_TS, token);

function der(tag: number, ...parts: Buffer[]): Buffer {
	const body = Buffer.concat(parts);
	const length =
		body.length < 0x80
			? [body.length]
			: [0x82, body.length >> 8, body.length & 0xff];
	return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

function derOid(value: string): Buffer {
	const [first, second, ...rest] = value.split(".").map(Number);
	const bytes = [first * 40 + second];
	for (const arc of rest) {
		const encoded = [arc & 0x7f];
		for (let remaining = arc >> 7; remaining; remaining >>= 7) {
			encoded.unshift((remaining & 0x7f) | 0x80);
		}
		bytes.push(...encoded);
	}
	return der(0x06, Buffer.from(bytes));
}

function derUtcTime(time: number): Buffer {
	const digits = new Date(time).toISOString().replace(/[-:T]/g, "");
	return der(0x17, Buffer.from(`${digits.slice(2, 14)}Z`));
}

interface ITestCert {
	key: string;
	cert: string;
	name: Buffer;
	privateKey: crypto.KeyObject;
}

/**
 * A P-256 certificate for `dnsNames` and IPv4 `ipAddresses`, signed by
 * `issuer`, or self-signed without one.
 */
function createCert(
	commonName: string,
	options: {
		dnsNames?: string[];
		ipAddresses?: string[];
		issuer?: ITestCert;
		isCa?: boolean;
	},
): ITestCert {
	const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
		namedCurve: "P-256",
	});
	const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
	const extension = (oid: string, value: Buffer, critical = false) =>
		sequence(
			derOid(oid),
			...(critical ? [der(0x01, Buffer.from([0xff]))] : []),
			der(0x04, value),
		);
	const ecdsaWithSha256 = sequence(derOid("1.2.840.10045.4.3.2"));
	const name = sequence(
		der(0x31, sequence(derOid("2.5.4.3"), der(0x0c, Buffer.from(commonName)))),
	);
	const extensions: Buffer[] = [];
	if (options.isCa) {
		extensions.push(
			extension("2.5.29.19", sequence(der(0x01, Buffer.from([0xff]))), true),
		);
	}
	const { dnsNames = [], ipAddresses = [] } = options;
	if (dnsNames.length || ipAddresses.length) {
		extensions.push(
			extension(
				"2.5.29.17",
				sequence(
					...dnsNames.map((dnsName) => der(0x82, Buffer.from(dnsName))),
					...ipAddresses.map((ip) =>
						der(0x87, Buffer.from(ip.split(".").map(Number))),
					),
				),
			),
		);
	}
	const now = Date.now();
	const tbsCertificate = sequence(
		der(0xa0, der(0x02, Buffer.from([2]))),
		der(0x02, Buffer.concat([Buffer.from([1]), crypto.randomBytes(8)])),
		ecdsaWithSha256,
		options.issuer?.name ?? name,
		sequence(derUtcTime(now - 3600000), derUtcTime(now + 86400000)),
		name,
		publicKey.export({ type: "spki", format: "der" }),
		der(0xa3, sequence(...extensions)),
	);
	const signature = crypto.sign(
		"sha256",
		tbsCertificate,
		options.issuer?.privateKey ?? privateKey,
	);
	const cert = sequence(
		tbsCertificate,
		ecdsaWithSha256,
		der(0x03, Buffer.from([0]), signature),
	);
	return {
		key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
		cert: `-----BEGIN CERTIFICATE-----\n${cert
			.toString("base64")
			.replace(/.{64}/g, "$&\n")}\n-----END CERTIFICATE-----\n`,
		name,
		privateKey,
	};
}

const APP_ID = "org.nativescript.logmaps";

describe("log-source-map-service resolution", () => {
	let projectDir: string;
	let testInjector: IInjector;
	let service: Mobile.ILogSourceMapService;
	let platformDataThrows: boolean;

	const appFile = (platform: string, file: string) =>
		path.join(projectDir, "platforms", platform, "app", file);
	const viteFile = (platform: string, file: string) =>
		path.join(projectDir, ".ns-vite-build", platform, file);

	const remap = (platform: string, message: string) =>
		service.replaceWithOriginalFileLocations(platform, message, {
			logLevel: "info",
			projectDir,
		});

	const webpackSources: IOriginal[] = [
		{ source: "webpack://logmaps/./src/util.ts", code: UTIL_TS },
		{ source: "webpack://logmaps/./src/main.ts", code: MAIN_TS },
	];

	beforeEach(() => {
		projectDir = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "ns-log-source-maps-")),
		);
		writeFile(path.join(projectDir, "src", "main.ts"), MAIN_TS);
		writeFile(path.join(projectDir, "src", "util.ts"), UTIL_TS);
		platformDataThrows = false;

		testInjector = new Yok();
		testInjector.register("projectDataService", {
			getProjectData: () => ({
				getAppDirectoryRelativePath: () => "src",
				projectIdentifiers: { android: APP_ID, ios: APP_ID },
				projectDir,
			}),
			getRuntimePackage: () => ({ version: "9.0.0" }),
		});
		testInjector.register("platformsDataService", {
			getPlatformData: (platform: string) => {
				if (platformDataThrows) {
					throw new Error("no platform data");
				}
				return {
					appDestinationDirectoryPath: path.join(
						projectDir,
						"platforms",
						platform.toLowerCase(),
					),
					platformNameLowerCase: platform.toLowerCase(),
				};
			},
		});
		testInjector.register("fs", FileSystem);
		testInjector.register("devicePlatformsConstants", DevicePlatformsConstants);
		testInjector.register("logger", LoggerStub);
		testInjector.register("logSourceMapService", LogSourceMapService);
		testInjector.register("options", { hostProjectModuleName: "app" });
		service = testInjector.resolve("logSourceMapService");
	});

	afterEach(() => {
		fs.rmSync(projectDir, { recursive: true, force: true });
	});

	describe("local generated files", () => {
		it("maps a webpack bundle with a linked map that was never transferred this session", () => {
			writeFile(
				appFile("ios", "bundle.js"),
				`${BUNDLE_JS}//# sourceMappingURL=bundle.js.map\n`,
			);
			writeFile(
				appFile("ios", "bundle.js.map"),
				createMap(BUNDLE_JS, webpackSources, BUNDLE_TOKENS),
			);

			assert.equal(
				remap(
					"ios",
					`    at onTap (file:///app/bundle.js:${v8Location("new")})`,
				),
				`    at onTap (${inMain("new")})\n`,
			);
		});

		it("maps an inline base64 map", () => {
			const map = createMap(BUNDLE_JS, webpackSources, BUNDLE_TOKENS);
			writeFile(
				appFile("ios", "bundle.js"),
				`${BUNDLE_JS}//# sourceMappingURL=${base64DataUrl(map)}\n`,
			);

			assert.equal(
				remap("ios", `onTap@file:///app/bundle.js:${v8Location("throw")}`),
				`onTap@${inMain("throw")}\n`,
			);
		});

		it("maps an inline URL-encoded map in a block comment", () => {
			const map = createMap(BUNDLE_JS, webpackSources, BUNDLE_TOKENS);
			writeFile(
				appFile("ios", "bundle.js"),
				`${BUNDLE_JS}/*# sourceMappingURL=data:application/json,${encodeURIComponent(map)} */\n`,
			);

			assert.equal(
				remap(
					"ios",
					`at helper (file:///app/bundle.js:${v8Location("missing")})`,
				),
				`at helper (${inUtil("missing")})\n`,
			);
		});

		it("uses the last sourceMappingURL directive", () => {
			const code = BUNDLE_JS.replace(
				'"use strict";',
				'"use strict";var s="//# sourceMappingURL=wrong.js.map";',
			);
			writeFile(
				appFile("ios", "bundle.js"),
				`${code}//# sourceMappingURL=wrong.js.map\n//# sourceMappingURL=right.js.map\n`,
			);
			writeFile(appFile("ios", "wrong.js.map"), "{ not json");
			writeFile(
				appFile("ios", "right.js.map"),
				createMap(code, webpackSources, BUNDLE_TOKENS),
			);

			const { line, column } = locate(code, "new");
			assert.equal(
				remap("ios", `at onTap (file:///app/bundle.js:${line}:${column + 1})`),
				`at onTap (${inMain("new")})\n`,
			);
		});

		it("maps a Vite build whose sourceMappingURL is an absolute file:// URL on the host", () => {
			const map = createMap(
				BUNDLE_JS,
				[
					{ source: "../../src/util.ts", code: UTIL_TS },
					{ source: "../../src/main.ts", code: MAIN_TS },
				],
				BUNDLE_TOKENS,
			);
			const directive = `//# sourceMappingURL=${pathToFileURL(viteFile("ios", "bundle.mjs.map")).href}\n`;
			writeFile(viteFile("ios", "bundle.mjs.map"), map);
			writeFile(viteFile("ios", "bundle.mjs"), BUNDLE_JS + directive);
			writeFile(appFile("ios", "bundle.mjs"), BUNDLE_JS + directive);

			assert.equal(
				remap(
					"ios",
					`CONSOLE ERROR file:///app/bundle.mjs:${v8Location("console")}: tapped`,
				),
				`CONSOLE ERROR ${inMain("console")}: tapped\n`,
			);
		});

		it("falls back to the Vite staging directory for a file the platform app folder lacks", () => {
			writeFile(
				viteFile("android", "assets/chunk.mjs"),
				`${BUNDLE_JS}//# sourceMappingURL=chunk.mjs.map\n`,
			);
			writeFile(
				viteFile("android", "assets/chunk.mjs.map"),
				createMap(
					BUNDLE_JS,
					[
						{ source: "../../../src/util.ts", code: UTIL_TS },
						{ source: "../../../src/main.ts", code: MAIN_TS },
					],
					BUNDLE_TOKENS,
				),
			);

			assert.equal(
				remap(
					"android",
					`JS: at onTap (file:///data/data/${APP_ID}/files/app/assets/chunk.mjs:${v8Location("new")})`,
				),
				`JS: at onTap (${inMain("new")})\n`,
			);
		});

		it("maps a file without a directive through its .map sibling", () => {
			writeFile(appFile("ios", "bundle.js"), BUNDLE_JS);
			writeFile(
				appFile("ios", "bundle.js.map"),
				createMap(BUNDLE_JS, webpackSources, BUNDLE_TOKENS),
			);

			assert.equal(
				remap("ios", `at onTap (file:///app/bundle.js:${v8Location("new")})`),
				`at onTap (${inMain("new")})\n`,
			);
		});

		it("picks up a rebuilt file and its new map", () => {
			const bundle = appFile("ios", "bundle.js");
			writeFile(bundle, `${BUNDLE_JS}//# sourceMappingURL=bundle.js.map\n`);
			writeFile(
				`${bundle}.map`,
				createMap(BUNDLE_JS, webpackSources, BUNDLE_TOKENS),
			);
			const frame = `at onTap (file:///app/bundle.js:${v8Location("new")})`;
			assert.equal(remap("ios", frame), `at onTap (${inMain("new")})\n`);

			// The same position now holds code from util.ts.
			const rebuilt = BUNDLE_JS.replace(
				'throw new Error("boom")',
				"return missing.value   ",
			);
			writeFile(bundle, `${rebuilt}//# sourceMappingURL=bundle.js.map\n\n`);
			writeFile(
				`${bundle}.map`,
				createMap(rebuilt, webpackSources, [
					["function onTap", "export function onTap", 1],
					["console", "console", 1],
					[";return", "return", 0],
				]),
			);

			assert.equal(remap("ios", frame), `at onTap (${inUtil("return")})\n`);
		});

		const stagingMap = () =>
			createMap(
				BUNDLE_JS,
				[
					{ source: "../../../src/util.ts", code: UTIL_TS },
					{ source: "../../../src/main.ts", code: MAIN_TS },
				],
				BUNDLE_TOKENS,
			);
		const androidChunkFrame = `JS: at onTap (file:///data/data/${APP_ID}/files/app/assets/chunk.mjs:${v8Location("new")})`;

		it("falls back to the Vite staging copy once the platform copy is gone", () => {
			const platformCopy = appFile("android", "assets/chunk.mjs");
			writeFile(
				platformCopy,
				`${BUNDLE_JS}//# sourceMappingURL=chunk.mjs.map\n`,
			);
			writeFile(
				`${platformCopy}.map`,
				createMap(BUNDLE_JS, webpackSources, BUNDLE_TOKENS),
			);
			const stagingCopy = viteFile("android", "assets/chunk.mjs");
			writeFile(
				stagingCopy,
				`${BUNDLE_JS}//# sourceMappingURL=chunk.mjs.map\n`,
			);
			writeFile(`${stagingCopy}.map`, stagingMap());
			assert.equal(
				remap("android", androidChunkFrame),
				`JS: at onTap (${inMain("new")})\n`,
			);

			fs.rmSync(platformCopy);
			fs.rmSync(`${platformCopy}.map`);

			assert.equal(
				remap("android", androidChunkFrame),
				`JS: at onTap (${inMain("new")})\n`,
			);
		});

		it("switches to a transferred platform copy from the staging copy it used before", async () => {
			const stagingCopy = viteFile("android", "assets/chunk.mjs");
			writeFile(
				stagingCopy,
				`${BUNDLE_JS}//# sourceMappingURL=chunk.mjs.map\n`,
			);
			writeFile(`${stagingCopy}.map`, stagingMap());
			assert.equal(
				remap("android", androidChunkFrame),
				`JS: at onTap (${inMain("new")})\n`,
			);

			const platformCopy = appFile("android", "assets/chunk.mjs");
			writeFile(
				platformCopy,
				`${BUNDLE_JS}//# sourceMappingURL=chunk.mjs.map\n`,
			);
			writeFile(
				`${platformCopy}.map`,
				createMap(
					BUNDLE_JS,
					[
						{ source: "webpack://logmaps/./src/util.ts", code: UTIL_TS },
						{ source: "webpack://logmaps/./src/other.ts", code: MAIN_TS },
					],
					BUNDLE_TOKENS,
				),
			);
			await service.setSourceMapConsumerForFile(platformCopy);

			assert.equal(
				remap("android", androidChunkFrame),
				`JS: at onTap (${originalLocation("src/other.ts", MAIN_TS, "new")})\n`,
			);
		});

		describe("a map linked from another directory", () => {
			const chunk = () => appFile("ios", "js/chunk.js");
			const linkedMap = () => appFile("ios", "maps/chunk.js.map");
			const frame = `at onTap (file:///app/js/chunk.js:${v8Location("new")})`;
			const mapWithMainAs = (mainSource: string) =>
				createMap(
					BUNDLE_JS,
					[
						{ source: "webpack://logmaps/./src/util.ts", code: UTIL_TS },
						{ source: `webpack://logmaps/./${mainSource}`, code: MAIN_TS },
					],
					BUNDLE_TOKENS,
				);

			beforeEach(() => {
				writeFile(
					chunk(),
					`${BUNDLE_JS}//# sourceMappingURL=../maps/chunk.js.map\n`,
				);
				writeFile(linkedMap(), mapWithMainAs("src/main.ts"));
				assert.equal(remap("ios", frame), `at onTap (${inMain("new")})\n`);
			});

			it("is reread when only the map changed", () => {
				writeFile(linkedMap(), mapWithMainAs("src/other.ts"));

				assert.equal(
					remap("ios", frame),
					`at onTap (${originalLocation("src/other.ts", MAIN_TS, "new")})\n`,
				);
			});

			it("is reread when the map is invalidated", async () => {
				const pinned = new Date(1700000000000);
				fs.utimesSync(linkedMap(), pinned, pinned);
				assert.equal(remap("ios", frame), `at onTap (${inMain("new")})\n`);

				writeFile(linkedMap(), mapWithMainAs("src/mian.ts"));
				fs.utimesSync(linkedMap(), pinned, pinned);
				await service.setSourceMapConsumerForFile(linkedMap());

				assert.equal(
					remap("ios", frame),
					`at onTap (${originalLocation("src/mian.ts", MAIN_TS, "new")})\n`,
				);
			});
		});

		it("shows a source on a dev server on its scheme's default port relative to the project", () => {
			writeFile(
				appFile("ios", "bundle.js"),
				`${BUNDLE_JS}//# sourceMappingURL=bundle.js.map\n`,
			);
			writeFile(
				appFile("ios", "bundle.js.map"),
				createMap(
					BUNDLE_JS,
					[
						{ source: "http://localhost/src/util.ts", code: UTIL_TS },
						{ source: "http://localhost/src/main.ts", code: MAIN_TS },
					],
					BUNDLE_TOKENS,
				),
			);
			service.setDevServer(80, { https: false, root: projectDir });

			assert.equal(
				remap("ios", `at onTap (file:///app/bundle.js:${v8Location("new")})`),
				`at onTap (${inMain("new")})\n`,
			);
		});
	});

	describe("frame formats", () => {
		beforeEach(() => {
			for (const platform of ["ios", "android"]) {
				writeFile(
					appFile(platform, "bundle.js"),
					`${BUNDLE_JS}//# sourceMappingURL=bundle.js.map\n`,
				);
				writeFile(
					appFile(platform, "bundle.js.map"),
					createMap(BUNDLE_JS, webpackSources, BUNDLE_TOKENS),
				);
			}
		});

		it("maps every frame on a line, mapped or not", () => {
			assert.equal(
				remap(
					"ios",
					`Error: boom at onTap (file:///app/bundle.js:${v8Location("new")}) at helper (file:///app/bundle.js:${v8Location("missing")}) at native (file:///app/unknown.js:1:1) at x (file:///app/bundle.js:999:1)`,
				),
				`Error: boom at onTap (${inMain("new")}) at helper (${inUtil("missing")}) at native (file:///app/unknown.js:1:1) at x (file:///app/bundle.js:999:1)\n`,
			);
		});

		it("maps each line of a multi-line stack", () => {
			assert.equal(
				remap(
					"ios",
					`Error: boom\n    at onTap (file:///app/bundle.js:${v8Location("new")})\n\n    at helper (file:///app/bundle.js:${v8Location("missing")})`,
				),
				`Error: boom\n    at onTap (${inMain("new")})\n    at helper (${inUtil("missing")})\n`,
			);
		});

		describe("iOS", () => {
			it("console prefix", () => {
				assert.equal(
					remap(
						"ios",
						`CONSOLE LOG file:///app/bundle.js:${v8Location("console")}: tapped`,
					),
					`CONSOLE LOG ${inMain("console")}: tapped\n`,
				);
			});

			it("bare `at` frame", () => {
				assert.equal(
					remap("ios", `    at file:///app/bundle.js:${v8Location("throw")}`),
					`    at ${inMain("throw")}\n`,
				);
			});

			it("frame with the simulator's absolute app path", () => {
				assert.equal(
					remap(
						"ios",
						`at onTap (file:///Users/me/Library/Developer/CoreSimulator/Devices/X/data/Containers/Bundle/Application/Y/logmaps.app/app/bundle.js:${v8Location("new")})`,
					),
					`at onTap (${inMain("new")})\n`,
				);
			});
		});

		describe("Android", () => {
			const deviceFile = `file:///data/data/${APP_ID}/files/app/bundle.js`;

			it("logcat JS frame", () => {
				assert.equal(
					remap("android", `JS: at onTap (${deviceFile}:${v8Location("new")})`),
					`JS: at onTap (${inMain("new")})\n`,
				);
			});

			it("runtime exception frame without a space before the parenthesis", () => {
				assert.equal(
					remap(
						"android",
						`System.err: \tat onTap(${deviceFile}:${v8Location("throw")})`,
					),
					`System.err: \tat onTap(${inMain("throw")})\n`,
				);
			});

			it('`File: "…", line: N, column: M` form', () => {
				const { line, column } = locate(BUNDLE_JS, "new");
				assert.equal(
					remap(
						"android",
						`File: "${deviceFile}", line: ${line}, column: ${column + 1}`,
					),
					`File: "${inMain("new")}\n`,
				);
			});

			it("`Frame: function:'…', file:'…', line: N, column: M` form", () => {
				const { line, column } = locate(BUNDLE_JS, "missing");
				assert.equal(
					remap(
						"android",
						`System.err: \tFrame: function:'helper', file:'${deviceFile}', line: ${line}, column: ${column + 1}`,
					),
					`System.err: \tFrame: function:'helper', file:'${inUtil("missing")}\n`,
				);
			});

			it("multi-user device path", () => {
				assert.equal(
					remap(
						"android",
						`JS: at onTap (file:///data/user/0/${APP_ID}/files/app/bundle.js:${v8Location("new")})`,
					),
					`JS: at onTap (${inMain("new")})\n`,
				);
			});
		});

		describe("line and column base", () => {
			// `new` is at 0-based column N in BUNDLE_JS, so a 1-based column N is
			// the space before it, which belongs to the `throw` segment.
			const { line, column } = locate(BUNDLE_JS, "new");

			it("reads a V8 frame column as 1-based", () => {
				assert.equal(
					remap("ios", `at onTap (file:///app/bundle.js:${line}:${column})`),
					`at onTap (${inMain("throw")})\n`,
				);
				assert.equal(
					remap(
						"ios",
						`at onTap (file:///app/bundle.js:${line}:${column + 1})`,
					),
					`at onTap (${inMain("new")})\n`,
				);
			});

			it("reads the column of `File: (…)` as 0-based", () => {
				assert.equal(
					remap("ios", `File: (file:///app/bundle.js:${line}:${column})`),
					`File: (${inMain("new")})\n`,
				);
			});

			it("prints the original line and column 1-based", () => {
				const original = locate(MAIN_TS, "new");
				assert.equal(
					remap(
						"ios",
						`at onTap (file:///app/bundle.js:${line}:${column + 1})`,
					),
					`at onTap (file: ${toPlatformSep("src/main.ts")}:${original.line}:${original.column + 1})\n`,
				);
				assert.equal(original.line, 5);
				assert.equal(original.column + 1, 8);
			});
		});
	});

	describe("failures leave the line as it was", () => {
		it("a sourceMappingURL to a missing file", () => {
			writeFile(
				appFile("ios", "bundle.js"),
				`${BUNDLE_JS}//# sourceMappingURL=missing.js.map\n`,
			);
			const line = `at onTap (file:///app/bundle.js:${v8Location("new")})`;
			assert.equal(remap("ios", line), `${line}\n`);
		});

		it("a map that is not JSON", () => {
			writeFile(
				appFile("ios", "bundle.js"),
				`${BUNDLE_JS}//# sourceMappingURL=bundle.js.map\n`,
			);
			writeFile(appFile("ios", "bundle.js.map"), "{ not json");
			const line = `at onTap (file:///app/bundle.js:${v8Location("new")})`;
			assert.equal(remap("ios", line), `${line}\n`);
		});

		it("a frame that is already mapped, or outside the app", () => {
			const line =
				"at onTap (file:///Users/me/project/src/main.ts:5:8) at x (file:///System/Library/x.js:1:2)";
			assert.equal(remap("ios", line), `${line}\n`);
		});

		it("an http frame with no dev server", () => {
			const line = "at onTap (http://localhost:5173/src/main.ts?t=1:1:2)";
			assert.equal(remap("ios", line), `${line}\n`);
			assert.isNull(
				service.prepareOriginalFileLocations("ios", line, {
					logLevel: "info",
					projectDir,
				}),
			);
		});

		it("missing platform data", () => {
			platformDataThrows = true;
			const line = `at onTap (file:///app/bundle.js:${v8Location("new")})`;
			assert.equal(remap("ios", line), `${line}\n`);
		});
	});

	describe("Vite dev server (HMR)", () => {
		let server: http.Server;
		let port: number;
		let requests: string[];
		const routes: IDictionary<{
			body: string;
			status?: number;
			/** Holds the response back until it settles. */
			wait?: Promise<void>;
		}> = {};

		const HMR_MAIN_T1 = `export function onTap(){console.log("tapped");throw new Error("boom")}\n`;
		// A later hot update of the same module: its code moved one line down.
		const HMR_MAIN_T2 = `import "/src/util.ts";\n${HMR_MAIN_T1}`;
		const DEP_JS = `function helper(){return missing.value}\n`;

		const prepareAndRemap = async (platform: string, message: string) => {
			const options = { logLevel: "info", projectDir };
			await service.prepareOriginalFileLocations(platform, message, options);
			return service.replaceWithOriginalFileLocations(
				platform,
				message,
				options,
			);
		};

		beforeAll(async () => {
			server = http.createServer((req, res) => {
				requests.push(req.url);
				const route = routes[req.url];
				void Promise.resolve(route?.wait).then(() => {
					res.statusCode = route ? route.status || 200 : 404;
					res.setHeader("content-type", "text/javascript");
					res.end(route ? route.body : "not found");
				});
			});
			await new Promise<void>((resolve) =>
				server.listen(0, "127.0.0.1", () => resolve()),
			);
			port = (server.address() as AddressInfo).port;
		});

		afterAll(async () => {
			await new Promise((resolve) => server.close(resolve));
		});

		beforeEach(() => {
			requests = [];
			const mainSources = [
				{ source: "util.ts", code: UTIL_TS },
				{ source: "main.ts", code: MAIN_TS },
			];
			routes["/src/main.ts?t=1"] = {
				body: `${HMR_MAIN_T1}//# sourceMappingURL=${base64DataUrl(
					createMap(HMR_MAIN_T1, mainSources, [
						["export function onTap", "export function onTap", 1],
						["console", "console", 1],
						["throw", "throw", 1],
						["new", "new", 1],
					]),
				)}\n`,
			};
			routes["/src/main.ts?t=2"] = {
				body: `${HMR_MAIN_T2}//# sourceMappingURL=${base64DataUrl(
					createMap(HMR_MAIN_T2, mainSources, [
						["import", "import", 1],
						["export function onTap", "export function onTap", 1],
						["console", "console", 1],
						["throw", "throw", 1],
						["new", "new", 1],
					]),
				)}\n`,
			};
			routes["/node_modules/.vite/deps/dep.js?v=abc"] = {
				body: `${DEP_JS}//# sourceMappingURL=dep.js.map\n`,
			};
			routes["/node_modules/.vite/deps/dep.js.map"] = {
				body: createMap(
					DEP_JS,
					[{ source: "../../dep/util.ts", code: UTIL_TS }],
					[
						["function helper", "export function helper", 0],
						["return", "return", 0],
						["missing", "missing", 0],
					],
				),
			};
			routes["/src/broken.ts"] = { body: "oops", status: 500 };
			service.setDevServer(port, { https: false, root: projectDir });
		});

		const hmrFrame = (
			host: string,
			file: string,
			code: string,
			token: string,
		) => {
			const { line, column } = locate(code, token);
			return `at onTap (http://${host}:${port}${file}:${line}:${column + 1})`;
		};

		it("maps a hot-updated module with an inline map", async () => {
			assert.equal(
				await prepareAndRemap(
					"ios",
					hmrFrame("localhost", "/src/main.ts?t=1", HMR_MAIN_T1, "new"),
				),
				`at onTap (${inMain("new")})\n`,
			);
			assert.deepEqual(requests, ["/src/main.ts?t=1"]);
		});

		it("maps a pre-bundled dependency whose map is a relative URL on the dev server", async () => {
			const { line, column } = locate(DEP_JS, "missing");
			assert.equal(
				await prepareAndRemap(
					"android",
					`JS: at helper (http://10.0.2.2:${port}/node_modules/.vite/deps/dep.js?v=abc:${line}:${column + 1})`,
				),
				`JS: at helper (${originalLocation("node_modules/dep/util.ts", UTIL_TS, "missing")})\n`,
			);
			assert.deepEqual(requests, [
				"/node_modules/.vite/deps/dep.js?v=abc",
				"/node_modules/.vite/deps/dep.js.map",
			]);
		});

		it("caches by the full URL, so each hot update gets its own map", async () => {
			const at = (t: number) =>
				`at onTap (http://127.0.0.1:${port}/src/main.ts?t=${t}:1:1)`;
			assert.equal(
				await prepareAndRemap("ios", at(1)),
				`at onTap (${inMain("export function onTap")})\n`,
			);
			assert.equal(
				await prepareAndRemap("ios", at(2)),
				`at onTap (${inMain("import")})\n`,
			);
			assert.equal(
				await prepareAndRemap("ios", at(1)),
				`at onTap (${inMain("export function onTap")})\n`,
			);
			assert.deepEqual(requests, ["/src/main.ts?t=1", "/src/main.ts?t=2"]);
		});

		it("maps a device that reaches the dev server by a LAN address", async (context: any) => {
			const lanAddress = Object.values(os.networkInterfaces())
				.flat()
				.find((entry) => entry && !entry.internal && entry.family === "IPv4");
			if (!lanAddress) {
				context.skip();
				return;
			}
			assert.equal(
				await prepareAndRemap(
					"ios",
					hmrFrame(
						lanAddress.address,
						"/src/main.ts?t=1",
						HMR_MAIN_T1,
						"throw",
					),
				),
				`at onTap (${inMain("throw")})\n`,
			);
		});

		it("fetches a URL once while it loads", async () => {
			const line = hmrFrame(
				"localhost",
				"/src/main.ts?t=1",
				HMR_MAIN_T1,
				"new",
			);
			const options = { logLevel: "info", projectDir };
			await Promise.all([
				service.prepareOriginalFileLocations("ios", line, options),
				service.prepareOriginalFileLocations("ios", line, options),
			]);
			assert.isNull(service.prepareOriginalFileLocations("ios", line, options));
			assert.deepEqual(requests, ["/src/main.ts?t=1"]);
		});

		it("never fetches from another host or a port it did not start", async () => {
			const options = { logLevel: "info", projectDir };
			for (const line of [
				`at onTap (http://example.com:${port}/src/main.ts?t=1:1:1)`,
				`at onTap (http://localhost:${port + 1}/src/main.ts?t=1:1:1)`,
			]) {
				assert.isNull(
					service.prepareOriginalFileLocations("ios", line, options),
				);
				assert.equal(
					service.replaceWithOriginalFileLocations("ios", line, options),
					`${line}\n`,
				);
			}
			assert.deepEqual(requests, []);
		});

		it("forgets a dev server that exited", async () => {
			service.setDevServer(port, null);
			const line = hmrFrame(
				"localhost",
				"/src/main.ts?t=1",
				HMR_MAIN_T1,
				"new",
			);
			assert.isNull(
				service.prepareOriginalFileLocations("ios", line, {
					logLevel: "info",
					projectDir,
				}),
			);
			assert.deepEqual(requests, []);
		});

		it("drops a load still in flight when its dev server is replaced", async () => {
			const waitForRequests = async (count: number) => {
				for (let i = 0; i < 200 && requests.length < count; i++) {
					await new Promise((resolve) => setTimeout(resolve, 5));
				}
			};
			let releaseStale: () => void;
			let releaseFresh: () => void;
			routes["/src/replaced.ts"] = {
				...routes["/src/main.ts?t=1"],
				wait: new Promise<void>((resolve) => (releaseStale = resolve)),
			};
			const line = `at onTap (http://localhost:${port}/src/replaced.ts:1:1)`;
			const options = { logLevel: "info", projectDir };
			const stale = service.prepareOriginalFileLocations("ios", line, options);
			await waitForRequests(1);

			routes["/src/replaced.ts"] = {
				...routes["/src/main.ts?t=2"],
				wait: new Promise<void>((resolve) => (releaseFresh = resolve)),
			};
			service.setDevServer(port, { https: false, root: projectDir });
			const fresh = service.prepareOriginalFileLocations("ios", line, options);
			await waitForRequests(2);
			releaseFresh();
			await fresh;
			releaseStale();
			await stale;

			assert.deepEqual(requests, ["/src/replaced.ts", "/src/replaced.ts"]);
			assert.equal(
				service.replaceWithOriginalFileLocations("ios", line, options),
				`at onTap (${inMain("import")})\n`,
			);
		});

		it("refetches a module without a version stamp, and a failed load, after a while", async () => {
			const entry = "/src/entry.ts";
			routes[entry] = routes["/src/main.ts?t=1"];
			const line = `at onTap (http://localhost:${port}${entry}:1:1) at x (http://localhost:${port}/src/broken.ts:1:1) at y (http://localhost:${port}/src/main.ts?t=1:1:1)`;
			const options = { logLevel: "info", projectDir };
			const realNow = Date.now;
			try {
				await service.prepareOriginalFileLocations("ios", line, options);
				assert.isNull(
					service.prepareOriginalFileLocations("ios", line, options),
				);

				const later = realNow() + 60000;
				Date.now = () => later;
				await service.prepareOriginalFileLocations("ios", line, options);
			} finally {
				Date.now = realNow;
			}

			assert.deepEqual(
				[...requests].sort(),
				[
					"/src/broken.ts",
					"/src/broken.ts",
					entry,
					entry,
					"/src/main.ts?t=1",
				].sort(),
			);
		});

		it("leaves the line unchanged when the module fails to load", async () => {
			const line = `at onTap (http://localhost:${port}/src/broken.ts:1:1) at x (http://localhost:${port}/src/gone.ts:1:1)`;
			assert.equal(await prepareAndRemap("ios", line), `${line}\n`);
			assert.deepEqual([...requests].sort(), [
				"/src/broken.ts",
				"/src/gone.ts",
			]);
		});
	});

	describe("Vite dev server over https", () => {
		// Neither 127.0.0.1, where requests go, nor any other name a device
		// might use.
		const serverCert = createCert("ns-log-maps-server", {
			dnsNames: ["localhost"],
			ipAddresses: ["10.0.2.2"],
		});
		const otherCert = createCert("ns-log-maps-other", {
			dnsNames: ["localhost"],
			ipAddresses: ["10.0.2.2"],
		});
		const MAIN_JS = `export function onTap(){console.log("tapped");throw new Error("boom")}\n`;
		let server: https.Server;
		let port: number;
		let requests: string[];

		const certFile = (cert: string) => {
			const certPath = path.join(projectDir, "cert.pem");
			writeFile(certPath, cert);
			return certPath;
		};
		const frame = (host: string, stamp = 1) => {
			const { line, column } = locate(MAIN_JS, "throw");
			return `at onTap (https://${host}:${port}/src/main.ts?t=${stamp}:${line}:${column + 1})`;
		};
		const prepareAndRemap = async (line: string) => {
			const options = { logLevel: "info", projectDir };
			await service.prepareOriginalFileLocations("ios", line, options);
			return service.replaceWithOriginalFileLocations("ios", line, options);
		};
		const traceOutput = () =>
			testInjector.resolve<LoggerStub>("logger").traceOutput;

		beforeAll(async () => {
			const routes: IDictionary<string> = {
				"/src/main.ts?t=1": `${MAIN_JS}//# sourceMappingURL=main.ts.map\n`,
				"/src/main.ts?t=2": `${MAIN_JS}//# sourceMappingURL=main.ts.map\n`,
				"/src/main.ts.map": createMap(
					MAIN_JS,
					[{ source: "main.ts", code: MAIN_TS }],
					[
						["export function onTap", "export function onTap", 0],
						["throw", "throw", 0],
					],
				),
			};
			server = https.createServer(
				{ key: serverCert.key, cert: serverCert.cert },
				(req, res) => {
					requests.push(req.url);
					res.statusCode = routes[req.url] ? 200 : 404;
					res.end(routes[req.url] ?? "not found");
				},
			);
			await new Promise<void>((resolve) =>
				server.listen(0, "127.0.0.1", () => resolve()),
			);
			port = (server.address() as AddressInfo).port;
		});

		afterAll(async () => {
			await new Promise((resolve) => server.close(resolve));
		});

		beforeEach(() => {
			requests = [];
		});

		it("maps a frame once the server's certificate verifies under the device's host", async () => {
			service.setDevServer(port, {
				https: true,
				root: projectDir,
				certPath: certFile(serverCert.cert),
			});
			for (const [stamp, host] of ["localhost", "10.0.2.2"].entries()) {
				assert.equal(
					await prepareAndRemap(frame(host, stamp + 1)),
					`at onTap (${originalLocation("src/main.ts", MAIN_TS, "throw")})\n`,
					host,
				);
			}
			assert.deepEqual(requests, [
				"/src/main.ts?t=1",
				"/src/main.ts.map",
				"/src/main.ts?t=2",
				"/src/main.ts.map",
			]);
		});

		it("fetches nothing without a certificate to verify the server with", async () => {
			for (const certPath of [
				undefined,
				path.join(projectDir, "missing.pem"),
			]) {
				service.setDevServer(port, { https: true, root: projectDir, certPath });
				const line = frame("localhost");
				assert.isNull(
					service.prepareOriginalFileLocations("ios", line, {
						logLevel: "info",
						projectDir,
					}),
				);
				assert.equal(
					service.replaceWithOriginalFileLocations("ios", line, {
						logLevel: "info",
						projectDir,
					}),
					`${line}\n`,
				);
			}
			assert.deepEqual(requests, []);
			assert.lengthOf(traceOutput().match(/dev server on port/g), 2);
		});

		it("leaves the frame unmapped when the certificate does not verify", async () => {
			service.setDevServer(port, {
				https: true,
				root: projectDir,
				certPath: certFile(otherCert.cert),
			});
			const line = frame("localhost");
			assert.equal(await prepareAndRemap(line), `${line}\n`);
			assert.match(
				traceOutput(),
				/^Unable to load the source map.*self[- ]signed certificate/m,
			);
			assert.deepEqual(requests, []);
		});

		it("leaves the frame unmapped when the device's host is not in the certificate", async () => {
			service.setDevServer(port, {
				https: true,
				root: projectDir,
				certPath: certFile(serverCert.cert),
			});
			for (const [stamp, host] of ["127.0.0.1", "app.localhost"].entries()) {
				const line = frame(host, stamp + 1);
				assert.equal(await prepareAndRemap(line), `${line}\n`, host);
			}
			assert.lengthOf(
				traceOutput().match(/^Unable to load the source map.*altnames.*$/gm),
				2,
			);
			assert.deepEqual(requests, []);
		});

		describe("with a certificate issued by a CA", () => {
			const issuer = createCert("ns-log-maps-ca", { isCa: true });
			const otherIssuer = createCert("ns-log-maps-other-ca", { isCa: true });
			const leaf = createCert("ns-log-maps-leaf", {
				dnsNames: ["localhost"],
				issuer,
			});
			const otherLeaf = createCert("ns-log-maps-leaf", {
				dnsNames: ["localhost"],
				issuer: otherIssuer,
			});

			beforeAll(() => {
				server.setSecureContext({ key: leaf.key, cert: leaf.cert });
			});

			afterAll(() => {
				server.setSecureContext({
					key: serverCert.key,
					cert: serverCert.cert,
				});
			});

			it("maps a frame with only the server's own certificate to verify it", async () => {
				service.setDevServer(port, {
					https: true,
					root: projectDir,
					certPath: certFile(leaf.cert),
				});
				assert.equal(
					await prepareAndRemap(frame("localhost")),
					`at onTap (${originalLocation("src/main.ts", MAIN_TS, "throw")})\n`,
				);
				assert.deepEqual(requests, ["/src/main.ts?t=1", "/src/main.ts.map"]);
			});

			it("leaves the frame unmapped with a certificate another CA issued", async () => {
				service.setDevServer(port, {
					https: true,
					root: projectDir,
					certPath: certFile(otherLeaf.cert),
				});
				const line = frame("localhost");
				assert.equal(await prepareAndRemap(line), `${line}\n`);
				assert.match(
					traceOutput(),
					/^Unable to load the source map.*unable to get local issuer certificate/m,
				);
				assert.deepEqual(requests, []);
			});
		});
	});
});
