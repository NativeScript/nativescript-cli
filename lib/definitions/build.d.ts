import { IHasAndroidBundle, IApplicationPackage } from "../declarations";
import { IProjectData } from "./project";
import {
	IValidBuildOutputData,
	IPlatformData,
	IBuildOutputOptions,
	IBuildInfo,
} from "./platform";

interface IBuildData extends IPrepareData {
	device?: string;
	_device?: Mobile.IDevice;
	emulator?: boolean;
	clean: boolean;
	buildForDevice?: boolean;
	buildForMac?: boolean;
	buildForAppStore?: boolean;
	buildOutputStdio?: string;
	outputPath?: string;
	copyTo?: string;
}

interface IiOSBuildData extends IBuildData {
	teamId: string;
	provision: string;
	mobileProvisionData: any;
	buildForAppStore: boolean;
	iCloudContainerEnvironment: string;
}

interface IAndroidBuildData
	extends IBuildData, IAndroidSigningData, IHasAndroidBundle {
	gradleFlavor?: string;
	gradlePath?: string;
	gradleArgs?: string;
	hostProjectPath?: string;
}

interface IAndroidSigningData {
	keyStoreAlias: string;
	keyStorePath: string;
	keyStoreAliasPassword: string;
	keyStorePassword: string;
}

interface IBuildController {
	prepareAndBuild(buildData: IBuildData): Promise<string>;
	build(buildData: IBuildData): Promise<string>;
	buildIfNeeded(buildData: IBuildData): Promise<string>;
	shouldBuild(buildData: IBuildData): Promise<boolean>;
}

interface IBuildDataService {
	getBuildData(projectDir: string, platform: string, data: any): IBuildData;
}

interface IBuildArtifactsService {
	getAllAppPackages(
		buildOutputPath: string,
		validBuildOutputData: IValidBuildOutputData,
	): IApplicationPackage[];
	getLatestAppPackagePath(
		platformData: IPlatformData,
		buildOutputOptions: IBuildOutputOptions,
	): Promise<string>;
	copyLatestAppPackage(
		targetPath: string,
		platformData: IPlatformData,
		buildOutputOptions: IBuildOutputOptions,
	): void;
}

interface IBuildInfoFileService {
	getLocalBuildInfo(
		platformData: IPlatformData,
		buildData: IBuildData,
	): IBuildInfo;
	getDeviceBuildInfo(
		device: Mobile.IDevice,
		projectData: IProjectData,
	): Promise<IBuildInfo>;
	saveLocalBuildInfo(
		platformData: IPlatformData,
		buildInfoFileDirname: string,
	): void;
	saveDeviceBuildInfo(
		device: Mobile.IDevice,
		projectData: IProjectData,
		outputFilePath: string,
	): Promise<void>;
}
