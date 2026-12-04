import { Yok } from "../../lib/common/yok";
import { assert, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import { PacoteService } from "../../lib/services/pacote-service";
import { LoggerStub } from "../stubs";
import * as sinon from "sinon";
import * as _ from "lodash";
import * as fs from "fs";
import * as os from "os";
import { NpmConfigService } from "../../lib/services/npm-config-service";
import { IDictionary, IProxySettings } from "../../lib/common/declarations";
import { IInjector } from "../../lib/common/definitions/yok";
import { Arborist } from "@npmcli/arborist";
import * as pacote from "pacote";
import * as tar from "tar";
const path = require("path");

use(chaiAsPromised);

let defaultPacoteOpts: IPacoteBaseOptions = null;
let isNpmConfigSet = false;
let npmConfig: IDictionary<any> = null;
const packageName = "testPackage";
const fullPath = `/Users/username/${packageName}`;
const errorMessage = "error message";
const proxySettings: IProxySettings = {
	hostname: "hostname",
	proxy: "proxy",
	port: "8888",
	rejectUnauthorized: true,
	username: null,
	password: null,
};

interface ITestSetup {
	isLocalPackage?: boolean;
	useProxySettings?: boolean;
	npmGetCachePathError?: Error;
}

interface ITestCase extends ITestSetup {
	manifestOptions?: IPacoteManifestOptions;
	additionalExtractOpts?: IPacoteExtractOptions;
	name: string;
	expectedPackageName?: string;
}

const createTestInjector = (opts?: ITestSetup): IInjector => {
	opts = opts || {};
	const testInjector = new Yok();
	// Each `npm config` read recomputes `before` from `min-release-age`, so
	// read it once and share it, keeping expectations comparable.
	if (!isNpmConfigSet) {
		npmConfig = new NpmConfigService().getConfig();
		defaultPacoteOpts = { ...npmConfig, Arborist };
		isNpmConfigSet = true;
	}
	testInjector.register("npmConfigService", {
		getConfig: (): IDictionary<any> => ({ ...npmConfig }),
	});

	const npmCachePath = defaultPacoteOpts["cache"];

	testInjector.register("logger", LoggerStub);
	testInjector.register("pacoteService", PacoteService);
	testInjector.register("fs", {
		exists: (p: string): boolean => opts.isLocalPackage,
	});

	testInjector.register("proxyService", {
		getCache: async (): Promise<IProxySettings> =>
			opts.useProxySettings ? proxySettings : null,
	});
	testInjector.register("packageManager", {
		getCachePath: async (): Promise<string> => {
			if (opts.npmGetCachePathError) {
				throw opts.npmGetCachePathError;
			}

			return npmCachePath;
		},
	});
	testInjector.register("npm", {
		getCachePath: async (): Promise<string> => {
			if (opts.npmGetCachePathError) {
				throw opts.npmGetCachePathError;
			}

			return npmCachePath;
		},
	});

	return testInjector;
};

describe("pacoteService", () => {
	const manifestResult: any = {};
	const manifestOptions: IPacoteManifestOptions = { fullMetadata: true };
	let sandboxInstance: sinon.SinonSandbox = null;
	let manifestStub: sinon.SinonStub = null;
	let tarballStreamStub: sinon.SinonStub = null;

	beforeEach(() => {
		sandboxInstance = sinon.createSandbox();
		manifestStub = sandboxInstance
			.stub(pacote, "manifest")
			.returns(Promise.resolve(manifestResult));
		tarballStreamStub = sandboxInstance.stub(pacote, "tarball");
		sandboxInstance.stub(fs, "stat").callsFake((path, cb: any) => {
			cb(null, { isDirectory: () => true });
		});
	});

	afterEach(() => {
		sandboxInstance.restore();
	});

	const setupTest = (opts?: ITestSetup): IPacoteService => {
		opts = opts || {};

		const testInjector = createTestInjector(opts);

		if (opts.isLocalPackage) {
			const oldPath = path.resolve;
			sandboxInstance.stub(path, "resolve").callsFake((value: string) => {
				if (value === packageName) {
					return fullPath;
				}
				return oldPath(value);
			});
		}

		return testInjector.resolve<IPacoteService>("pacoteService");
	};

	describe("manifest", () => {
		describe("calls pacote.manifest", () => {
			const testData: ITestCase[] = [
				{
					name: "with 'cache' only when no opts are passed",
					expectedPackageName: packageName,
				},
				{
					name: "with 'cache' and passed options",
					manifestOptions,
					expectedPackageName: packageName,
				},
				{
					name: "with 'cache' and proxy settings",
					useProxySettings: true,
					expectedPackageName: packageName,
				},
				{
					name: "with 'cache', passed options and proxy settings when proxy is configured",
					manifestOptions,
					useProxySettings: true,
					expectedPackageName: packageName,
				},
				{
					name: "with full path to file when it is local one",
					isLocalPackage: true,
					expectedPackageName: fullPath,
				},
				{
					name: "with full path to file, 'cache' and passed options when local path is passed",
					manifestOptions,
					isLocalPackage: true,
					expectedPackageName: fullPath,
				},
				{
					name: "with full path to file, 'cache' and proxy settings when proxy is configured",
					manifestOptions,
					isLocalPackage: true,
					useProxySettings: true,
					expectedPackageName: fullPath,
				},
				{
					name: "with full path to file, 'cache', passed options and proxy settings when proxy is configured and local path is passed",
					manifestOptions,
					useProxySettings: true,
					isLocalPackage: true,
					expectedPackageName: fullPath,
				},
			];

			testData.forEach((testCase) => {
				it(testCase.name, async () => {
					const pacoteService = setupTest(testCase);
					const result = await pacoteService.manifest(
						packageName,
						testCase.manifestOptions,
					);

					const expectedArgs = [
						testCase.expectedPackageName,
						_.extend(
							{},
							defaultPacoteOpts,
							testCase.manifestOptions || {},
							testCase.useProxySettings ? proxySettings : {},
						),
					];

					assert.equal(result, manifestResult);
					assert.deepStrictEqual(manifestStub.firstCall.args, expectedArgs);
				});
			});
		});

		it("fails with npm error when unable to get npm cache", async () => {
			const npmGetCachePathError = new Error("npm error");
			const pacoteService = setupTest({ npmGetCachePathError });
			await assert.isRejected(
				pacoteService.manifest(packageName, null),
				npmGetCachePathError.message,
			);
		});
	});

	describe("extractPackage", () => {
		let workDir: string = null;
		let destinationDir: string = null;

		const packTarball = (files: IDictionary<string>): Buffer => {
			const sourceDir = path.join(workDir, "source");
			for (const [name, contents] of Object.entries(files)) {
				const filePath = path.join(sourceDir, "package", name);
				fs.mkdirSync(path.dirname(filePath), { recursive: true });
				fs.writeFileSync(filePath, contents);
			}

			return Buffer.concat([
				...tar.createSync({ cwd: sourceDir }, ["package"]),
			]);
		};

		beforeEach(() => {
			workDir = fs.mkdtempSync(path.join(os.tmpdir(), "pacote-service-"));
			destinationDir = path.join(workDir, "destination");
			fs.mkdirSync(destinationDir);
			tarballStreamStub.resolves(
				packTarball({ "package.json": "{}", "lib/index.js": "" }),
			);
		});

		afterEach(() => {
			fs.rmSync(workDir, { recursive: true, force: true });
		});

		it("extracts the package contents without the leading package directory", async () => {
			const pacoteService = setupTest();

			await pacoteService.extractPackage(packageName, destinationDir);

			assert.deepStrictEqual(fs.readdirSync(destinationDir).sort(), [
				"lib",
				"package.json",
			]);
			assert.isTrue(
				fs.existsSync(path.join(destinationDir, "lib", "index.js")),
			);
		});

		it("skips the entries the filter option rejects", async () => {
			const pacoteService = setupTest();

			await pacoteService.extractPackage(packageName, destinationDir, {
				filter: (p: string) => !p.startsWith("package/lib"),
			});

			assert.deepStrictEqual(fs.readdirSync(destinationDir), ["package.json"]);
		});

		it("fails with the error of pacote.tarball", async () => {
			const pacoteService = setupTest();
			tarballStreamStub.rejects(new Error(errorMessage));

			await assert.isRejected(
				pacoteService.extractPackage(packageName, destinationDir),
				errorMessage,
			);
		});

		it("fails when the tarball cannot be extracted", async () => {
			const pacoteService = setupTest();
			tarballStreamStub.resolves(Buffer.alloc(1024, "not a tarball"));

			await assert.isRejected(
				pacoteService.extractPackage(packageName, destinationDir),
			);
		});

		describe("passes correct options to pacote.tarball", () => {
			const testData: ITestCase[] = [
				{
					name: "when proxy is not set",
					expectedPackageName: packageName,
				},
				{
					name: "when proxy is not set and a local path is passed",
					isLocalPackage: true,
					expectedPackageName: fullPath,
				},
				{
					name: "when proxy is set",
					useProxySettings: true,
					expectedPackageName: packageName,
				},
				{
					name: "when proxy is set and a local path is passed",
					useProxySettings: true,
					isLocalPackage: true,
					expectedPackageName: fullPath,
				},
			];

			testData.forEach((testCase) => {
				it(testCase.name, async () => {
					const pacoteService = setupTest(testCase);

					await pacoteService.extractPackage(packageName, destinationDir);

					const expectedArgs = [
						testCase.expectedPackageName,
						_.extend(
							{},
							defaultPacoteOpts,
							testCase.useProxySettings ? proxySettings : {},
						),
					];

					assert.deepStrictEqual(
						tarballStreamStub.firstCall.args,
						expectedArgs,
					);
				});
			});
		});
	});
});
