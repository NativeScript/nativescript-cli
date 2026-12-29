import { assert } from "chai";
import { Yok } from "../../../lib/common/yok";
import { IInjector } from "../../../lib/common/definitions/yok";
import { provide } from "../../../lib/common/di";
import { Errors, Logger } from "../../../lib/contracts";
import { DevServerOriginService } from "../../../lib/contracts/internal/dev-server-origin-service";
import { IOSDeviceTunnelService } from "../../../lib/contracts/internal/ios-device-tunnel-service";
import {
	chooseDevServerOrigin,
	DevServerOriginServiceImpl,
	formatDevServerOrigin,
	guessLanAddress,
	isDevServerHttps,
	IDevServerOriginInputs,
} from "../../../lib/services/bundler/dev-server-origin-service";
import { ErrorsStub, LoggerStub } from "../../stubs";

const lan = "192.168.1.10";

function origin(inputs: Partial<IDevServerOriginInputs>): string {
	return chooseDevServerOrigin({
		port: 5173,
		isAndroid: false,
		isEmulator: false,
		lanAddress: lan,
		...inputs,
	});
}

describe("chooseDevServerOrigin", () => {
	describe("with NS_HMR_HOST", () => {
		const cases: [string, string][] = [
			["dev.example.test", "http://dev.example.test:5173"],
			["dev.example.test:8443", "http://dev.example.test:8443"],
			["10.0.0.5", "http://10.0.0.5:5173"],
			["fd6f:72e:8d34::2", "http://[fd6f:72e:8d34::2]:5173"],
			["[fd6f:72e:8d34::2]", "http://[fd6f:72e:8d34::2]:5173"],
			["[fd6f:72e:8d34::2]:8080", "http://[fd6f:72e:8d34::2]:8080"],
			["  dev.example.test  ", "http://dev.example.test:5173"],
		];
		for (const [envHost, expected] of cases) {
			it(`uses "${envHost}" for every kind of device`, () => {
				for (const isAndroid of [true, false]) {
					for (const isEmulator of [true, false]) {
						assert.equal(
							origin({
								envHost,
								isAndroid,
								isEmulator,
								adbReverse: true,
								tunnelAddress: "fd00::2",
							}),
							expected,
						);
					}
				}
			});
		}

		it("ignores an empty or blank value", () => {
			assert.equal(
				origin({ envHost: "", isAndroid: true, adbReverse: true }),
				"http://127.0.0.1:5173",
			);
			assert.equal(
				origin({ envHost: "   ", isAndroid: true, adbReverse: true }),
				"http://127.0.0.1:5173",
			);
		});
	});

	it("uses the loopback on Android when adb reverse works", () => {
		assert.equal(
			origin({ isAndroid: true, isEmulator: false, adbReverse: true }),
			"http://127.0.0.1:5173",
		);
		assert.equal(
			origin({ isAndroid: true, isEmulator: true, adbReverse: true }),
			"http://127.0.0.1:5173",
		);
	});

	it("uses 10.0.2.2 on an Android emulator without adb reverse", () => {
		assert.equal(
			origin({ isAndroid: true, isEmulator: true }),
			"http://10.0.2.2:5173",
		);
	});

	it("uses the loopback on a HarmonyOS device when its port is forwarded", () => {
		assert.equal(origin({ adbReverse: true }), "http://127.0.0.1:5173");
	});

	it("uses the loopback on an iOS simulator", () => {
		assert.equal(
			origin({ isEmulator: true, tunnelAddress: "fd00::2" }),
			"http://127.0.0.1:5173",
		);
	});

	it("uses the Mac's tunnel address, bracketed, on a physical iOS device", () => {
		assert.equal(
			origin({ tunnelAddress: "fd6f:72e:8d34::2" }),
			"http://[fd6f:72e:8d34::2]:5173",
		);
	});

	it("uses the LAN address on a physical device with no other route", () => {
		assert.equal(origin({}), `http://${lan}:5173`);
		assert.equal(origin({ isAndroid: true }), `http://${lan}:5173`);
	});

	it("falls back to the loopback without a LAN address", () => {
		assert.equal(origin({ lanAddress: undefined }), "http://127.0.0.1:5173");
	});

	it("uses the loopback for an app on the dev machine itself, even preferring the LAN", () => {
		assert.equal(origin({ runsOnHost: true }), "http://127.0.0.1:5173");
		assert.equal(
			origin({ runsOnHost: true, preferLan: true }),
			"http://127.0.0.1:5173",
		);
		assert.equal(
			origin({ runsOnHost: true, envHost: "10.0.0.5" }),
			"http://10.0.0.5:5173",
		);
	});

	describe("when the user prefers the LAN address", () => {
		it("gives it to every device, whatever route it has", () => {
			for (const inputs of [
				{ isAndroid: true, isEmulator: true, adbReverse: true },
				{ isAndroid: true, isEmulator: true },
				{ isEmulator: true },
				{ tunnelAddress: "fd00::2" },
			]) {
				assert.equal(
					origin({ ...inputs, preferLan: true }),
					`http://${lan}:5173`,
				);
			}
		});

		it("still yields to NS_HMR_HOST", () => {
			assert.equal(
				origin({ preferLan: true, envHost: "dev.example.test" }),
				"http://dev.example.test:5173",
			);
		});

		it("falls back to the usual route without a LAN address", () => {
			assert.equal(
				origin({
					preferLan: true,
					lanAddress: undefined,
					isAndroid: true,
					isEmulator: true,
				}),
				"http://10.0.2.2:5173",
			);
		});
	});

	it("uses https when the dev server serves it", () => {
		assert.equal(
			origin({ https: true, tunnelAddress: "fd00::2" }),
			"https://[fd00::2]:5173",
		);
		assert.equal(
			origin({ https: true, envHost: "dev.example.test:8443" }),
			"https://dev.example.test:8443",
		);
	});

	it("uses the platform's port", () => {
		assert.equal(
			origin({ port: 5174, isEmulator: true }),
			"http://127.0.0.1:5174",
		);
	});
});

