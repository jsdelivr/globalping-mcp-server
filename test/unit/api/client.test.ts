/**
 * Tests for api/client.ts (using official globalping library)
 */

import type { TypedMeasurementRequest } from "globalping";
import { Globalping } from "globalping";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	createMeasurement,
	getLocations,
	getMeasurement,
	getRateLimits,
	pollMeasurementResult,
	runMeasurement,
} from "../../../src/api/client";

// Mock the Globalping module
vi.mock("globalping");

describe("createMeasurement", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should create measurement successfully", async () => {
		const options = {
			type: "ping" as const,
			target: "google.com",
			limit: 3,
		};
		const token = "test-token-123";

		const mockResult = {
			ok: true as const,
			data: { id: "measurement-123", probesCount: 3 },
		};

		const createMeasurementMock = vi.fn().mockResolvedValue(mockResult);
		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: createMeasurementMock,
			} as any;
		});

		const result = await createMeasurement(options, token);

		expect(result).toEqual({ id: "measurement-123", probesCount: 3 });
	});

	it("should throw error when no token provided", async () => {
		const options = {
			type: "ping" as const,
			target: "google.com",
		};

		await expect(createMeasurement(options, "")).rejects.toThrow("No token provided");
	});

	it("should handle API error response", async () => {
		const options = {
			type: "ping" as const,
			target: "invalid",
		};
		const token = "test-token-123";

		const mockResult = {
			ok: false as const,
			data: {
				error: {
					type: "validation_error",
					message: "Parameter validation failed.",
					params: { target: '"target" does not match any of the allowed types' },
				},
			},
			response: { status: 400 },
		};

		const createMeasurementMock = vi.fn().mockResolvedValue(mockResult);
		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: createMeasurementMock,
			} as any;
		});
		vi.mocked(Globalping.isHttpStatus).mockReturnValue(false);

		await expect(createMeasurement(options, token)).rejects.toThrow(
			"Globalping API error (400)",
		);
	});

	it("should handle auth error (401)", async () => {
		const options = {
			type: "ping" as const,
			target: "google.com",
		};
		const token = "invalid-token";

		const mockResult = {
			ok: false as const,
			data: { error: { type: "unauthorized", message: "Unauthorized." } },
			response: { status: 401 },
		};

		const createMeasurementMock = vi.fn().mockResolvedValue(mockResult);
		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: createMeasurementMock,
			} as any;
		});
		vi.mocked(Globalping.isHttpStatus).mockReturnValueOnce(true);

		await expect(createMeasurement(options, token)).rejects.toThrow();
	});
});

describe("pollMeasurementResult", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should await measurement and return result", async () => {
		const measurementId = "test-measurement-id";
		const token = "test-token-123";

		const mockResult = {
			ok: true as const,
			data: {
				id: measurementId,
				type: "ping",
				status: "finished",
				createdAt: "2024-01-01T00:00:00Z",
				updatedAt: "2024-01-01T00:00:10Z",
				target: "google.com",
				probesCount: 1,
				results: [],
			},
		};

		const awaitMeasurementMock = vi.fn().mockResolvedValue(mockResult);
		vi.mocked(Globalping).mockImplementation(function () {
			return {
				awaitMeasurement: awaitMeasurementMock,
			} as any;
		});

		const result = await pollMeasurementResult(measurementId, token);

		expect(result).toEqual(mockResult.data);
	});

	it("should throw error when no token provided", async () => {
		await expect(pollMeasurementResult("id", "")).rejects.toThrow("No token provided");
	});
});

describe("getMeasurement", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should return an in-progress measurement without waiting", async () => {
		const data = {
			id: "measurement-123",
			type: "ping",
			status: "in-progress",
			createdAt: "2024-01-01T00:00:00Z",
			updatedAt: "2024-01-01T00:00:01Z",
			target: "google.com",
			probesCount: 1,
			results: [{ result: { status: "in-progress", rawOutput: "" } }],
		};

		const getMeasurementMock = vi.fn().mockResolvedValue({ ok: true as const, data });
		vi.mocked(Globalping).mockImplementation(function () {
			return { getMeasurement: getMeasurementMock } as any;
		});

		const result = await getMeasurement("measurement-123", "test-token-123");

		expect(result).toEqual(data);
		expect(getMeasurementMock).toHaveBeenCalledWith("measurement-123");
	});

	it("should throw error when no token provided", async () => {
		await expect(getMeasurement("id", "")).rejects.toThrow("No token provided");
	});
});

