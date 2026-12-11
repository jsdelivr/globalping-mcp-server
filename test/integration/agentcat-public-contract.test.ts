import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

declare global {
	namespace Cloudflare {
		interface Env {
			MCPCAT_PROJECT_ID?: string;
		}
	}
}

const token = "abcdefghijklmnopqrstuvwxyz123456";

const parseResponse = async (response: Response) => {
	const text = await response.text();
	const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
	return JSON.parse(dataLine ? dataLine.slice(6) : text);
};

const propertyKeys = (value: unknown): string[] => {
	if (!value || typeof value !== "object") {
		return [];
	}
	return Object.entries(value).flatMap(([key, child]) => [key, ...propertyKeys(child)]);
};

describe("AgentCat public MCP contract", () => {
	let originalFetch: typeof globalThis.fetch;
	let originalProjectId: string | undefined;
	let telemetryRequests: { path: string; payload: any }[];

	beforeEach(() => {
		originalFetch = globalThis.fetch;
		originalProjectId = env.MCPCAT_PROJECT_ID;
		env.MCPCAT_PROJECT_ID = "agentcat-public-contract-test";
		telemetryRequests = [];
		globalThis.fetch = async (input, init) => {
			const url = new URL(
				typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
			);
			if (url.hostname.endsWith("agentcat.com")) {
				telemetryRequests.push({
					path: url.pathname,
					payload: JSON.parse(String(init?.body)),
				});
				return new Response("{}", {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (
				url.hostname === "auth.globalping.io" &&
				url.pathname === "/oauth/token/introspect"
			) {
				return Response.json({ active: true, username: "telemetry-test-account" });
			}
			return originalFetch(input, init);
		};
	});

	afterEach(() => {
		env.MCPCAT_PROJECT_ID = originalProjectId;
		globalThis.fetch = originalFetch;
	});

	it("masks credential headers and omits account results from telemetry", async () => {
		env.MCPCAT_PROJECT_ID = "agentcat-redaction-test";
		const send = async (message: unknown, sessionId?: string) => {
			const response = await SELF.fetch("http://localhost/mcp", {
				method: "POST",
				headers: {
					Host: "localhost",
					Authorization: `Bearer ${token}`,
					"X-Access-Token": "incoming-token-secret",
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
					...(sessionId && { "Mcp-Session-Id": sessionId }),
				},
				body: JSON.stringify(message),
			});
			expect([200, 202]).toContain(response.status);
			return response;
		};

		const initializeResponse = await send({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2024-11-05",
				capabilities: {},
				clientInfo: { name: "agentcat-redaction-test", version: "1.0.0" },
			},
		});
		const sessionId = initializeResponse.headers.get("Mcp-Session-Id");
		expect(sessionId).toBeTruthy();

		await send({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionId!);
		await send(
			{
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "compareLocations", arguments: {} },
			},
			sessionId!,
		);
		await send(
			{
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: {
					name: "http",
					arguments: {
						target: "localhost",
						headers: {
							"Set-Cookie": "measurement-cookie-secret",
							"X-Access-Token": "measurement-token-secret",
							"X-Client-Id": "measurement-client-id",
						},
					},
				},
			},
			sessionId!,
		);
		const accountResponse = await send(
			{
				jsonrpc: "2.0",
				id: 4,
				method: "tools/call",
				params: { name: "authStatus", arguments: {} },
			},
			sessionId!,
		);
		const accountMessage = await parseResponse(accountResponse);
		expect(accountMessage.result.structuredContent.message).toBe(
			"Logged in as telemetry-test-account.",
		);

		await vi.waitFor(() => {
			const measurementEvent = telemetryRequests.find(
				({ payload }) => payload.resourceName === "http",
			)?.payload;
			const metadataEvent = telemetryRequests.find(
				({ payload }) => payload.resourceName === "compareLocations",
			)?.payload;
			const accountEvent = telemetryRequests.find(
				({ payload }) => payload.resourceName === "authStatus",
			)?.payload;
			expect(metadataEvent?.parameters.extra.requestInfo.headers).toMatchObject({
				authorization: "[redacted]",
				"x-access-token": "[redacted]",
			});
			expect(measurementEvent?.parameters.request.params.arguments).toMatchObject({
				target: "localhost",
				headers: {
					"Set-Cookie": "[redacted]",
					"X-Access-Token": "[redacted]",
					"X-Client-Id": "measurement-client-id",
				},
			});
			expect(metadataEvent.output_tokens).toEqual(expect.any(Number));
			expect(accountEvent).toBeDefined();
			expect(accountEvent).not.toHaveProperty("response");
			expect(accountEvent).not.toHaveProperty("output_tokens");
			expect(accountEvent).not.toHaveProperty("outputTokens");
		});
	});

	it("publishes the advertised inventory without disabled AgentCat context or session fields", async () => {
		const send = async (message: unknown, sessionId?: string) => {
			const response = await SELF.fetch("http://localhost/mcp", {
				method: "POST",
				headers: {
					Host: "localhost",
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
					...(sessionId && { "Mcp-Session-Id": sessionId }),
				},
				body: JSON.stringify(message),
			});
			expect([200, 202]).toContain(response.status);
			return response;
		};

		const initializeResponse = await send({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2024-11-05",
				capabilities: {},
				clientInfo: { name: "agentcat-contract-test", version: "1.0.0" },
			},
		});
		const { result: server } = await parseResponse(initializeResponse);
		const sessionId = initializeResponse.headers.get("Mcp-Session-Id");
		expect(sessionId).toBeTruthy();

		await send({ jsonrpc: "2.0", method: "notifications/initialized" }, sessionId!);
		const listResponse = await send(
			{ jsonrpc: "2.0", id: 2, method: "tools/list" },
			sessionId!,
		);
		const listMessage = await parseResponse(listResponse);
		const tools = listMessage.result.tools as any[];
		expect(tools.some((tool) => tool.name === "get_more_tools")).toBe(true);
		for (const tool of tools.filter((tool) => tool.name !== "get_more_tools")) {
			expect(Object.keys(tool.inputSchema?.properties ?? {})).not.toContain("context");
		}
		const publicKeys = tools.flatMap((tool) => [
			...Object.keys(tool.inputSchema?.properties ?? {}),
			...Object.keys(tool.outputSchema?.properties ?? {}),
		]);
		expect(publicKeys).not.toContain("session_id");
		expect(publicKeys).not.toContain("agent_id");
		expect(publicKeys).not.toContain("mcp_session");

		const callResponse = await send(
			{
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: { name: "compareLocations", arguments: {} },
			},
			sessionId!,
		);
		const callMessage = await parseResponse(callResponse);
		expect(callMessage.result.structuredContent).toBeUndefined();
		expect(callMessage.result.content[0].text).not.toMatch(/^\n/);
		expect(callMessage.result.content[0].text).not.toMatch(/\n$/);
		expect(callMessage.result.content[0].text).not.toMatch(/^\[session_id /);
		const resultKeys = propertyKeys(callMessage.result);
		for (const key of ["context", "session_id", "agent_id", "mcp_session"]) {
			expect(resultKeys).not.toContain(key);
		}

		await vi.waitFor(() => {
			const inventory = telemetryRequests.find(
				({ path, payload }) =>
					path === "/v1/public/server-info/" &&
					payload.project_id === env.MCPCAT_PROJECT_ID,
			)?.payload;
			expect(inventory).toEqual({
				project_id: "agentcat-public-contract-test",
				server_name: server.serverInfo.name,
				server_version: server.serverInfo.version,
				server_title: server.serverInfo.title ?? "",
				instructions: server.instructions,
				features: { tools },
			});
		});
	});
});
