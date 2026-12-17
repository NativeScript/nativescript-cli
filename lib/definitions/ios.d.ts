import { IOSBuildData } from "../data/build-data";
import { IProjectData, IBuildConfig } from "./project";
import { IPlatformData } from "./platform";
import { ISpawnResult } from "../common/declarations";
import type { SPMPbxprojService } from "../contracts/internal/spm-pbxproj-service";

declare global {
	interface IiOSSigningService {
		setupSigningForDevice(
			projectRoot: string,
			projectData: IProjectData,
			buildConfig: IOSBuildData,
		): Promise<void>;
		setupSigningFromTeam(
			projectRoot: string,
			projectData: IProjectData,
			teamId: string,
		): Promise<void>;
		setupSigningFromProvision(
			projectRoot: string,
			projectData: IProjectData,
			provision?: string,
			mobileProvisionData?: any,
		): Promise<void>;
		/** The certificate identity that the given provisioning profile signs with. */
		getManualSigningIdentity(
			projectData: IProjectData,
			provision: string,
		): Promise<string>;
	}

	interface IXcodebuildService {
		buildForMac(
			platformData: IPlatformData,
			projectData: IProjectData,
			buildConfig: IBuildConfig,
		): Promise<void>;
		buildForSimulator(
			platformData: IPlatformData,
			projectData: IProjectData,
			buildConfig: IBuildConfig,
		): Promise<void>;
		buildForDevice(
			platformData: IPlatformData,
			projectData: IProjectData,
			buildConfig: IBuildConfig,
		): Promise<string>;
		buildForAppStore(
			platformData: IPlatformData,
			projectData: IProjectData,
			buildConfig: IBuildConfig,
		): Promise<string>;
	}

	interface IosSPMPackageBase {
		name: string;
		/** Swift product names to link from the package. */
		libs: string[];
		/**
		 * Optional: if the project has additional targets (widgets, watch apps,
		 * extensions...) list their names here to link the package with them too.
		 */
		targets?: string[];
		/**
		 * Products built as dynamic libraries (`.library(type: .dynamic)`) must
		 * also be copied into the app bundle. Lists the subset of `libs` to
		 * embed; a dynamic product that is linked but not embedded fails in dyld
		 * at launch on devices. App extensions and frameworks listed in `targets`
		 * only link these products and load them from the app's bundle.
		 */
		embed?: string[];
	}

	/** A package resolved from a git remote at a version, range, branch or revision. */
	interface IosRemoteSPMPackage extends IosSPMPackageBase {
		repositoryURL: string;
		version: string;
	}

	/** A package resolved from a directory on disk. */
	interface IosLocalSPMPackage extends IosSPMPackageBase {
		path: string;
	}

	type IosSPMPackage = IosRemoteSPMPackage | IosLocalSPMPackage;

	/** One package linked into one target of the Xcode project. */
	interface IosSPMPackageAssignment {
		targetName: string;
		package: IosSPMPackage;
	}

	/** @deprecated Kept so existing annotations compile; use the {@link SPMPbxprojService} contract. */
	interface ISPMPbxprojService extends SPMPbxprojService {}

	interface ISPMService {
		applySPMPackages(
			platformData: IPlatformData,
			projectData: IProjectData,
			pluginSpmPackages?: IosSPMPackage[],
		);
		getSPMPackages(
			projectData: IProjectData,
			platform: string,
		): IosSPMPackage[];
		resolveSPMDependencies(
			platformData: IPlatformData,
			projectData: IProjectData,
			options?: { showProgress?: boolean },
		): Promise<void>;
		ensureSPMDependenciesResolved(
			platformData: IPlatformData,
			projectData: IProjectData,
		): Promise<void>;
	}

	interface IXcodebuildArgsService {
		getBuildForMacArgs(
			platformData: IPlatformData,
			projectData: IProjectData,
			buildConfig: IBuildConfig,
		): Promise<string[]>;
		getBuildForSimulatorArgs(
			platformData: IPlatformData,
			projectData: IProjectData,
			buildConfig: IBuildConfig,
		): Promise<string[]>;
		getBuildForDeviceArgs(
			platformData: IPlatformData,
			projectData: IProjectData,
			buildConfig: IBuildConfig,
		): Promise<string[]>;
		getXcodeProjectArgs(
			platformData: IPlatformData,
			projectData: IProjectData,
		): string[];
		shouldArchiveDeviceBuild(
			buildConfig: IBuildConfig & { buildForAppStore?: boolean },
		): boolean;
	}

	interface IXcodebuildCommandService {
		executeCommand(
			args: string[],
			options: IXcodebuildCommandOptions,
		): Promise<ISpawnResult>;
	}

	interface IXcodebuildCommandOptions {
		message?: string;
		cwd: string;
		stdio?: string;
		spawnOptions?: any;
		/**
		 * When provided, xcodebuild's output is piped (rather than inherited) and
		 * forwarded here so the caller can render its own progress UI (e.g. a
		 * spinner for Swift Package resolution/download activity).
		 */
		onProgress?: (chunk: { data: string; pipe: string }) => void;
	}

	interface IExportOptionsPlistService {
		createDevelopmentExportOptionsPlist(
			archivePath: string,
			projectData: IProjectData,
			buildConfig: IBuildConfig,
		): Promise<IExportOptionsPlistOutput>;
		createDistributionExportOptionsPlist(
			projectRoot: string,
			projectData: IProjectData,
			buildConfig: IBuildConfig,
		): Promise<IExportOptionsPlistOutput>;
	}

	interface IExportOptionsPlistOutput {
		exportFileDir: string;
		exportFilePath: string;
		exportOptionsPlistFilePath: string;
	}
}