describe("runMeasurement", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should add the measurement ID to the error when waiting fails", async () => {
		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: vi.fn().mockResolvedValue({
					ok: true as const,
					data: { id: "measurement-123", probesCount: 3 },
				}),
				awaitMeasurement: vi.fn().mockRejectedValue(new Error("Network failure.")),
			} as any;
		});

		await expect(
			runMeasurement({ type: "ping", target: "google.com" }, "test-token-123"),
		).rejects.toThrow("Network failure.\nMeasurement ID: measurement-123");
	});

	it("should not repeat the measurement ID when the error already has it", async () => {
		const message = "Timed out waiting for measurement measurement-123 to finish.";

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: vi.fn().mockResolvedValue({
					ok: true as const,
					data: { id: "measurement-123", probesCount: 3 },
				}),
				awaitMeasurement: vi.fn().mockRejectedValue(new Error(message)),
			} as any;
		});

		const error = await runMeasurement(
			{ type: "ping", target: "google.com" },
			"test-token-123",
		).catch((e) => e);

		expect(error.message).toBe(message);
	});

	it("should not change the error when the request is cancelled", async () => {
		const controller = new AbortController();
		const abortError = new Error("Aborted");

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: vi.fn().mockResolvedValue({
					ok: true as const,
					data: { id: "measurement-123", probesCount: 3 },
				}),
				awaitMeasurement: vi.fn().mockImplementation(async () => {
					controller.abort();
					throw abortError;
				}),
			} as any;
		});

		await expect(
			runMeasurement(
				{ type: "ping", target: "google.com" },
				"test-token-123",
				controller.signal,
			),
		).rejects.toBe(abortError);
	});

	it("should create and await measurement successfully", async () => {
		const options: TypedMeasurementRequest = {
			type: "ping",
			target: "google.com",
		};
		const token = "test-token-123";

		const createResult = {
			ok: true as const,
			data: { id: "measurement-123", probesCount: 3 },
		};

		const awaitResult = {
			ok: true as const,
			data: {
				id: "measurement-123",
				type: "ping",
				status: "finished",
				createdAt: "2024-01-01T00:00:00Z",
				updatedAt: "2024-01-01T00:00:10Z",
				target: "google.com",
				probesCount: 3,
				results: [],
			},
		};

		const createMeasurementMock = vi.fn().mockResolvedValue(createResult);
		const awaitMeasurementMock = vi.fn().mockResolvedValue(awaitResult);
		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: createMeasurementMock,
				awaitMeasurement: awaitMeasurementMock,
			} as any;
		});

		const result = await runMeasurement(options, token);

		expect(result).toEqual(awaitResult.data);
	});

	it("should set default limit if not specified", async () => {
		const options: TypedMeasurementRequest = {
			type: "ping",
			target: "google.com",
		};
		const token = "test-token-123";

		const createMeasurementMock = vi.fn().mockResolvedValue({
			ok: true as const,
			data: { id: "test", probesCount: 3 },
		});

		const awaitMeasurementMock = vi.fn().mockResolvedValue({
			ok: true as const,
			data: {
				id: "test",
				type: "ping",
				status: "finished",
				createdAt: "",
				updatedAt: "",
				target: "google.com",
				probesCount: 3,
				results: [],
			},
		});

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: createMeasurementMock,
				awaitMeasurement: awaitMeasurementMock,
			} as any;
		});

		await runMeasurement(options, token);

		const createCall = createMeasurementMock.mock.calls[0][0];
		expect(createCall.limit).toBe(3); // Default limit
	});

	it("should use the number of locations as the default limit when it is above 3", async () => {
		const createMeasurementMock = vi.fn().mockResolvedValue({
			ok: true as const,
			data: { id: "test", probesCount: 5 },
		});

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: createMeasurementMock,
				awaitMeasurement: vi.fn().mockResolvedValue({ ok: true as const, data: {} }),
			} as any;
		});

		const locations = ["US", "DE", "JP", "BR", "AU"].map((magic) => ({ magic }));
		await runMeasurement({ type: "ping", target: "google.com", locations }, "test-token-123");
		await runMeasurement(
			{ type: "ping", target: "google.com", locations: locations.slice(0, 2) },
			"test-token-123",
		);

		expect(createMeasurementMock.mock.calls[0][0].limit).toBe(5);
		expect(createMeasurementMock.mock.calls[1][0].limit).toBe(3);
	});

	it("should cap limit at maximum", async () => {
		const options: TypedMeasurementRequest = {
			type: "ping",
			target: "google.com",
			limit: 200,
		};
		const token = "test-token-123";

		const createMeasurementMock = vi.fn().mockResolvedValue({
			ok: true as const,
			data: { id: "test", probesCount: 100 },
		});

		const awaitMeasurementMock = vi.fn().mockResolvedValue({
			ok: true as const,
			data: {
				id: "test",
				type: "ping",
				status: "finished",
				createdAt: "",
				updatedAt: "",
				target: "google.com",
				probesCount: 100,
				results: [],
			},
		});

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: createMeasurementMock,
				awaitMeasurement: awaitMeasurementMock,
			} as any;
		});

		await runMeasurement(options, token);

		const createCall = createMeasurementMock.mock.calls[0][0];
		expect(createCall.limit).toBe(100); // Capped at max
	});

	it("should set limit to default if below 1", async () => {
		const options: TypedMeasurementRequest = {
			type: "ping",
			target: "google.com",
			limit: 0,
		};
		const token = "test-token-123";

		const createMeasurementMock = vi.fn().mockResolvedValue({
			ok: true as const,
			data: { id: "test", probesCount: 1 },
		});

		const awaitMeasurementMock = vi.fn().mockResolvedValue({
			ok: true as const,
			data: {
				id: "test",
				type: "ping",
				status: "finished",
				createdAt: "",
				updatedAt: "",
				target: "google.com",
				probesCount: 1,
				results: [],
			},
		});

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				createMeasurement: createMeasurementMock,
				awaitMeasurement: awaitMeasurementMock,
			} as any;
		});

		await runMeasurement(options, token);

		const createCall = createMeasurementMock.mock.calls[0][0];
		expect(createCall.limit).toBe(3); // Set to default
	});
});

