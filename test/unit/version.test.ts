import { describe, expect, it } from "vitest";
import geminiExtension from "../../gemini-extension.json";
import packageJson from "../../package.json";
import serverJson from "../../server.json";

describe("version", () => {
	it("is the same in all manifests", () => {
		expect(geminiExtension.version).toBe(packageJson.version);
		expect(serverJson.version).toBe(packageJson.version);
	});
});
