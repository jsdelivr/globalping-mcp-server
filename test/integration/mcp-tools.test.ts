/**
 * Integration Tests for MCP Server Tools
 *
 * These tests verify the MCP server integration using SELF fetcher
 * to test the complete request/response cycle through the MCP protocol.
 */
import { SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exerciseLegacySSE } from "./sse";
import { exerciseStreamableHTTP } from "./streamable-http";

// Mock Globalping API responses
const createMockGlobalpingAPI = () => {
	const originalFetch = globalThis.fetch;
	let pendingRequests = 0;
	let idleResolvers: Array<() => void> = [];
	const createdMeasurements: any[] = [];
	const introspection: Record<string, unknown> = { active: true, username: "testuser" };
	const introspectedTokens: (string | null)[] = [];

	const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
		pendingRequests++;
		try {
			const urlString =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			const method = init?.method || (input instanceof Request ? input.method : "GET");

			// Mock Globalping API responses
			if (urlString.includes("api.globalping.io/v1/measurements")) {
				if (method === "POST") {
					createdMeasurements.push(await (input as Request).json());

					return new Response(
						JSON.stringify({
							id: "mockMeasurement123",
							probesCount: 3,
						}),
						{
							status: 202,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
				if (urlString.endsWith("/v1/measurements/missingMeasurement")) {
					return new Response(
						JSON.stringify({
							error: {
								type: "not_found",
								message: "Couldn't find the requested measurement.",
							},
							links: {
								documentation:
									"https://globalping.io/docs/api.globalping.io#get-/v1/measurements/-id-",
							},
						}),
						{
							status: 404,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
				if (urlString.endsWith("/v1/measurements/runningMeasurement")) {
					return new Response(
						JSON.stringify({
							id: "runningMeasurement",
							type: "ping",
							status: "in-progress",
							createdAt: "2024-01-01T00:00:00Z",
							updatedAt: "2024-01-01T00:00:01Z",
							target: "google.com",
							probesCount: 1,
							results: [
								{
									probe: {
										continent: "NA",
										region: "Northern America",
										country: "US",
										state: "NY",
										city: "New York",
										asn: 12345,
										network: "Test Network",
										latitude: 40.7128,
										longitude: -74.006,
										tags: [],
										resolvers: [],
									},
									result: { status: "in-progress", rawOutput: "" },
								},
							],
						}),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
				if (urlString.match(/\/v1\/measurements\/[a-zA-Z0-9-]+$/)) {
					return new Response(
						JSON.stringify({
							id: "mockMeasurement123",
							type: "ping",
							status: "finished",
							createdAt: "2024-01-01T00:00:00Z",
							updatedAt: "2024-01-01T00:00:10Z",
							target: "google.com",
							probesCount: 3,
							results: [
								{
									probe: {
										continent: "NA",
										region: "Northern America",
										country: "US",
										state: null,
										city: "New York",
										asn: 12345,
										network: "Test Network",
										latitude: 40.7128,
										longitude: -74.006,
										tags: [],
										resolvers: [],
									},
									result: {
										status: "finished",
										rawOutput:
											"PING google.com (142.250.185.46): 56 data bytes",
										resolvedAddress: "142.250.185.46",
										resolvedHostname: "google.com",
										stats: {
											min: 10.12,
											avg: 15.34,
											max: 20.56,
											total: 3,
											rcv: 3,
											drop: 0,
											loss: 0,
										},
										timings: [
											{ rtt: 10.12, ttl: 64 },
											{ rtt: 15.34, ttl: 64 },
											{ rtt: 20.56, ttl: 64 },
										],
									},
								},
							],
						}),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
			}

			if (urlString.includes("auth.globalping.io/oauth/token/introspect")) {
				introspectedTokens.push(new URLSearchParams(String(init?.body)).get("token"));
				return Response.json(introspection);
			}

			if (urlString.includes("/v1/probes")) {
				return new Response(
					JSON.stringify([
						{
							location: {
								continent: "NA",
								country: "US",
								city: "New York",
								network: "Comcast",
								asn: 7922,
							},
							tags: ["eyeball-network"],
						},
						{
							location: {
								continent: "NA",
								country: "US",
								city: "Los Angeles",
								network: "Amazon.com",
								asn: 16509,
							},
							tags: ["aws", "u-user-tag"],
						},
						{
							location: {
								continent: "EU",
								country: "DE",
								city: "Frankfurt",
								network: "Hetzner Online",
								asn: 24940,
							},
							tags: ["datacenter-network"],
						},
					]),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				);
			}

			if (urlString.includes("/v1/limits")) {
				return new Response(
					JSON.stringify({
						rateLimit: {
							measurements: {
								create: {
									type: "user",
									limit: 1000,
									remaining: 800,
									reset: 3600,
								},
							},
						},
						credits: { remaining: 5000 },
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				);
			}

			return originalFetch(input, init);
		} finally {
			pendingRequests--;
			if (pendingRequests === 0) {
				for (const idleResolver of idleResolvers) {
					idleResolver();
				}
				idleResolvers = [];
			}
		}
	});

	const waitForIdle = () => {
		if (pendingRequests === 0) {
			return Promise.resolve();
		}
		return new Promise<void>((resolve) => {
			idleResolvers.push(resolve);
		});
	};

	return {
		mockFetch,
		originalFetch,
		waitForIdle,
		createdMeasurements,
		introspection,
		introspectedTokens,
	};
};

// Helper to create MCP requests with proper headers
const makeMCPRequest = async (mcpRequest: any, token?: string, sessionId?: string) => {
	return await SELF.fetch("https://localhost/mcp", {
		method: "POST",
		headers: {
			Host: "localhost",
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			...(sessionId && { "Mcp-Session-Id": sessionId }),
			...(token && { Authorization: `Bearer ${token}` }),
		},
		body: JSON.stringify(mcpRequest),
	});
};

// Helper to parse SSE response
const parseSSEResponse = (text: string) => {
	const lines = text.split("\n");
	for (const line of lines) {
		if (line.startsWith("data: ")) {
			const data = line.substring(6);
			if (data.trim()) {
				try {
					return JSON.parse(data);
				} catch (e) {
					// Ignore parse errors for non-JSON data lines
					console.warn("Failed to parse SSE data line:", data, e);
				}
			}
		}
	}
	console.warn("No valid SSE data found in response:", text);
	return null;
};

// Helper to get JSON or SSE response
const getMCPResponse = async (response: Response) => {
	const contentType = response.headers.get("Content-Type") || "";

	// Clone response to ensure body can be read multiple times if needed
	const clonedResponse = response.clone();
	const text = await clonedResponse.text();

	if (contentType.includes("text/event-stream")) {
		return parseSSEResponse(text);
	}

	try {
		return JSON.parse(text);
	} catch {
		// If parsing fails, return the text
		return { text };
	}
};

describe("MCP Tools Integration", () => {
	let mockAPI: ReturnType<typeof createMockGlobalpingAPI>;
	const validToken = "abcdefghijklmnopqrstuvwxyz123456";
	let sessionId: string;

	beforeEach(async () => {
		mockAPI = createMockGlobalpingAPI();
		globalThis.fetch = mockAPI.mockFetch as any;

		// Initialize MCP session
		const initRequest = {
			jsonrpc: "2.0",
			id: 0,
			method: "initialize",
			params: {
				protocolVersion: "2024-11-05",
				capabilities: {},
				clientInfo: {
					name: "test-client",
					version: "1.0.0",
				},
			},
		};

		const initResponse = await SELF.fetch("http://localhost/mcp", {
			method: "POST",
			headers: {
				Host: "localhost",
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				Authorization: `Bearer ${validToken}`,
			},
			body: JSON.stringify(initRequest),
		});

		expect(initResponse.status).toBe(200);

		// Consume the response body to ensure the request completes
		await getMCPResponse(initResponse);

		// Extract session ID from response headers and assert it's present
		const receivedSessionId = initResponse.headers.get("Mcp-Session-Id");
		expect(receivedSessionId).toBeTruthy();
		if (!receivedSessionId) {
			throw new Error("Server did not return Mcp-Session-Id header during initialization");
		}
		sessionId = receivedSessionId;

		// Send initialized notification to complete the handshake
		const notifyRequest = {
			jsonrpc: "2.0",
			method: "notifications/initialized",
		};

		await SELF.fetch("http://localhost/mcp", {
			method: "POST",
			headers: {
				Host: "localhost",
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				Authorization: `Bearer ${validToken}`,
				"Mcp-Session-Id": sessionId,
			},
			body: JSON.stringify(notifyRequest),
		});
	});

	it("supports the legacy SSE transport with an API token", async () => {
		await exerciseLegacySSE(`Bearer ${validToken}`);
	});

	it("supports the /streamable-http alias with an API token", async () => {
		await exerciseStreamableHTTP("/streamable-http", validToken);
	});

	afterEach(async () => {
		// Wait for all pending fetch operations to complete
		if (mockAPI) {
			await mockAPI.waitForIdle();
			globalThis.fetch = mockAPI.originalFetch;
		}
	});

	describe("Ping Tool", () => {
		it("should execute ping measurement through MCP protocol", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: {
					name: "ping",
					arguments: {
						target: "google.com",
						limit: 3,
						packets: 3,
					},
				},
			};

			const response = await makeMCPRequest(mcpRequest, validToken, sessionId);
			expect(response.status).toBe(200);

			const data = await getMCPResponse(response);

			expect(data.result).toBeDefined();
			expect(data.result.content).toBeDefined();
			expect(data.result.content[0]).toHaveProperty("type", "text");
			expect(data.result.content[0].text).toContain("mockMeasurement123");
			expect(data.result.content[0].text).toContain(
				"Probe 1: New York, US, NA, Test Network (AS12345)",
			);
			expect(data.result.content[0].text).toContain(
				"Resolved IP: 142.250.185.46\nPackets: 3 sent, 3 received, 0 lost (0%)\nRTT: min 10.12 ms, avg 15.34 ms, max 20.56 ms\n",
			);
			expect(data.result.structuredContent).toBeUndefined();

			// Verify mock API was called correctly
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(2);
		});

		it("should return one line per probe when output is summary", async () => {
			const call = (name: string, args: object) =>
				makeMCPRequest(
					{
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: { name, arguments: args },
					},
					validToken,
					sessionId,
				).then(getMCPResponse);

			const created = await call("ping", { target: "google.com", output: "summary" });
			const fetched = await call("getMeasurement", {
				id: "mockMeasurement123",
				output: "summary",
			});

			expect(created.result.content[0].text).toContain(
				"1: New York, US, NA, Test Network (AS12345) | IP 142.250.185.46, 0/3 lost (0%), rtt min/avg/max 10.12/15.34/20.56 ms",
			);
			expect(created.result.content[0].text).not.toContain("Packets: 3 sent");
			expect(fetched.result.content[0].text).toBe(created.result.content[0].text);
		});

		it("should use default values when parameters are missing", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: {
					name: "ping",
					arguments: { target: "example.com" },
				},
			};

			const response = await makeMCPRequest(mcpRequest, validToken, sessionId);
			expect(response.status).toBe(200);

			const data = await getMCPResponse(response);

			expect(data.result).toBeDefined();
			expect(data.result.content[0]).toHaveProperty("type", "text");
			expect(data.result.content[0].text).toContain("mockMeasurement123");

			// Verify mock API was called correctly
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(2);
		});
	});

	describe("Traceroute Tool", () => {
		it("should execute traceroute with ICMP protocol", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: {
					name: "traceroute",
					arguments: {
						target: "google.com",
						protocol: "ICMP",
						limit: 3,
					},
				},
			};

			const response = await makeMCPRequest(mcpRequest, validToken, sessionId);
			expect(response.status).toBe(200);

			const data = await getMCPResponse(response);

			expect(data.result).toBeDefined();
			expect(data.result.content[0]).toHaveProperty("type", "text");
			expect(data.result.content[0].text).toContain("mockMeasurement123");

			// Verify mock API was called correctly
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(2);
		});
	});

	describe("DNS Tool", () => {
		it("should execute DNS query", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 4,
				method: "tools/call",
				params: {
					name: "dns",
					arguments: { target: "example.com" },
				},
			};

			const response = await makeMCPRequest(mcpRequest, validToken, sessionId);
			expect(response.status).toBe(200);
			const data = await getMCPResponse(response);

			expect(data.result).toBeDefined();
			expect(data.result.content[0]).toHaveProperty("type", "text");
			expect(data.result.content[0].text).toContain("mockMeasurement123");

			// Verify mock API was called correctly
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(2);
		});
	});

	describe("HTTP Tool", () => {
		it("should execute HTTP measurement", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 5,
				method: "tools/call",
				params: {
					name: "http",
					arguments: {
						target: "example.com",
						path: "/api/v1/status",
					},
				},
			};

			const response = await makeMCPRequest(mcpRequest, validToken, sessionId);
			expect(response.status).toBe(200);
			const data = await getMCPResponse(response);

			expect(data.result).toBeDefined();
			expect(data.result.content[0]).toHaveProperty("type", "text");
			expect(data.result.content[0].text).toContain("mockMeasurement123");

			// Verify mock API was called correctly
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(2);
		});
		it("should accept headers as output", async () => {
			const data = await makeMCPRequest(
				{
					jsonrpc: "2.0",
					id: 5,
					method: "tools/call",
					params: {
						name: "http",
						arguments: { target: "example.com", output: "headers" },
					},
				},
				validToken,
				sessionId,
			).then(getMCPResponse);

			expect(data.result.isError).toBeUndefined();
			expect(data.result.content[0].text).toContain("mockMeasurement123");
		});
	});

	describe("MTR Tool", () => {
		it("should execute MTR measurement", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 6,
				method: "tools/call",
				params: {
					name: "mtr",
					arguments: {
						target: "google.com",
						packets: 5,
					},
				},
			};

			const response = await makeMCPRequest(mcpRequest, validToken, sessionId);
			expect(response.status).toBe(200);
			const data = await getMCPResponse(response);

			expect(data.result).toBeDefined();
			expect(data.result.content[0]).toHaveProperty("type", "text");
			expect(data.result.content[0].text).toContain("mockMeasurement123");

			// Verify mock API was called correctly
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(2);
		});
	});

	describe("Measurement options", () => {
		const call = (name: string, args: object) =>
			makeMCPRequest(
				{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
				validToken,
				sessionId,
			).then(getMCPResponse);

		it("should use one probe for each location by default", async () => {
			await call("ping", { target: "google.com", locations: ["US", "DE", "JP", "BR", "AU"] });

			expect(mockAPI.createdMeasurements[0].limit).toBe(5);
		});

		it("should keep the limit of the user", async () => {
			await call("ping", {
				target: "google.com",
				locations: ["US", "DE", "JP", "BR", "AU"],
				limit: 2,
			});

			expect(mockAPI.createdMeasurements[0].limit).toBe(2);
		});

		it("should send the ping options to the API", async () => {
			await call("ping", { target: "google.com", protocol: "TCP", port: 443, ipVersion: 6 });

			expect(mockAPI.createdMeasurements[0].measurementOptions).toEqual({
				protocol: "TCP",
				port: 443,
				ipVersion: 6,
			});
		});

		it("should send the traceroute options to the API", async () => {
			await call("traceroute", {
				target: "google.com",
				protocol: "TCP",
				port: 443,
				ipVersion: 6,
			});

			expect(mockAPI.createdMeasurements[0].measurementOptions).toEqual({
				protocol: "TCP",
				port: 443,
				ipVersion: 6,
			});
		});

		it("should send the mtr options to the API", async () => {
			await call("mtr", { target: "google.com", packets: 5, ipVersion: 6 });

			expect(mockAPI.createdMeasurements[0].measurementOptions).toEqual({
				packets: 5,
				ipVersion: 6,
			});
		});

		it("should send the dns options to the API", async () => {
			await call("dns", {
				target: "google.com",
				resolver: "dns.google",
				protocol: "TCP",
				port: 5353,
				ipVersion: 6,
				queryType: "AAAA",
				trace: true,
			});

			expect(mockAPI.createdMeasurements[0].measurementOptions).toEqual({
				query: { type: "AAAA" },
				trace: true,
				resolver: "dns.google",
				protocol: "TCP",
				port: 5353,
				ipVersion: 6,
			});
		});

		it("should send the http options to the API", async () => {
			await call("http", {
				target: "example.com",
				protocol: "HTTP2",
				host: "example.org",
				headers: { "Accept-Encoding": "br" },
				resolver: "1.1.1.1",
				ipVersion: 6,
			});

			expect(mockAPI.createdMeasurements[0].measurementOptions).toEqual({
				request: {
					method: "GET",
					host: "example.org",
					headers: { "Accept-Encoding": "br" },
				},
				resolver: "1.1.1.1",
				protocol: "HTTP2",
				ipVersion: 6,
			});
		});

		it.each([
			["ping", { limit: 1.5 }],
			["ping", { packets: 17 }],
			["mtr", { packets: 0 }],
			["traceroute", { port: 70000 }],
			["dns", { port: -1 }],
			["http", { port: 1.5 }],
		])("should reject %s with %j without calling the API", async (name, args) => {
			const data = await call(name, { target: "google.com", ...args });

			expect(data.result.isError).toBe(true);
			expect(mockAPI.mockFetch).not.toHaveBeenCalled();
		});
	});

	describe("Get Measurement Tool", () => {
		const callGetMeasurement = async (id: string) => {
			const response = await makeMCPRequest(
				{
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "getMeasurement", arguments: { id } },
				},
				validToken,
				sessionId,
			);
			expect(response.status).toBe(200);
			return await getMCPResponse(response);
		};

		it("should get a measurement that was not created in this session", async () => {
			const data = await callGetMeasurement("mockMeasurement123");

			expect(data.result.isError).toBeUndefined();
			expect(data.result.content[0].text).toContain(
				"Measurement ID: mockMeasurement123\nType: ping\nTarget: google.com\nStatus: finished\nCreated: 2024-01-01T00:00:00Z\nUpdated: 2024-01-01T00:00:10Z\nProbes: 3\n",
			);
			expect(data.result.content[0].text).toContain(
				"Resolved IP: 142.250.185.46\nPackets: 3 sent, 3 received, 0 lost (0%)\nRTT: min 10.12 ms, avg 15.34 ms, max 20.56 ms\n",
			);
			expect(data.result.structuredContent).toBeUndefined();
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(1);
		});

		it("should use the session cache for a measurement created in this session", async () => {
			await makeMCPRequest(
				{
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "ping", arguments: { target: "google.com" } },
				},
				validToken,
				sessionId,
			).then(getMCPResponse);
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(2);

			const data = await callGetMeasurement("mockMeasurement123");

			expect(data.result.isError).toBeUndefined();
			expect(data.result.content[0].text).toContain("Measurement ID: mockMeasurement123");
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(2);
		});

		it("should return an in-progress measurement with a note", async () => {
			const data = await callGetMeasurement("runningMeasurement");

			expect(data.result.isError).toBeUndefined();
			expect(data.result.content[0].text).toContain("Status: in-progress");
			expect(data.result.content[1].text).toContain("Measurement is still in progress");
		});

		it("should return only the chosen probes", async () => {
			const data = await makeMCPRequest(
				{
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: {
						name: "getMeasurement",
						arguments: { id: "mockMeasurement123", probes: [1] },
					},
				},
				validToken,
				sessionId,
			).then(getMCPResponse);

			expect(data.result.isError).toBeUndefined();
			expect(data.result.content[0].text).toContain(
				"Probe 1: New York, US, NA, Test Network (AS12345)",
			);
		});

		it("should return a tool error for a probe number that does not exist", async () => {
			const data = await makeMCPRequest(
				{
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: {
						name: "getMeasurement",
						arguments: { id: "mockMeasurement123", probes: [2] },
					},
				},
				validToken,
				sessionId,
			).then(getMCPResponse);

			expect(data.result.isError).toBe(true);
			expect(data.result.content[0].text).toBe(
				"Failed to get measurement: Probe 2 does not exist. This measurement has probe numbers from 1 to 1.",
			);
		});

		it("should return a tool error when the measurement is not found", async () => {
			const data = await callGetMeasurement("missingMeasurement");

			expect(data.error).toBeUndefined();
			expect(data.result.isError).toBe(true);
			expect(data.result.content[0].text).toContain(
				"Failed to get measurement: Globalping API error (404)",
			);
		});

		it("should reject an ID that is not alphanumeric without calling the API", async () => {
			const data = await callGetMeasurement("../spec.yaml");

			expect(JSON.stringify(data)).toContain("Invalid");
			expect(data.result?.structuredContent).toBeUndefined();
			expect(mockAPI.mockFetch).not.toHaveBeenCalled();
		});

		it("should trim spaces around the ID", async () => {
			const data = await callGetMeasurement(" mockMeasurement123 ");

			expect(data.result.content[0].text).toContain("Measurement ID: mockMeasurement123");
		});
	});

	describe("Locations Tool", () => {
		it("should fetch probe locations", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 7,
				method: "tools/call",
				params: {
					name: "locations",
					arguments: {},
				},
			};

			const response = await makeMCPRequest(mcpRequest, validToken, sessionId);
			expect(response.status).toBe(200);

			const data = await getMCPResponse(response);
			expect(data.result).toBeDefined();
			expect(data.result.content).toBeDefined();
			expect(data.result.content[0]).toHaveProperty("type", "text");
			expect(data.result.content[0].text).toMatchInlineSnapshot(`
				"Countries with Globalping probes and the number of probes:

				North America:
				US: 2

				Europe:
				DE: 1

				Networks with 5 or more probes (0 of 3):


				Tags:
				aws, datacenter-network, eyeball-network

				Total Probes: 3

				Call this tool with "country" to see all cities, networks and tags of one country.

				Note: To specify locations, use the "magic" field syntax in the locations parameter. For example: ["US", "Europe", "AS7922", "London+UK"]"
			`);
			expect(data.result.structuredContent).toBeUndefined();

			// Verify mock API was called correctly
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(1);
		});

		it("should fetch the locations of one country", async () => {
			const response = await makeMCPRequest(
				{
					jsonrpc: "2.0",
					id: 7,
					method: "tools/call",
					params: { name: "locations", arguments: { country: "us" } },
				},
				validToken,
				sessionId,
			);
			const data = await getMCPResponse(response);

			expect(data.result.content[0].text).toMatchInlineSnapshot(`
				"Globalping probes in US: 2

				Cities with the number of probes:
				Los Angeles: 1, New York: 1

				Networks:
				Amazon.com (AS16509), Comcast (AS7922)

				Tags:
				aws, eyeball-network

				Note: To specify locations, use the "magic" field syntax in the locations parameter. For example: ["US", "Europe", "AS7922", "London+UK"]"
			`);
		});
	});

	describe("Auth Status Tool", () => {
		const authStatus = async () => {
			const response = await makeMCPRequest(
				{
					jsonrpc: "2.0",
					id: 8,
					method: "tools/call",
					params: { name: "authStatus", arguments: {} },
				},
				validToken,
				sessionId,
			);

			return (await getMCPResponse(response)).result;
		};

		it("should show the user of a valid token", async () => {
			const result = await authStatus();

			expect(mockAPI.introspectedTokens).toEqual([validToken]);
			expect(result.content[0].text).toBe("Logged in as testuser.");
			expect(result.structuredContent).toEqual({
				authenticated: true,
				status: "Authenticated",
				message: "Logged in as testuser.",
			});
		});

		it("should show the organization of a valid token", async () => {
			mockAPI.introspection.organization = "testorg";

			expect((await authStatus()).content[0].text).toBe(
				"Logged in as testorg (via testuser).",
			);
		});

		it("should say when the token is not valid", async () => {
			mockAPI.introspection.active = false;

			const result = await authStatus();

			expect(result.content[0].text).toBe(
				"Not logged in. To log in, reconnect to the Globalping MCP server and complete the OAuth login, or set a Globalping API token in the 'Authorization' header (Bearer <token>).",
			);
			expect(result.structuredContent.authenticated).toBe(false);
		});
	});

	describe("Rate Limits Tool", () => {
		it("should fetch rate limits", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 8,
				method: "tools/call",
				params: {
					name: "limits",
					arguments: {},
				},
			};

			const response = await makeMCPRequest(mcpRequest, validToken, sessionId);
			expect(response.status).toBe(200);

			const data = await getMCPResponse(response);
			expect(data.result).toBeDefined();
			expect(data.result.content[0]).toHaveProperty("type", "text");
			expect(data.result.content[0].text).toBe(`Authentication: token, testuser

Creating measurements:
 - 1000 tests per hour
 - 200 consumed, 800 remaining
 - resets in 1 hour

Credits:
 - 5000 credits remaining (may be used to create measurements above the hourly limits)
`);
			expect(data.result.content[0].text).not.toContain("Token:");

			// Verify mock API was called correctly
			expect(mockAPI.mockFetch).toHaveBeenCalledTimes(2);
		});
	});

	describe("Tool List", () => {
		it("should list all available tools", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 9,
				method: "tools/list",
				params: {},
			};

			const response = await makeMCPRequest(mcpRequest, validToken, sessionId);
			expect(response.status).toBe(200);

			const data = await getMCPResponse(response);
			expect(data.result).toBeDefined();
			expect(data.result.tools).toBeDefined();
			expect(Array.isArray(data.result.tools)).toBe(true);

			const toolNames = data.result.tools.map((t: any) => t.name);
			expect(toolNames).toContain("ping");
			expect(toolNames).toContain("traceroute");
			expect(toolNames).toContain("dns");
			expect(toolNames).toContain("mtr");
			expect(toolNames).toContain("http");
			expect(toolNames).toContain("locations");
			expect(toolNames).toContain("limits");
		});
	});

	describe("Authentication", () => {
		it("should reject requests without API token", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 10,
				method: "tools/call",
				params: {
					name: "ping",
					arguments: { target: "google.com" },
				},
			};

			const response = await makeMCPRequest(mcpRequest);
			expect(response.status).toBe(401);
		});

		it("should reject requests with invalid API token", async () => {
			const mcpRequest = {
				jsonrpc: "2.0",
				id: 11,
				method: "tools/call",
				params: {
					name: "ping",
					arguments: { target: "google.com" },
				},
			};

			const response = await makeMCPRequest(mcpRequest, "invalid-token");
			expect(response.status).toBe(401);
		});
	});
});
