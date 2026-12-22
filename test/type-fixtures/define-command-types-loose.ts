/**
 * The repo's own build runs without strictNullChecks, where `undefined` is
 * assignable to every type; these pin that inferred params keep their types
 * there too.
 */

import { Command, defineCommand } from "../../lib/common/define-command";

type IsExact<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
		? true
		: false;

const expectExactType = <T extends true>(): void => undefined;

defineCommand({
	name: "typefixture|loose-params",
	params: [
		{ name: "platform", required: true },
		{ name: "template" },
		{ name: "extra", variadic: true },
	],
	run(ctx) {
		expectExactType<IsExact<typeof ctx.params.platform, string>>();
		expectExactType<IsExact<typeof ctx.params.template, string>>();
		expectExactType<IsExact<typeof ctx.params.extra, string[]>>();
	},
});

export class LooseClassCommand extends Command({
	name: "typefixture|loose-class",
	params: [{ name: "platform", required: true }],
}) {
	run(): void {
		expectExactType<IsExact<typeof this.context.params.platform, string>>();
	}
}
