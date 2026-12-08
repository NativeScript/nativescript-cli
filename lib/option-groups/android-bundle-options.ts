import { booleanOption, defineOptions } from "../common/define-command";

export const AndroidBundleOptions = defineOptions({
	aab: booleanOption(),
});
