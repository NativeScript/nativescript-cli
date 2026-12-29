import { PrepareData } from "./prepare-data";
import { IiOSBuildData, IBuildData } from "../definitions/build";

export class BuildData extends PrepareData implements IBuildData {
	public device?: string;
	public _device?: Mobile.IDevice;
	public emulator?: boolean;
	public clean: boolean;
	public buildForDevice?: boolean;
	public buildForMac?: boolean;
	public buildOutputStdio?: string;
	public outputPath?: string;
	public copyTo?: string;

	constructor(projectDir: string, platform: string, data: any) {
		super(projectDir, platform, data);

		this.device = data.device;
		this._device = data?._device;
		this.emulator = data.emulator;
		this.clean = data.clean;
		this.buildForDevice = data.buildForDevice || data.forDevice;
		this.buildForMac = data.buildForMac;
		this.buildOutputStdio = data.buildOutputStdio;
		this.outputPath = data.outputPath;
		this.copyTo = data.copyTo;
	}
}

export class IOSBuildData extends BuildData implements IiOSBuildData {
	public teamId: string;
	public provision: string;
	public mobileProvisionData: any;
	public buildForAppStore: boolean;
	public iCloudContainerEnvironment: string;
	public hostProjectPath: string;

	constructor(projectDir: string, platform: string, data: any) {
		super(projectDir, platform, data);

		this.teamId = data.teamId;
		this.provision = data.provision;
		this.mobileProvisionData = data.mobileProvisionData;
		this.buildForAppStore = data.buildForAppStore;
		this.iCloudContainerEnvironment = data.iCloudContainerEnvironment;
		this.hostProjectPath = data.hostProjectPath;
	}
}

export class LinuxBuildData extends BuildData {
	public arch?: string;
	public sourceProtect?: boolean;
	public sourceProtectKeyHex?: string;

	constructor(projectDir: string, platform: string, data: any) {
		super(projectDir, platform, data);
		this.arch = data.arch ?? data._device?.arch;
		this.sourceProtect = data.sourceProtect;
		this.sourceProtectKeyHex = data.sourceProtectKeyHex;
	}
}

export class WindowsBuildData extends BuildData {
	public certificate: string;
	public certificatePassword: string;
	public certificateThumbprint: string;
	public storeUpload: boolean;
	public msixBundle: boolean;
	public msi: boolean;
	public nsis: boolean;
	public architectures: string[];
	public sourceProtect: boolean;
	public sourceProtectKeyHex: string;

	constructor(projectDir: string, platform: string, data: any) {
		super(projectDir, platform, data);

		this.certificate = data.certificate;
		this.certificatePassword = data.certificatePassword;
		this.certificateThumbprint = data.certificateThumbprint;
		this.storeUpload = data.storeUpload;
		this.msixBundle = data.msixBundle || data.msixbundle;
		this.msi = data.msi;
		this.nsis = data.nsis;
		this.architectures = data.arch
			? [data.arch]
			: (data.architectures ?? ["x64"]);
		this.sourceProtect = data.sourceProtect;
		this.sourceProtectKeyHex = data.sourceProtectKeyHex;
	}
}

export class AndroidBuildData extends BuildData {
	public keyStoreAlias: string;
	public keyStorePath: string;
	public keyStoreAliasPassword: string;
	public keyStorePassword: string;
	public androidBundle: boolean;
	public gradleFlavor: string;
	public gradlePath: string;
	public gradleArgs: string;
	public hostProjectPath: string;

	constructor(projectDir: string, platform: string, data: any) {
		super(projectDir, platform, data);

		this.keyStoreAlias = data.keyStoreAlias;
		this.keyStorePath = data.keyStorePath;
		this.keyStoreAliasPassword = data.keyStoreAliasPassword;
		this.keyStorePassword = data.keyStorePassword;
		this.androidBundle = data.androidBundle || data.aab;
		this.gradleFlavor = data.gradleFlavor;
		this.gradlePath = data.gradlePath;
		this.gradleArgs = data.gradleArgs;
		this.hostProjectPath = data.hostProjectPath;
	}
}
