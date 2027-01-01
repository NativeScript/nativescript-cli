import { EventEmitter } from "events";
import { getPropertyName } from "../helpers";
import { IDictionary } from "../declarations";
import { IOSLogChunkStitcher, isIOSRuntimeLogEntry } from "./ios/ios-log-entry";

export abstract class DeviceLogProviderBase
	extends EventEmitter
	implements Mobile.IDeviceLogProvider
{
	protected devicesLogOptions: IDictionary<Mobile.IDeviceLogOptions> = {};
	private iOSLogChunkStitcher = new IOSLogChunkStitcher();
	/** Per device: the remapped data still waiting on a source map, in log order. */
	private remapQueues: IDictionary<Promise<void>> = {};

	constructor(
		protected $logFilter: Mobile.ILogFilter,
		protected $logger: ILogger,
		protected $logSourceMapService: Mobile.ILogSourceMapService,
	) {
		super();
	}

	public async setSourceFileLocation(
		pathToOriginalFile: string,
	): Promise<void> {
		try {
			await this.$logSourceMapService.setSourceMapConsumerForFile(
				pathToOriginalFile,
			);
		} catch (err) {
			this.$logger.trace("Error while trying to set source map file", err);
		}
	}

	/**
	 * Remaps `data` to original source locations and passes the result to
	 * `emit`. Synchronous unless a source map has to be fetched; a device's
	 * data is emitted in the order it was logged either way.
	 */
	protected remapAndEmit(
		platform: string,
		data: string,
		loggingOptions: Mobile.IDeviceLogOptions,
		deviceIdentifier: string,
		emit: (remapped: string) => void,
	): void {
		// The device's options object changes in place, e.g. when an app stops,
		// while this line may still wait behind a fetch.
		const options = loggingOptions && { ...loggingOptions };
		let pending: Promise<void> | null = null;
		try {
			pending = this.$logSourceMapService.prepareOriginalFileLocations?.(
				platform,
				data,
				options,
			);
		} catch (err) {
			this.$logger.trace("Unable to prepare source maps for a log", err);
		}

		const remapAndEmitNow = () => {
			let remapped = data;
			try {
				remapped = this.$logSourceMapService.replaceWithOriginalFileLocations(
					platform,
					data,
					options,
				);
			} catch (err) {
				this.$logger.trace("Unable to remap a device log", err);
			}
			emit(remapped);
		};

		const queued = this.remapQueues[deviceIdentifier];
		if (!pending && !queued) {
			remapAndEmitNow();
			return;
		}

		const next = (queued || Promise.resolve())
			.then(() => pending)
			.then(remapAndEmitNow)
			.catch((err) => this.$logger.trace("Unable to emit a device log", err))
			.then(() => {
				if (this.remapQueues[deviceIdentifier] === next) {
					delete this.remapQueues[deviceIdentifier];
				}
			});
		this.remapQueues[deviceIdentifier] = next;
	}

	public abstract logData(
		lineText: string,
		platform: string,
		deviceIdentifier: string,
	): void;

	public abstract logEntry(
		entry: Mobile.IiOSLogEntry,
		platform: string,
		deviceIdentifier: string,
	): void;

	public abstract setLogLevel(
		logLevel: string,
		deviceIdentifier?: string,
	): void;

	protected stitchIOSLogEntry(
		entry: Mobile.IiOSLogEntry,
		deviceIdentifier: string,
		emit: (entry: Mobile.IiOSLogEntry) => void,
	): void {
		if (!isIOSRuntimeLogEntry(entry)) {
			emit(entry);
			return;
		}

		this.iOSLogChunkStitcher.add(
			`${deviceIdentifier}:${entry.pid}`,
			entry,
			emit,
		);
	}

	public setApplicationPidForDevice(
		deviceIdentifier: string,
		pid: string,
	): void {
		this.setDeviceLogOptionsProperty(
			deviceIdentifier,
			(deviceLogOptions: Mobile.IDeviceLogOptions) =>
				deviceLogOptions.applicationPid,
			pid,
		);
	}

	public setApplicationIdForDevice(deviceIdentifier: string, appId: string) {
		this.setDeviceLogOptionsProperty(
			deviceIdentifier,
			(deviceLogOptions: Mobile.IDeviceLogOptions) =>
				deviceLogOptions.applicationId,
			appId,
		);
	}

	public setProjectNameForDevice(
		deviceIdentifier: string,
		projectName: string,
	): void {
		this.setDeviceLogOptionsProperty(
			deviceIdentifier,
			(deviceLogOptions: Mobile.IDeviceLogOptions) =>
				deviceLogOptions.projectName,
			projectName,
		);
	}

	public setProjectDirForDevice(
		deviceIdentifier: string,
		projectDir: string,
	): void {
		this.setDeviceLogOptionsProperty(
			deviceIdentifier,
			(deviceLogOptions: Mobile.IDeviceLogOptions) =>
				deviceLogOptions.projectDir,
			projectDir,
		);
	}

	protected setDefaultLogLevelForDevice(deviceIdentifier: string): void {
		const logLevel =
			(this.devicesLogOptions[deviceIdentifier] &&
				this.devicesLogOptions[deviceIdentifier].logLevel) ||
			this.$logFilter.loggingLevel;
		this.setLogLevel(logLevel, deviceIdentifier);
	}

	protected getApplicationPidForDevice(deviceIdentifier: string): string {
		return (
			this.devicesLogOptions[deviceIdentifier] &&
			this.devicesLogOptions[deviceIdentifier].applicationPid
		);
	}

	public getProjectNameForDevice(deviceIdentifier: string): string {
		return (
			this.devicesLogOptions[deviceIdentifier] &&
			this.devicesLogOptions[deviceIdentifier].projectName
		);
	}

	getApplicationIdForDevice(deviceIdentifier: string) {
		return (
			this.devicesLogOptions[deviceIdentifier] &&
			this.devicesLogOptions[deviceIdentifier].applicationId
		);
	}

	protected getDeviceLogOptionsForDevice(
		deviceIdentifier: string,
	): Mobile.IDeviceLogOptions {
		const loggingOptions = this.devicesLogOptions[deviceIdentifier];
		if (!loggingOptions) {
			this.setDefaultLogLevelForDevice(deviceIdentifier);
		}

		return this.devicesLogOptions[deviceIdentifier];
	}

	protected setDeviceLogOptionsProperty(
		deviceIdentifier: string,
		propNameFunction: Function,
		propertyValue: string | boolean,
	): void {
		const propertyName = getPropertyName(propNameFunction);

		if (propertyName) {
			this.devicesLogOptions[deviceIdentifier] =
				this.devicesLogOptions[deviceIdentifier] ||
				<Mobile.IDeviceLogOptions>{};
			this.devicesLogOptions[deviceIdentifier][propertyName] = propertyValue;
		}
	}
}
