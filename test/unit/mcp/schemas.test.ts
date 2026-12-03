import { describe, expect, it } from "vitest";
import { describeOption } from "../../../src/mcp/schemas";

describe("describeOption", () => {
	it("should return the trimmed description without a default", () => {
		expect(describeOption({ description: "The protocol to use.\n" })).toBe(
			"The protocol to use.",
		);
	});

	it("should add the default value", () => {
		expect(describeOption({ description: "The number of packets.\n", default: 3 })).toBe(
			"The number of packets. Default: 3.",
		);
	});

	it("should add a false default value", () => {
		expect(describeOption({ description: "Trace the query.", default: false })).toBe(
			"Trace the query. Default: false.",
		);
	});
});
