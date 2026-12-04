import { z } from "zod";

type ApiOption = { description: string; default?: string | number | boolean };

// A schema with "allOf" has its parts merged. A later part overrides an earlier one,
// and the fields next to "allOf" override all parts.
type Schema<T> = T | ({ allOf: readonly Partial<T>[] } & Partial<T>);

function merge<T extends object>(schema: Schema<T>): T {
	if (!("allOf" in schema)) {
		return schema;
	}

	const { allOf, ...rest } = schema;
	return Object.assign({}, ...allOf, rest);
}

export function describeOption(option: Schema<ApiOption>): string {
	const { description, default: value } = merge(option);
	return value === undefined ? description : `${description} Default: ${value}.`;
}

export function enumOption<const T extends readonly [string | number, ...(string | number)[]]>(
	option: Schema<ApiOption & { enum: T }>,
) {
	return z.literal(merge(option).enum).optional().describe(describeOption(option));
}

export function integerOption(option: Schema<ApiOption & { minimum: number; maximum: number }>) {
	const { minimum, maximum } = merge(option);
	return z.number().int().min(minimum).max(maximum).optional().describe(describeOption(option));
}

export const locationsSchema = z
	.union([z.array(z.string()), z.string()])
	.optional()
	.describe(
		"Where to run the test from: a location or an array of locations. A location is a continent name ('Europe'), country ('US'), US state ('US-NY'), city ('London+UK'), network or ASN ('Comcast', 'AS7922'), cloud region ('aws-eu-west-1') or tag ('eyeball-network' for end-user networks, 'datacenter-network'). Use '+' to join up to 4 conditions that must all match: 'Berlin+DE+eyeball-network'. Probes are split between the locations of an array. Without locations, or with 'world', probes are picked from all over the world. Use the ID of a previous measurement, alone, to run on the same probes.",
	);
export const limitSchema = z
	.number()
	.int()
	.min(1)
	.max(100)
	.optional()
	.describe(
		"Number of probes to use (default: 3 or one per location, max: 100). Higher limits provide more diverse results when using 'world' location.",
	);
export const outputSchema = z
	.enum(["summary", "full"])
	.optional()
	.describe(
		"How much to return for each probe. 'full': all parsed details of every probe. 'summary': one line per probe. Default: 'full', or 'summary' when the full output is longer than 30000 characters.",
	);
