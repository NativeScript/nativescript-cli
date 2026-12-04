import * as os from "os";
import * as semver from "semver";
import { IDictionary } from "../../common/declarations";
import { inject } from "../../common/di";
import { ChildProcess } from "../../contracts/child-process";
import { FileSystem } from "../../contracts/file-system";
import { HostInfo } from "../../contracts/host-info";
import { IOSDeviceTunnelService } from "../../contracts/internal/ios-device-tunnel-service";
import { Logger } from "../../contracts/logger";
import { TempService } from "../../contracts/temp-service";
import { ICleanupService } from "../../definitions/cleanup-service";
import { DeviceConnectionType } from "../../constants";
import type * as child_process from "child_process";

/** Long enough to outlive any dev session; devicectl's default is 300 s. */
const HOLD_SECONDS = 365 * 24 * 60 * 60;

interface ICoreDeviceConnection {
	transportType?: string;
	tunnelState?: string;
	tunnelIPAddress?: string;
}

interface ITunnel {
	holder?: child_process.ChildProcess;
	address: Promise<string | null>;
	closed: boolean;
}

export class IOSDeviceTunnelServiceImpl implements IOSDeviceTunnelService {
	private childProcess = inject(ChildProcess);
	private cleanupService = inject<ICleanupService>("cleanupService");
	private fs = inject(FileSystem);
	private hostInfo = inject(HostInfo);
	private logger = inject(Logger);
	private mobileHelper = inject<Mobile.IMobileHelper>("mobileHelper");
	private tempService = inject(TempService);

	private tunnels: IDictionary<ITunnel> = {};
	private hostAddresses: IDictionary<string> = {};
	private tunnelLostListeners: ((deviceIdentifier: string) => void)[] = [];
	private tunnelReadyTimeoutMs = 10000;
	private tunnelPollIntervalMs = 500;
	private listTimeoutMs = 10000;

	public open(device: Mobile.IDevice): Promise<string | null> {
		const id = device.deviceInfo.identifier;
		if (!this.tunnels[id]) {
			const tunnel: ITunnel = {
				address: null,
				closed: false,
			};
			this.tunnels[id] = tunnel;
			tunnel.address = this.openCore(device, tunnel).catch((err): null => {
				this.logger.trace(`Unable to open the USB tunnel to ${id}: ${err}`);
				this.stopHolder(tunnel);
				return null;
			});
		}
		return this.tunnels[id].address;
	}

	public getHostAddress(deviceIdentifier: string): string | undefined {
		return this.hostAddresses[deviceIdentifier];
	}

	public onTunnelLost(listener: (deviceIdentifier: string) => void): void {
		this.tunnelLostListeners.push(listener);
	}

	public async close(deviceIdentifier: string): Promise<void> {
		const tunnel = this.tunnels[deviceIdentifier];
		if (!tunnel) {
			return;
		}
		delete this.tunnels[deviceIdentifier];
		delete this.hostAddresses[deviceIdentifier];
		tunnel.closed = true;
		this.stopHolder(tunnel);
		await tunnel.address;
	}

	private async openCore(
		device: Mobile.IDevice,
		tunnel: ITunnel,
	): Promise<string | null> {
		const id = device.deviceInfo.identifier;
		const ineligible = this.getIneligibilityReason(device);
		if (ineligible) {
			this.logger.trace(`Not using a USB tunnel for ${id}: ${ineligible}.`);
			return null;
		}

		const jsonPath = await this.tempService.path({
			prefix: "ns-devicectl-",
			suffix: ".json",
		});
		const connection = await this.getConnection(id, jsonPath);
		if (connection?.transportType !== "wired") {
			this.logger.trace(
				`Not using a USB tunnel for ${id}: devicectl reports ${connection ? `transport ${connection.transportType}` : "no such device"}.`,
			);
			return null;
		}

		tunnel.holder = this.startHolder(id, tunnel);
		const deviceAddress = await this.waitForTunnel(id, jsonPath, tunnel);
		const hostAddress =
			deviceAddress && this.findLocalTunnelAddress(deviceAddress);
		if (!hostAddress) {
			this.logger.trace(
				`Not using a USB tunnel for ${id}: ${deviceAddress ? `no local address on the tunnel to ${deviceAddress}` : "the tunnel did not come up"}.`,
			);
			this.stopHolder(tunnel);
			return null;
		}
		if (tunnel.closed) {
			return null;
		}

		this.hostAddresses[id] = hostAddress;
		this.logger.info(
			`Using the USB tunnel to ${device.deviceInfo.displayName} (Mac address ${hostAddress}) for the Vite dev server.`,
		);
		return hostAddress;
	}

	private getIneligibilityReason(device: Mobile.IDevice): string | null {
		const { deviceInfo } = device;
		if (!this.hostInfo.isDarwin) {
			return "not on macOS";
		}
		if (device.isEmulator) {
			return "it is a simulator";
		}
		if (!deviceInfo.connectionTypes?.includes(DeviceConnectionType.USB)) {
			return "it is not connected over USB";
		}
		const version = semver.coerce(deviceInfo.version);
		if (
			this.mobileHelper.isiOSPlatform(deviceInfo.platform) &&
			(!version || semver.major(version) < 17)
		) {
			return `iOS ${deviceInfo.version} has no CoreDevice tunnel`;
		}
		return null;
	}

