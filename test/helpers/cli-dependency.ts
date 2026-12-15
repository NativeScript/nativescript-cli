import { assert } from "chai";
import {
	addCliDependency,
	getCliDependencyVersion,
} from "../../lib/helpers/cli-dependency";
import { LoggerStub } from "../stubs";

const createOptions = (
	runningVersion: string,
	tags: Record<string, string>,
	published: string[],
) => ({
	runningVersion,
	packageManager: {
		getTagVersion: async (name: string, tag: string) => tags[tag],
	},
	pacoteService: {
		manifest: async (spec: string) => {
			if (!published.includes(spec)) {
				throw new Error(`${spec} not found`);
			}
			return {};
		},
	} as IPacoteService,
	logger: new LoggerStub() as any,
});

describe("cli-dependency", () => {
	it("follows the tag", async () => {
		assert.deepStrictEqual(
			await getCliDependencyVersion({
				...createOptions("9.0.0", { latest: "9.1.0" }, []),
			}),
			{ version: "9.1.0", spec: "~9.1.0" },
		);
	});

	it("is raised to the running CLI when that is newer and published", async () => {
		assert.deepStrictEqual(
			await getCliDependencyVersion(
				createOptions("9.2.0", { latest: "9.1.0" }, ["nativescript@9.2.0"]),
			),
			{ version: "9.2.0", spec: "~9.2.0" },
		);
	});

	it("is not raised to an unpublished running CLI", async () => {
		assert.deepStrictEqual(
			await getCliDependencyVersion(
				createOptions("9.2.0", { latest: "9.1.0" }, []),
			),
			{ version: "9.1.0", spec: "~9.1.0" },
		);
	});

	it("pins a prerelease exactly", async () => {
		assert.deepStrictEqual(
			await getCliDependencyVersion({
				...createOptions("9.0.0", { next: "9.2.0-next.1" }, []),
				tag: "next",
			}),
			{ version: "9.2.0-next.1", spec: "9.2.0-next.1" },
		);
	});

	it("gives nothing for a tag the CLI does not have", async () => {
		assert.isUndefined(
			await getCliDependencyVersion({
				...createOptions("9.0.0", {}, ["nativescript@9.0.0"]),
				tag: "jsc",
			}),
		);
	});

	describe("addCliDependency", () => {
		it("adds the CLI to devDependencies", async () => {
			const packageJson: any = { devDependencies: { typescript: "~5.7.0" } };

			assert.strictEqual(
				await addCliDependency(
					packageJson,
					createOptions("9.0.0", { latest: "9.1.0" }, []),
				),
				"~9.1.0",
			);
			assert.deepStrictEqual(packageJson.devDependencies, {
				typescript: "~5.7.0",
				nativescript: "~9.1.0",
			});
		});

		it("keeps a version the project already lists", async () => {
			const packageJson: any = { dependencies: { nativescript: "8.0.0" } };

			assert.isUndefined(
				await addCliDependency(
					packageJson,
					createOptions("9.0.0", { latest: "9.1.0" }, []),
				),
			);
			assert.isUndefined(packageJson.devDependencies);
		});
	});
});
