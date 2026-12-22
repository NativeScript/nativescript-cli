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
		this.buildForAppStore = data.buildForAppStore || data.forAppstore;
		// tvOS App Store archives get device signing set up before archiving.
		// iOS ones archive with the signing already in the Xcode project.
		if (this.buildForAppStore && platform?.toLowerCase() === "tvos") {
			this.buildForDevice = true;
		}
		this.iCloudContainerEnvironment = data.iCloudContainerEnvironment;
		this.hostProjectPath = data.hostProjectPath;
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
