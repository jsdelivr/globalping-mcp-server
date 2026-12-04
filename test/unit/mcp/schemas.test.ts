import { describe, expect, it } from "vitest";
import { describeOption, enumOption } from "../../../src/mcp/schemas";

describe("describeOption", () => {
	it("should return the description without a default", () => {
		expect(describeOption({ description: "The protocol to use." })).toBe(
			"The protocol to use.",
		);
	});

	it("should add the default value", () => {
		expect(describeOption({ description: "The number of packets.", default: 3 })).toBe(
			"The number of packets. Default: 3.",
		);
	});

	it("should add a false default value", () => {
		expect(describeOption({ description: "Trace the query.", default: false })).toBe(
			"Trace the query. Default: false.",
		);
	});
});

describe("enumOption", () => {
	it("should merge the parts of allOf, the last one first", () => {
		const schema = enumOption({
			allOf: [
				{ description: "The IP version.", enum: [4, 6], default: 4 },
				{ description: "The IP version of the resolver." },
				{ default: 6 },
			],
		});

		expect(schema.description).toBe("The IP version of the resolver. Default: 6.");
		expect(schema.parse(6)).toBe(6);
		expect(() => schema.parse(5)).toThrow();
	});

	it("should override the parts of allOf with the fields next to it", () => {
		const schema = enumOption({
			description: "The IP version of the resolver.",
			allOf: [{ description: "The IP version.", enum: [4, 6], default: 4 }],
		});

		expect(schema.description).toBe("The IP version of the resolver. Default: 4.");
	});
});