describe("formatDevServerOrigin", () => {
	it("uses the platform's port when a bracketed host's suffix is not a port", () => {
		assert.equal(
			formatDevServerOrigin("[::1]:notaport", 5173),
			"http://[::1]:5173",
		);
	});

	it("brackets a bare IPv6 address with an embedded IPv4 part", () => {
		assert.equal(
			formatDevServerOrigin("::ffff:192.168.1.10", 5173),
			"http://[::ffff:192.168.1.10]:5173",
		);
	});
});

describe("isDevServerHttps", () => {
	it("follows NS_HTTPS the way @nativescript/vite reads it", () => {
		assert.isTrue(isDevServerHttps({ NS_HTTPS: "1" }));
		assert.isTrue(isDevServerHttps({ NS_HTTPS: "true" }));
		assert.isFalse(isDevServerHttps({ NS_HTTPS: "yes" }));
		assert.isFalse(isDevServerHttps({ NS_HTTPS: "0" }));
		assert.isFalse(isDevServerHttps({}));
	});
});

describe("guessLanAddress", () => {
	it("returns the first external, non-link-local IPv4 address", () => {
		assert.equal(
			guessLanAddress(<any>{
				lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
				awdl0: [{ address: "169.254.10.2", family: "IPv4", internal: false }],
				utun4: [{ address: "fd00::2", family: "IPv6", internal: false }],
				en0: [{ address: "192.168.1.10", family: 4, internal: false }],
				en1: [{ address: "10.0.0.7", family: "IPv4", internal: false }],
			}),
			"192.168.1.10",
		);
	});

	it("returns nothing when no interface qualifies", () => {
		assert.isUndefined(
			guessLanAddress(<any>{
				lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
				utun4: [{ address: "fd00::2", family: "IPv6", internal: false }],
			}),
		);
	});
});