	private async getConnection(
		deviceIdentifier: string,
		jsonPath: string,
		timeoutMs = this.listTimeoutMs,
	): Promise<ICoreDeviceConnection | null> {
		// A wedged CoreDevice service can leave devicectl running indefinitely.
		const result = await this.childProcess.trySpawnFromCloseEvent(
			"xcrun",
			["devicectl", "list", "devices", "--quiet", "--json-output", jsonPath],
			{},
			{
				throwError: false,
				timeout: Math.max(1, Math.min(this.listTimeoutMs, timeoutMs)),
			},
		);
		if (result.exitCode !== 0 || !this.fs.exists(jsonPath)) {
			return null;
		}
		const devices: any[] = this.fs.readJson(jsonPath)?.result?.devices || [];
		const match = devices.find(
			(d) => d?.hardwareProperties?.udid === deviceIdentifier,
		);
		return match ? match.connectionProperties || {} : null;
	}

	private startHolder(
		deviceIdentifier: string,
		tunnel: ITunnel,
	): child_process.ChildProcess {
		const holder = this.childProcess.spawn(
			"xcrun",
			[
				"devicectl",
				"device",
				"notification",
				"observe",
				"--device",
				deviceIdentifier,
				"--name",
				"org.nativescript.cli.usb-tunnel",
				"--session-timeout",
				String(HOLD_SECONDS),
				"--timeout",
				String(HOLD_SECONDS + 60),
				"--quiet",
			],
			{ stdio: "ignore" },
		);
		holder.on("error", (err: Error) =>
			this.logger.trace(`USB tunnel holder for ${deviceIdentifier}: ${err}`),
		);
		holder.once("exit", () => {
			if (holder.pid) {
				this.cleanupService
					.removeKillProcess(holder.pid.toString())
					.catch((err) => this.logger.trace(`removeKillProcess: ${err}`));
			}
			if (tunnel.closed || tunnel.holder !== holder) {
				return;
			}
			tunnel.holder = undefined;
			tunnel.address.then((address) => {
				if (!address || tunnel.closed) {
					return;
				}
				tunnel.closed = true;
				if (this.tunnels[deviceIdentifier] === tunnel) {
					delete this.tunnels[deviceIdentifier];
					delete this.hostAddresses[deviceIdentifier];
				}
				this.logger.warn(
					`The USB tunnel to ${deviceIdentifier} closed, so the app can no longer reach the Vite dev server at ${address}.`,
				);
				for (const listener of this.tunnelLostListeners) {
					listener(deviceIdentifier);
				}
			});
		});
		if (holder.pid) {
			this.cleanupService
				.addKillProcess(holder.pid.toString())
				.catch((err) => this.logger.trace(`addKillProcess: ${err}`));
		}
		return holder;
	}

	private async waitForTunnel(
		deviceIdentifier: string,
		jsonPath: string,
		tunnel: ITunnel,
	): Promise<string | null> {
		const deadline = Date.now() + this.tunnelReadyTimeoutMs;
		while (tunnel.holder && !tunnel.closed && Date.now() < deadline) {
			const connection = await this.getConnection(
				deviceIdentifier,
				jsonPath,
				deadline - Date.now(),
			);
			if (
				connection?.tunnelState === "connected" &&
				connection.tunnelIPAddress
			) {
				return connection.tunnelIPAddress;
			}
			await new Promise((resolve) =>
				setTimeout(resolve, this.tunnelPollIntervalMs),
			);
		}
		return null;
	}

	/**
	 * devicectl reports the device's end of the tunnel; the Mac's end is the
	 * local interface address in the same subnet.
	 */
	private findLocalTunnelAddress(deviceAddress: string): string | null {
		const device = parseIPv6(deviceAddress);
		if (!device) {
			return null;
		}
		for (const entries of Object.values(this.getNetworkInterfaces())) {
			for (const entry of entries || []) {
				const local = parseIPv6(entry.address);
				const mask = parseIPv6(entry.netmask);
				if (
					!local ||
					!mask ||
					entry.address.includes("%") ||
					local.every((group, i) => group === device[i])
				) {
					continue;
				}
				if (
					local.every((group, i) => (group & mask[i]) === (device[i] & mask[i]))
				) {
					return entry.address;
				}
			}
		}
		return null;
	}

	protected getNetworkInterfaces(): NodeJS.Dict<os.NetworkInterfaceInfo[]> {
		return os.networkInterfaces();
	}

	private stopHolder(tunnel: ITunnel): void {
		const holder = tunnel.holder;
		tunnel.holder = undefined;
		if (holder && holder.exitCode === null && holder.signalCode === null) {
			holder.kill();
		}
	}
}

/** The eight 16-bit groups of an IPv6 address, or null for anything else. */
function parseIPv6(address: string): number[] | null {
	if (!address || !address.includes(":") || address.includes(".")) {
		return null;
	}
	const [head, tail, ...rest] = address.split("%")[0].split("::");
	if (rest.length) {
		return null;
	}
	const toGroups = (part: string) =>
		part ? part.split(":").map((g) => parseInt(g, 16)) : [];
	const left = toGroups(head);
	const right = toGroups(tail);
	const missing = 8 - left.length - right.length;
	if (tail === undefined ? missing !== 0 : missing < 1) {
		return null;
	}
	const groups = [
		...left,
		...new Array(Math.max(missing, 0)).fill(0),
		...right,
	];
	return groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
		? groups
		: null;
}
