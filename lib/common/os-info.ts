import * as os from "os";
import { OsInfo } from "../contracts/internal/os-info";
import { provide } from "./di";
import { injector } from "./yok";

export class OsInfoImpl implements OsInfo {
	public type(): string {
		return os.type();
	}

	public release(): string {
		return os.release();
	}

	public arch(): string {
		return os.arch();
	}

	public platform(): string {
		return os.platform();
	}
}

injector.register(provide(OsInfo, OsInfoImpl));