describe("DevServerOriginService", () => {
	const previousHost = process.env.NS_HMR_HOST;
	const previousHttps = process.env.NS_HTTPS;
	const previousPreferLan = process.env.NS_HMR_PREFER_LAN_HOST;
	let service: DevServerOriginServiceImpl;
	let tunnelAddresses: Record<string, string>;
	let interfaces: object;
	let warnings: string[];

	const device = (
		identifier: string,
		platform: string,
		isEmulator = false,
	): Mobile.IDevice =>
		<any>{
			deviceInfo: { identifier, platform, displayName: identifier },
			isEmulator,
		};

	beforeEach(() => {
		delete process.env.NS_HMR_HOST;
		delete process.env.NS_HTTPS;
		delete process.env.NS_HMR_PREFER_LAN_HOST;
		tunnelAddresses = {};
		warnings = [];
		interfaces = {
			en0: [{ address: lan, family: "IPv4", internal: false }],
		};

		const injector: IInjector = new Yok();
		const logger = new LoggerStub();
		logger.warn = (message: string) => {
			warnings.push(message);
		};
		injector.register([
			{ provide: Logger, useValue: logger },
			{ provide: Errors, useClass: ErrorsStub },
		]);
		injector.register("mobileHelper", {
			isAndroidPlatform: (platform: string) =>
				platform.toLowerCase() === "android",
			isWindowsPlatform: (platform: string) =>
				platform.toLowerCase() === "windows",
			isLinuxPlatform: (platform: string) => platform.toLowerCase() === "linux",
		});
		injector.register("viteHmrPortService", {
			getPort: async (platform: string) =>
				platform === "android" ? 5174 : 5173,
		});
		injector.register({
			provide: IOSDeviceTunnelService,
			useValue: {
				getHostAddress: (id: string) => tunnelAddresses[id],
			},
		});
		injector.register(
			provide(DevServerOriginService, DevServerOriginServiceImpl),
		);
		service = <DevServerOriginServiceImpl>injector.get(DevServerOriginService);
		(<any>service).getNetworkInterfaces = () => interfaces;
	});

	afterEach(() => {
		if (previousHost === undefined) {
			delete process.env.NS_HMR_HOST;
		} else {
			process.env.NS_HMR_HOST = previousHost;
		}
		if (previousHttps === undefined) {
			delete process.env.NS_HTTPS;
		} else {
			process.env.NS_HTTPS = previousHttps;
		}
		if (previousPreferLan === undefined) {
			delete process.env.NS_HMR_PREFER_LAN_HOST;
		} else {
			process.env.NS_HMR_PREFER_LAN_HOST = previousPreferLan;
		}
	});

	for (const platform of ["Windows", "Linux"]) {
		it(`gives a ${platform} app the loopback without a warning`, async () => {
			tunnelAddresses["local"] = "fd00::2";

			assert.equal(
				await service.chooseOrigin(device("local", platform)),
				"http://127.0.0.1:5173",
			);
			interfaces = {};
			await service.chooseOrigin(device("local", platform));
			assert.deepEqual(warnings, []);
		});
	}

	it("gives a device with a network address this machine's address on the route to it", async () => {
		const asked: string[] = [];
		(<any>service).getLocalAddressTowards = async (host: string) => {
			asked.push(host);
			return host ? "192.168.0.20" : undefined;
		};
		interfaces = {
			vEthernet: [{ address: "172.20.0.1", family: "IPv4", internal: false }],
			en0: [{ address: lan, family: "IPv4", internal: false }],
		};

		assert.equal(
			await service.chooseOrigin(<any>{
				...device("console", "Xbox"),
				networkAddress: "192.168.0.134",
			}),
			"http://192.168.0.20:5173",
		);
		assert.deepEqual(asked, ["192.168.0.134"]);
		assert.equal(
			await service.chooseOrigin(device("phone", "iOS")),
			"http://172.20.0.1:5173",
		);
	});

	it("finds the local address on the route to a host", async () => {
		assert.equal(
			await (<any>service).getLocalAddressTowards("127.0.0.1"),
			"127.0.0.1",
		);
		assert.isUndefined(await (<any>service).getLocalAddressTowards(undefined));
	});

	it("reads NS_HMR_PREFER_LAN_HOST from the environment", async () => {
		process.env.NS_HMR_PREFER_LAN_HOST = "1";

		assert.equal(
			await service.chooseOrigin(device("emulator-5554", "Android", true), {
				adbReverse: true,
			}),
			`http://${lan}:5174`,
		);
	});

	it("writes an https origin when NS_HTTPS is set", async () => {
		process.env.NS_HTTPS = "1";

		assert.equal(
			await service.chooseOrigin(device("sim", "iOS", true)),
			"https://127.0.0.1:5173",
		);
	});

	it("keeps one URL-safe token per platform", () => {
		const ios = service.getToken("ios");

		assert.match(ios, /^[A-Za-z0-9_-]{32}$/);
		assert.equal(service.getToken("iOS"), ios);
		assert.notEqual(service.getToken("android"), ios);
	});

	it("writes the chosen origin and the platform's token into the device's file", async () => {
		tunnelAddresses.phone = "fd6f:72e:8d34::2";

		const chosen = await service.chooseOrigin(device("phone", "iOS"));

		assert.equal(chosen, "http://[fd6f:72e:8d34::2]:5173");
		assert.equal(service.getOrigin("phone"), chosen);
		assert.deepEqual(JSON.parse(service.getDevServerFile("phone")), {
			origin: "http://[fd6f:72e:8d34::2]:5173",
			token: service.getToken("ios"),
		});
	});

	it("keeps each device's origin apart", async () => {
		tunnelAddresses.first = "fd00::1";
		tunnelAddresses.second = "fd00::2";

		await service.chooseOrigin(device("first", "iOS"));
		await service.chooseOrigin(device("second", "iOS"));
		await service.chooseOrigin(device("emulator-5554", "Android", true), {
			adbReverse: true,
		});

		assert.equal(service.getOrigin("first"), "http://[fd00::1]:5173");
		assert.equal(service.getOrigin("second"), "http://[fd00::2]:5173");
		assert.equal(service.getOrigin("emulator-5554"), "http://127.0.0.1:5174");
	});

	it("follows the tunnel's current state when chosen again", async () => {
		tunnelAddresses.phone = "fd00::1";
		await service.chooseOrigin(device("phone", "iOS"));

		delete tunnelAddresses.phone;

		assert.equal(
			await service.chooseOrigin(device("phone", "iOS")),
			`http://${lan}:5173`,
		);
	});

	it("uses NS_HMR_HOST from the environment", async () => {
		process.env.NS_HMR_HOST = "dev.example.test";
		tunnelAddresses.phone = "fd00::1";

		assert.equal(
			await service.chooseOrigin(device("phone", "iOS")),
			"http://dev.example.test:5173",
		);
	});

	it("has no file for a device it chose nothing for, or forgot", async () => {
		assert.isNull(service.getDevServerFile("phone"));

		await service.chooseOrigin(device("sim", "iOS", true));
		service.forget("sim");

		assert.isNull(service.getDevServerFile("sim"));
		assert.isUndefined(service.getOrigin("sim"));
	});

	it("warns when a physical device has no route but a missing LAN address", async () => {
		interfaces = {};

		await service.chooseOrigin(device("sim", "iOS", true));
		assert.isEmpty(warnings);

		await service.chooseOrigin(device("phone", "iOS"));
		assert.lengthOf(warnings, 1);
		assert.include(warnings[0], "NS_HMR_HOST");
	});
});
