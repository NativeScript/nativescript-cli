import * as pacote from "pacote";
import * as tar from "tar";
import * as path from "path";
import * as _ from "lodash";
import { cache } from "../common/decorators";
import { INpmConfigService, INodePackageManager } from "../declarations";
import { IProxyService, IFileSystem } from "../common/declarations";
import { IInjector } from "../common/definitions/yok";
import { injector } from "../common/yok";
import { Arborist } from "@npmcli/arborist";

export class PacoteService implements IPacoteService {
	constructor(
		private $fs: IFileSystem,
		private $injector: IInjector,
		private $logger: ILogger,
		private $npmConfigService: INpmConfigService,
		private $proxyService: IProxyService,
	) {}

	@cache()
	public get $packageManager(): INodePackageManager {
		// need to be resolved here due to cyclic dependency
		return this.$injector.resolve("packageManager");
	}

	public async manifest(
		packageName: string,
		options?: IPacoteManifestOptions,
	): Promise<any> {
		this.$logger.trace(
			`Calling pacoteService.manifest for packageName: '${packageName}' and options: `,
			options,
		);
		const manifestOptions: IPacoteBaseOptions =
			await this.getPacoteBaseOptions();

		if (options) {
			_.extend(manifestOptions, options);
		}

		packageName = this.getRealPackageName(packageName);
		this.$logger.trace(
			`Calling pacote.manifest for packageName: ${packageName} and manifestOptions:`,
			manifestOptions,
		);
		const result = await pacote.manifest(packageName, manifestOptions);

		this.$logger.trace("pacote.manifest result:", result);

		return result;
	}

	public async extractPackage(
		packageName: string,
		destinationDirectory: string,
		options?: IPacoteExtractOptions,
	): Promise<void> {
		this.$logger.trace(
			`Calling pacoteService.extractPackage for packageName: '${packageName}', destinationDir: '${destinationDirectory}' and options: ${options}`,
		);
		// strip: 1 drops the leading `package/` directory of an npm tarball
		const extractOptions = {
			strip: 1,
			cwd: destinationDirectory,
			...options,
		};

		packageName = this.getRealPackageName(packageName);
		const pacoteOptions = await this.getPacoteBaseOptions();

		let source: Uint8Array;
		try {
			source = await pacote.tarball(packageName, pacoteOptions);
		} catch (err) {
			this.$logger.trace(
				`Error while fetching the tarball of ${packageName}. Error is ${err}`,
			);
			throw err;
		}

		this.$logger.trace(
			`Extracting tarball with options: ${JSON.stringify(extractOptions, null, 2)}`,
		);
		try {
			await tar.x({ ...extractOptions, input: source });
		} catch (err) {
			this.$logger.trace(
				`Error while extracting the tarball of ${packageName}. Error is ${err}`,
			);
			throw err;
		}

		this.$logger.trace(
			`Successfully extracted '${packageName}' to ${destinationDirectory}`,
		);
	}

	private async getPacoteBaseOptions(): Promise<IPacoteBaseOptions> {
		// In case `ns create myapp --template https://github.com/NativeScript/template-hello-world.git` command is executed, pacote module throws an error if cache option is not provided.
		const cachePath = await this.$packageManager.getCachePath();

		// Add NPM Configuration to our Manifest options
		const npmConfig = this.$npmConfigService.getConfig();
		const pacoteOptions = _.extend(npmConfig, { cache: cachePath, Arborist });
		const proxySettings = await this.$proxyService.getCache();
		if (proxySettings) {
			_.extend(pacoteOptions, proxySettings);
		}

		return pacoteOptions;
	}

	private getRealPackageName(packageName: string): string {
		if (this.$fs.exists(packageName)) {
			this.$logger.trace(
				`Will resolve the full path to package ${packageName}.`,
			);
			packageName = path.resolve(packageName);
		}

		return packageName;
	}
}
injector.register("pacoteService", PacoteService);
