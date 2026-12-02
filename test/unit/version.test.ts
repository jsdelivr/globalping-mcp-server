import { describe, it, expect } from "vitest";
import packageJson from "../../package.json";
import geminiExtension from "../../gemini-extension.json";
import serverJson from "../../server.json";

describe("version", () => {
	it("is the same in all manifests", () => {
		expect(geminiExtension.version).toBe(packageJson.version);
		expect(serverJson.version).toBe(packageJson.version);
	});
});