describe("getLocations", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should fetch locations successfully", async () => {
		const token = "test-token-123";

		const mockLocations = [
			{
				location: {
					continent: "NA",
					country: "US",
					city: "New York",
				},
			},
		];

		const listProbesMock = vi.fn().mockResolvedValue({
			ok: true as const,
			data: mockLocations,
		});

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				listProbes: listProbesMock,
			} as any;
		});

		const result = await getLocations(token);

		expect(result).toEqual(mockLocations);
	});

	it("should throw error when no token provided", async () => {
		await expect(getLocations("")).rejects.toThrow("No token provided");
	});

	it("should handle API error", async () => {
		const token = "test-token-123";

		const listProbesMock = vi.fn().mockResolvedValue({
			ok: false as const,
			data: { error: { type: "api_error", message: "Internal Server Error." } },
			response: { status: 500 },
		});

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				listProbes: listProbesMock,
			} as any;
		});
		vi.mocked(Globalping.isHttpStatus).mockReturnValue(false);

		await expect(getLocations(token)).rejects.toThrow();
	});
});

describe("getRateLimits", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should fetch rate limits successfully", async () => {
		const token = "test-token-123";

		const mockLimits = {
			rateLimit: {
				measurements: {
					create: { limit: 100, remaining: 95, reset: 1234567890 },
				},
			},
		};

		const getLimitsMock = vi.fn().mockResolvedValue({
			ok: true as const,
			data: mockLimits,
		});

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				getLimits: getLimitsMock,
			} as any;
		});

		const result = await getRateLimits(token);

		expect(result).toEqual(mockLimits);
	});

	it("should throw error when no token provided", async () => {
		await expect(getRateLimits("")).rejects.toThrow("No token provided");
	});

	it("should handle API error", async () => {
		const token = "test-token-123";

		const getLimitsMock = vi.fn().mockResolvedValue({
			ok: false as const,
			data: { error: { type: "api_error", message: "Internal Server Error." } },
			response: { status: 500 },
		});

		vi.mocked(Globalping).mockImplementation(function () {
			return {
				getLimits: getLimitsMock,
			} as any;
		});
		vi.mocked(Globalping.isHttpStatus).mockReturnValue(false);

		await expect(getRateLimits(token)).rejects.toThrow();
	});
});
