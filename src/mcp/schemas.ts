import { z } from "zod";

type ApiOption = { description: string; default?: string | number | boolean };

// Returns the description of an API option, with its default value.
export function describeOption({ description, default: value }: ApiOption): string {
	return value === undefined ? description.trim() : `${description.trim()} Default: ${value}.`;
}

// Returns the schema of an API option with a fixed set of values.
export function enumOption<const T extends readonly [string | number, ...(string | number)[]]>(
	option: ApiOption & { enum: T },
) {
	return z.literal(option.enum).optional().describe(describeOption(option));
}

// Returns the schema of an integer API option, with its limits.
export function integerOption(option: ApiOption & { minimum: number; maximum: number }) {
	return z
		.number()
		.int()
		.min(option.minimum)
		.max(option.maximum)
		.optional()
		.describe(describeOption(option));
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
