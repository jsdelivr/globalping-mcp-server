/**
 * Integration Tests for OAuth Routes
 *
 * These tests verify OAuth route handling using SELF fetcher
 * to test the complete request/response cycle through the Worker.
 */
import { env, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withGrantStore } from "../../src/auth";
import { exerciseLegacySSE } from "./sse";
import { exerciseStreamableHTTP } from "./streamable-http";

// Extend ProvidedEnv type to include OAUTH_KV
declare module "cloudflare:test" {
	interface ProvidedEnv {
		OPENAI_APPS_CHALLENGE: string;
		OAUTH_KV: {
			put: (
				key: string,
				value: string,
				options?: { expirationTtl?: number },
			) => Promise<void>;
			get: (key: string) => Promise<string | null>;
			delete?: (key: string) => Promise<void>;
		};
		GRANT_STORE: DurableObjectNamespace<import("../../src/auth/grant-store").GrantStore>;
	}
}
// Mock Globalping OAuth token and user data endpoints
const createMockOAuthAPI = () => {
	const originalFetch = globalThis.fetch;
	let pendingRequests = 0;
	let idleResolvers: Array<() => void> = [];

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

			// Mock Globalping OAuth token endpoint
			if (
				urlString.includes("auth.globalping.io/oauth/token") &&
				!urlString.includes("/introspect")
			) {
				if (method === "POST") {
					return new Response(
						JSON.stringify({
							access_token: "gp_test_access_token_123",
							refresh_token: "gp_test_refresh_token_456",
							token_type: "Bearer",
							expires_in: 3600,
							scope: "measurements",
						}),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
			}

			// Mock Globalping OAuth token introspection endpoint (user data)
			if (urlString.includes("auth.globalping.io/oauth/token/introspect")) {
				if (method === "POST") {
					return new Response(
						JSON.stringify({
							username: "test_user_oauth",
							active: true,
						}),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					);
				}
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

	return { mockFetch, originalFetch, waitForIdle };
};

const clientRedirectUri = "http://localhost:3000/callback";
const pkceVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const pkceChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

const registerPublicClient = async () => {
	const response = await SELF.fetch("https://localhost/register", {
		method: "POST",
		headers: {
			Host: "localhost",
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			client_name: "OAuth compatibility test client",
			redirect_uris: [clientRedirectUri],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});

	expect(response.status).toBe(201);
	const client = (await response.json()) as { client_id: string };
	return client.client_id;
};

const authorizeClient = async (clientId: string, resource?: string) => {
	const authorizationUrl = new URL("https://localhost/authorize");
	authorizationUrl.searchParams.set("client_id", clientId);
	authorizationUrl.searchParams.set("redirect_uri", clientRedirectUri);
	authorizationUrl.searchParams.set("response_type", "code");
	authorizationUrl.searchParams.set("scope", "measurements");
	authorizationUrl.searchParams.set("state", "client-state");
	authorizationUrl.searchParams.set("code_challenge", pkceChallenge);
	authorizationUrl.searchParams.set("code_challenge_method", "S256");
	if (resource) {
		authorizationUrl.searchParams.set("resource", resource);
	}

	const authorizationResponse = await SELF.fetch(authorizationUrl, {
		method: "GET",
		headers: { Host: "localhost" },
		redirect: "manual",
	});

	expect(authorizationResponse.status).toBe(302);
	const providerRedirect = new URL(authorizationResponse.headers.get("Location") as string);
	const providerState = providerRedirect.searchParams.get("state");
	expect(providerState).toBeTruthy();

	const callbackResponse = await SELF.fetch(
		`https://localhost/auth/callback?code=globalping-code&state=${providerState}`,
		{
			method: "GET",
			headers: { Host: "localhost" },
			redirect: "manual",
		},
	);

	expect(callbackResponse.status).toBe(302);
	const clientRedirect = new URL(callbackResponse.headers.get("Location") as string);
	const code = clientRedirect.searchParams.get("code");
	expect(code).toBeTruthy();
	return code as string;
};

const requestToken = async (
	clientId: string,
	grant: { code: string } | { refreshToken: string },
	resource?: string,
) => {
	const body = new URLSearchParams({
		client_id: clientId,
		...("code" in grant
			? {
					grant_type: "authorization_code",
					code: grant.code,
					redirect_uri: clientRedirectUri,
					code_verifier: pkceVerifier,
				}
			: {
					grant_type: "refresh_token",
					refresh_token: grant.refreshToken,
				}),
	});
	if (resource) {
		body.set("resource", resource);
	}

	return SELF.fetch("https://localhost/token", {
		method: "POST",
		headers: {
			Host: "localhost",
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body,
	});
};

describe("OAuth Routes Integration", () => {
	let mockAPI: ReturnType<typeof createMockOAuthAPI>;

	beforeEach(() => {
		mockAPI = createMockOAuthAPI();
		globalThis.fetch = mockAPI.mockFetch as any;
	});

	afterEach(async () => {
		// Wait for all pending fetch operations to complete
		if (mockAPI) {
			await mockAPI.waitForIdle();
			globalThis.fetch = mockAPI.originalFetch;
		}
	});

	it("supports the legacy SSE transport with an OAuth access token", async () => {
		const clientId = await registerPublicClient();
		const code = await authorizeClient(clientId, "https://localhost/sse");
		const tokenResponse = await requestToken(clientId, { code }, "https://localhost/sse");
		expect(tokenResponse.status).toBe(200);
		const tokens = (await tokenResponse.json()) as { access_token: string };

		await exerciseLegacySSE(`Bearer ${tokens.access_token}`);
	});

	it.each(["/mcp", "/streamable-http"] as const)(
		"completes the %s handshake with a path-bound OAuth token",
		async (path) => {
			const resource = `https://localhost${path}`;
			const clientId = await registerPublicClient();
			const code = await authorizeClient(clientId, resource);
			const tokenResponse = await requestToken(clientId, { code }, resource);
			expect(tokenResponse.status).toBe(200);
			const tokens = (await tokenResponse.json()) as { access_token: string };

			await exerciseStreamableHTTP(path, tokens.access_token);
		},
	);

	describe("Root Route", () => {
		it("should redirect to GitHub repository", async () => {
			const response = await SELF.fetch("http://localhost/", {
				method: "GET",
				headers: {
					Host: "localhost",
				},
				redirect: "manual",
			});

			expect(response.status).toBe(302);
			expect(response.headers.get("Location")).toBe(
				"https://github.com/jsdelivr/globalping-mcp-server",
			);
		});
		it("rejects API tokens sent over plain HTTP to production hosts", async () => {
			const response = await SELF.fetch("http://mcp.globalping.dev/mcp", {
				method: "POST",
				headers: {
					Host: "mcp.globalping.dev",
					Authorization: "Bearer abcdef1234567890ABCDEF1234567890",
				},
			});

			expect(response.status).toBe(403);
			expect(await response.text()).toBe("HTTPS required");
		});
	});

	describe("OpenAI domain verification", () => {
		it("returns the configured challenge token as plain text", async () => {
			const response = await SELF.fetch(
				"https://localhost/.well-known/openai-apps-challenge",
				{
					method: "GET",
					headers: {
						Host: "localhost",
					},
				},
			);

			expect(response.status).toBe(200);
			expect(response.headers.get("Content-Type")).toContain("text/plain");
			expect(await response.text()).toBe("openai-test-verification-token");
		});
	});

	describe("OAuth Metadata", () => {
		it.each([
			["https", "/mcp"],
			["https", "/sse"],
			["https", "/streamable-http"],
			["http", "/mcp"],
			["http", "/sse"],
			["http", "/streamable-http"],
		])("derives the resource from the %s %s metadata path", async (protocol, path) => {
			const response = await SELF.fetch(
				`${protocol}://localhost/.well-known/oauth-protected-resource${path}`,
				{
					method: "GET",
					headers: {
						Host: "localhost",
					},
				},
			);

			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				resource: `${protocol}://localhost${path}`,
				authorization_servers: [`${protocol}://localhost`],
				scopes_supported: ["measurements"],
			});
		});
	});

	describe("Authorization Endpoint", () => {
		it("should validate and reject missing OAuth request parameters", async () => {
			const response = await SELF.fetch("https://localhost/authorize", {
				method: "GET",
				headers: {
					Host: "localhost",
				},
			});

			expect(response.status).toBe(200);
			const html = await response.text();
			// OAuth provider may return either error based on validation order
			expect(html).toMatch(/Invalid request|Invalid redirect URI/);
		});

		it("should reject authorization request without code_challenge (PKCE bypass)", async () => {
			const clientId = "test-pkce-client";
			const clientRedirectUri = "http://localhost:3000/callback";
			await env.OAUTH_KV.put(
				`client:${clientId}`,
				JSON.stringify({
					clientId,
					redirectUris: [clientRedirectUri],
					clientName: "PKCE Test Client",
				}),
			);

			const response = await SELF.fetch(
				`https://localhost/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(clientRedirectUri)}&response_type=code&scope=measurements&state=test`,
				{
					method: "GET",
					headers: { Host: "localhost" },
				},
			);

			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toContain("PKCE code challenge is required");
		});

		it("should reject authorization request with code_challenge_method=plain (PKCE downgrade)", async () => {
			const clientId = "test-pkce-client";
			const clientRedirectUri = "http://localhost:3000/callback";
			await env.OAUTH_KV.put(
				`client:${clientId}`,
				JSON.stringify({
					clientId,
					redirectUris: [clientRedirectUri],
					clientName: "PKCE Test Client",
				}),
			);

			const response = await SELF.fetch(
				`https://localhost/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(clientRedirectUri)}&response_type=code&scope=measurements&state=test&code_challenge=abc123&code_challenge_method=plain`,
				{
					method: "GET",
					headers: { Host: "localhost" },
				},
			);

			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toContain("The plain PKCE method is not allowed. Use S256 instead.");
		});

		it("should reject authorization request with code_challenge but no code_challenge_method", async () => {
			const clientId = "test-pkce-client";
			const clientRedirectUri = "http://localhost:3000/callback";
			await env.OAUTH_KV.put(
				`client:${clientId}`,
				JSON.stringify({
					clientId,
					redirectUris: [clientRedirectUri],
					clientName: "PKCE Test Client",
				}),
			);

			const response = await SELF.fetch(
				`https://localhost/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(clientRedirectUri)}&response_type=code&scope=measurements&state=test&code_challenge=abc123`,
				{
					method: "GET",
					headers: { Host: "localhost" },
				},
			);

			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toContain("The plain PKCE method is not allowed. Use S256 instead.");
		});

		it("should accept authorization request with valid S256 PKCE", async () => {
			const clientId = "test-pkce-client";
			const clientRedirectUri = "http://localhost:3000/callback";
			await env.OAUTH_KV.put(
				`client:${clientId}`,
				JSON.stringify({
					clientId,
					redirectUris: [clientRedirectUri],
					clientName: "PKCE Test Client",
				}),
			);

			const response = await SELF.fetch(
				`https://localhost/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(clientRedirectUri)}&response_type=code&scope=measurements&state=test&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`,
				{
					method: "GET",
					headers: { Host: "localhost" },
					redirect: "manual",
				},
			);

			expect(response.status).toBe(302);
			const location = response.headers.get("Location");
			expect(location).toContain("auth.globalping.io/oauth/authorize");
			expect(location).toContain("code_challenge");
			expect(location).toContain("code_challenge_method=S256");
		});

		it("should reject invalid redirect URI", async () => {
			const response = await SELF.fetch(
				"https://localhost/authorize?client_id=test&redirect_uri=https://evil.com&response_type=code&state=test",
				{
					method: "GET",
					headers: {
						Host: "localhost",
					},
				},
			);

			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toMatch(/Invalid request|Invalid redirect URI/);
		});
	});

	describe("OAuth resource compatibility", () => {
		it("keeps an existing unbound grant unbound through token exchange and refresh", async () => {
			const clientId = await registerPublicClient();
			const code = await authorizeClient(clientId);
			const tokenResponse = await requestToken(clientId, { code });

			expect(tokenResponse.status).toBe(200);
			const tokens = (await tokenResponse.json()) as {
				refresh_token: string;
				resource?: string;
			};
			expect(tokens.resource).toBeUndefined();

			const refreshResponse = await requestToken(clientId, {
				refreshToken: tokens.refresh_token,
			});
			expect(refreshResponse.status).toBe(200);
			expect(await refreshResponse.json()).not.toHaveProperty("resource");
		});

		it.each(["/mcp", "/sse", "/streamable-http"])(
			"preserves a %s path-bound grant through token exchange and refresh",
			async (path) => {
				const resource = `https://localhost${path}`;
				const clientId = await registerPublicClient();
				const code = await authorizeClient(clientId, resource);
				const tokenResponse = await requestToken(clientId, { code }, resource);

				expect(tokenResponse.status).toBe(200);
				const tokens = (await tokenResponse.json()) as {
					refresh_token: string;
					resource?: string;
				};
				expect(tokens.resource).toBe(resource);

				const refreshResponse = await requestToken(
					clientId,
					{ refreshToken: tokens.refresh_token },
					resource,
				);
				expect(refreshResponse.status).toBe(200);
				expect(await refreshResponse.json()).toMatchObject({ resource });
			},
		);
	});

	describe("Grant storage", () => {
		const login = async (clientId: string) => {
			const code = await authorizeClient(clientId);
			const response = await requestToken(clientId, { code });
			expect(response.status).toBe(200);
			const { refresh_token } = (await response.json()) as { refresh_token: string };
			const [userId, grantId] = refresh_token.split(":");
			const store = env.GRANT_STORE.get(env.GRANT_STORE.idFromName(userId));
			return { refreshToken: refresh_token, grantKey: `grant:${userId}:${grantId}`, store };
		};

		const refresh = async (clientId: string, refreshToken: string) => {
			const response = await requestToken(clientId, { refreshToken });
			const body = (await response.json()) as {
				refresh_token?: string;
				error_description?: string;
			};
			return { status: response.status, ...body };
		};

		const moveGrantToKV = async (
			store: ReturnType<typeof env.GRANT_STORE.get>,
			grantKey: string,
		) => {
			await env.OAUTH_KV.put(grantKey, (await store.read(grantKey)) as string);
			await runInDurableObject(store, (_instance, state) => state.storage.deleteAll());
		};

		it("ignores an outdated grant copy in KV", async () => {
			const clientId = await registerPublicClient();
			const { refreshToken, grantKey, store } = await login(clientId);
			const beforeRotation = (await store.read(grantKey)) as string;

			const first = await refresh(clientId, refreshToken);
			expect(first.status).toBe(200);
			await env.OAUTH_KV.put(grantKey, beforeRotation);

			const second = await refresh(clientId, first.refresh_token as string);
			expect(second.status).toBe(200);
		});

		it("moves a grant that exists only in KV into the store", async () => {
			const clientId = await registerPublicClient();
			const { refreshToken, grantKey, store } = await login(clientId);
			await moveGrantToKV(store, grantKey);

			const first = await refresh(clientId, refreshToken);
			expect(first.status).toBe(200);
			const second = await refresh(clientId, first.refresh_token as string);
			expect(second.status).toBe(200);
		});

		it("revokes a grant that exists only in KV", async () => {
			const clientId = await registerPublicClient();
			const { refreshToken, grantKey, store } = await login(clientId);
			await moveGrantToKV(store, grantKey);

			// A new login of the same client revokes the old grant.
			await login(clientId);

			const result = await refresh(clientId, refreshToken);
			expect(result.status).toBe(400);
			expect(result.error_description).toBe("Grant not found");
		});

		it("ignores a KV copy of a revoked grant", async () => {
			const clientId = await registerPublicClient();
			const { refreshToken, grantKey, store } = await login(clientId);
			const revoked = (await store.read(grantKey)) as string;

			// A new login of the same client revokes the old grant.
			await login(clientId);
			await env.OAUTH_KV.put(grantKey, revoked);

			const result = await refresh(clientId, refreshToken);
			expect(result.status).toBe(400);
			expect(result.error_description).toBe("Grant not found");
		});

		it("rejects a write when another request changed the grant", async () => {
			const key = "grant:race_user:1";
			const first = withGrantStore(env as any).OAUTH_KV;
			const second = withGrantStore(env as any).OAUTH_KV;
			await first.put(key, "1");

			await first.get(key);
			await second.get(key);
			await first.put(key, "2");

			await expect(second.put(key, "3")).rejects.toMatchObject({
				code: "temporarily_unavailable",
			});
			expect(await second.get(key)).toBe("2");
		});

		it("drops expired grants", async () => {
			const store = env.GRANT_STORE.get(env.GRANT_STORE.idFromName("expiry_user"));
			await store.write("grant:expiry_user:live", "{}", Date.now() + 60_000);
			await runInDurableObject(store, (_instance, state) =>
				state.storage.put("grant:expiry_user:old", {
					value: "{}",
					expiresAt: Date.now() - 1,
				}),
			);
			expect(await store.read("grant:expiry_user:old")).toBeNull();

			await runDurableObjectAlarm(store);
			expect(await store.list()).toEqual(["grant:expiry_user:live"]);
		});
	});

	describe("OAuth Callback - Error Paths", () => {
		it("should handle missing code and state parameters", async () => {
			const response = await SELF.fetch("https://localhost/auth/callback", {
				method: "GET",
				headers: {
					Host: "localhost",
				},
			});

			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toContain("Code and state are missing");
		});

		it("should handle expired or invalid state", async () => {
			const response = await SELF.fetch(
				"https://localhost/auth/callback?code=test-code&state=invalid-state-xyz",
				{
					method: "GET",
					headers: {
						Host: "localhost",
					},
				},
			);

			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toContain("State is outdated");
		});

		it("should handle OAuth provider errors", async () => {
			const response = await SELF.fetch(
				"https://localhost/auth/callback?error=access_denied&error_description=User+denied+access",
				{
					method: "GET",
					headers: {
						Host: "localhost",
					},
				},
			);

			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toContain("Authentication error");
			expect(html).toContain("access_denied");
		});

		it("should handle different OAuth error types", async () => {
			const errorTypes = [
				{ error: "invalid_request", description: "Missing required parameter" },
				{ error: "invalid_scope", description: "Invalid scope requested" },
				{ error: "server_error", description: "OAuth server error" },
				{
					error: "temporarily_unavailable",
					description: "Service temporarily unavailable",
				},
			];

			for (const { error, description } of errorTypes) {
				const response = await SELF.fetch(
					`https://localhost/auth/callback?error=${error}&error_description=${encodeURIComponent(description)}`,
					{
						method: "GET",
						headers: {
							Host: "localhost",
						},
					},
				);

				expect(response.status).toBe(200);
				const html = await response.text();
				expect(html).toContain("Authentication error");
				expect(html).toContain(error);
			}
		});
	});

	describe("OAuth Callback - Success Paths", () => {
		it("should successfully complete OAuth flow with valid code and state", async () => {
			// First, register a client with the OAuth provider
			const clientId = "test-mcp-client";
			const clientRedirectUri = "http://localhost:3000/callback";

			const clientInfo = {
				clientId: clientId,
				redirectUris: [clientRedirectUri],
				clientName: "Test MCP Client",
			};

			await env.OAUTH_KV.put(`client:${clientId}`, JSON.stringify(clientInfo));

			// Create a valid state in KV by simulating the authorize flow
			const testState = "test-oauth-state-123";
			const testCode = "test-auth-code-456";

			// Store state data in KV that the callback will retrieve
			const stateData = {
				redirectUri: "https://localhost/auth/callback",
				clientRedirectUri: clientRedirectUri,
				codeVerifier: "test-verifier-123",
				codeChallenge: "test-challenge-456",
				clientId: clientId,
				state: testState,
				oauthReqInfo: {
					responseType: "code",
					clientId: clientId,
					redirectUri: clientRedirectUri,
					state: "client-state-789",
					scope: ["measurements"],
				},
				createdAt: Date.now(),
			};

			await env.OAUTH_KV.put(`oauth_state_${testState}`, JSON.stringify(stateData), {
				expirationTtl: 600,
			});

			// Now call the callback with valid code and state
			const response = await SELF.fetch(
				`https://localhost/auth/callback?code=${testCode}&state=${testState}`,
				{
					method: "GET",
					headers: {
						Host: "localhost",
					},
					redirect: "manual",
				},
			);

			// Should redirect to the client's redirect URI with authorization code
			expect(response.status).toBe(302);
			const location = response.headers.get("Location");
			expect(location).toBeTruthy();
			expect(location).toContain("http://localhost:3000/callback");
			expect(location).toContain("code=");

			// Verify token exchange was attempted
			expect(mockAPI.mockFetch).toHaveBeenCalledWith(
				expect.stringContaining("auth.globalping.io/oauth/token"),
				expect.objectContaining({
					method: "POST",
				}),
			);

			// Verify user data was fetched
			expect(mockAPI.mockFetch).toHaveBeenCalledWith(
				expect.stringContaining("auth.globalping.io/oauth/token/introspect"),
				expect.objectContaining({
					method: "POST",
				}),
			);

			// Verify state was deleted from KV
			const deletedState = await env.OAUTH_KV.get(`oauth_state_${testState}`);
			expect(deletedState).toBeNull();
		});

		it("should handle token exchange errors gracefully", async () => {
			// Override mock to return error for token exchange
			const errorMockFetch = vi.fn(
				async (input: string | URL | Request, init?: RequestInit) => {
					const urlString =
						typeof input === "string"
							? input
							: input instanceof URL
								? input.toString()
								: input.url;

					if (
						urlString.includes("auth.globalping.io/oauth/token") &&
						!urlString.includes("/introspect")
					) {
						return new Response(JSON.stringify({ error: "invalid_grant" }), {
							status: 400,
							headers: { "Content-Type": "application/json" },
						});
					}

					return mockAPI.originalFetch(input, init);
				},
			);

			globalThis.fetch = errorMockFetch as any;

			const testState = "test-token-error-state";
			const stateData = {
				redirectUri: "https://localhost/auth/callback",
				clientRedirectUri: "http://localhost:3000/callback",
				codeVerifier: "test-verifier",
				codeChallenge: "test-challenge",
				clientId: "test-client",
				state: testState,
				oauthReqInfo: {
					responseType: "code",
					clientId: "test-client",
					redirectUri: "http://localhost:3000/callback",
					state: "client-state",
					scope: ["measurements"],
				},
				createdAt: Date.now(),
			};

			await env.OAUTH_KV.put(`oauth_state_${testState}`, JSON.stringify(stateData), {
				expirationTtl: 600,
			});

			const response = await SELF.fetch(
				`https://localhost/auth/callback?code=test-code&state=${testState}`,
				{
					method: "GET",
					headers: {
						Host: "localhost",
					},
				},
			);

			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toContain("Token error");
		});

		it("should handle user data retrieval errors gracefully", async () => {
			// Override mock to return error for user data introspection
			const errorMockFetch = vi.fn(
				async (input: string | URL | Request, init?: RequestInit) => {
					const urlString =
						typeof input === "string"
							? input
							: input instanceof URL
								? input.toString()
								: input.url;

					if (
						urlString.includes("auth.globalping.io/oauth/token") &&
						!urlString.includes("/introspect")
					) {
						return new Response(
							JSON.stringify({
								access_token: "test-token",
								token_type: "Bearer",
								expires_in: 3600,
							}),
							{
								status: 200,
								headers: { "Content-Type": "application/json" },
							},
						);
					}

					if (urlString.includes("/introspect")) {
						return new Response(JSON.stringify({ error: "invalid_token" }), {
							status: 401,
							headers: { "Content-Type": "application/json" },
						});
					}

					return mockAPI.originalFetch(input, init);
				},
			);

			globalThis.fetch = errorMockFetch as any;

			const testState = "test-userdata-error-state";
			const stateData = {
				redirectUri: "https://localhost/auth/callback",
				clientRedirectUri: "http://localhost:3000/callback",
				codeVerifier: "test-verifier",
				codeChallenge: "test-challenge",
				clientId: "test-client",
				state: testState,
				oauthReqInfo: {
					responseType: "code",
					clientId: "test-client",
					redirectUri: "http://localhost:3000/callback",
					state: "client-state",
					scope: ["measurements"],
				},
				createdAt: Date.now(),
			};

			await env.OAUTH_KV.put(`oauth_state_${testState}`, JSON.stringify(stateData), {
				expirationTtl: 600,
			});

			const response = await SELF.fetch(
				`https://localhost/auth/callback?code=test-code&state=${testState}`,
				{
					method: "GET",
					headers: {
						Host: "localhost",
					},
				},
			);

			expect(response.status).toBe(200);
			const html = await response.text();
			expect(html).toContain("Failed to get user data");
		});
	});

	describe("Error Response Format", () => {
		it("should return HTML error pages with proper structure", async () => {
			const response = await SELF.fetch("https://localhost/auth/callback", {
				method: "GET",
				headers: {
					Host: "localhost",
				},
			});

			expect(response.status).toBe(200);
			expect(response.headers.get("Content-Type")).toContain("text/html");

			const html = await response.text();
			expect(html).toContain("<!DOCTYPE html>");
			expect(html).toContain("<html");
			expect(html).toContain("</html>");
			expect(html).toContain("Globalping MCP Server");
		});

		it("should include error message in response body", async () => {
			const response = await SELF.fetch(
				"https://localhost/auth/callback?error=custom_error",
				{
					method: "GET",
					headers: {
						Host: "localhost",
					},
				},
			);

			const html = await response.text();
			expect(html).toContain("custom_error");
			expect(html).toContain("Authentication error");
		});
	});
});
