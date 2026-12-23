import { beforeEach, describe, expect, it, vi } from "vitest";

const mockReadViraConnection = vi.hoisted(() => vi.fn());
const mockLoadActor = vi.hoisted(() => vi.fn());
const mockBuildViraServer = vi.hoisted(() => vi.fn());

vi.mock("@/lib/vira/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/vira/connection")>();
  return { ...actual, readViraConnection: mockReadViraConnection };
});

vi.mock("@/lib/vira/akses", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/vira/akses")>();
  return { ...actual, loadActor: mockLoadActor };
});

vi.mock("@/lib/vira/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/vira/server")>();
  return { ...actual, buildViraServer: mockBuildViraServer };
});

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { VIRA_SERVICE_KEY_HEADER } from "@/lib/vira/config";
import { signViraToken } from "@/lib/vira/token";
import { DELETE, GET, POST } from "./route";

const SECRET = "test-vira-token-secret-0123456789abcdefg";
const CURRENT_KEY = "test-vira-current-key-0123456789abcdef";
const PENDING_KEY = "test-vira-pending-key-fedcba9876543210";

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "vira-test", version: "1.0.0" },
  },
};

function storedConnection(overrides: Record<string, unknown> = {}) {
  return {
    status: "ok" as const,
    connection: {
      current: {
        appId: "app_1",
        appName: "Elorae",
        domain: "https://elorae.cloud",
        serviceKey: CURRENT_KEY,
      },
      pending: {
        appId: "app_1",
        appName: "Elorae",
        domain: "https://elorae.cloud",
        serviceKey: PENDING_KEY,
      },
      tokenSecret: SECRET,
      settings: { chatLanguage: "id" as const, approvalMinutes: 15 },
      connectedById: "u-admin",
      connectedByName: "Admin",
      connectedAt: "2026-12-23T00:00:00.000Z",
      lastCheck: null,
      ...overrides,
    },
  };
}

function makeRequest(opts: {
  serviceKey?: string | null;
  token?: string | null;
  origin?: string;
} = {}): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (opts.origin) headers.origin = opts.origin;
  if (opts.serviceKey !== null) {
    headers[VIRA_SERVICE_KEY_HEADER] = opts.serviceKey ?? CURRENT_KEY;
  }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return new Request("http://web:3000/api/vira/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify(INIT),
  });
}

describe("POST /api/vira/mcp (unit, mocked DB)", () => {
  beforeEach(() => {
    mockReadViraConnection.mockReset();
    mockReadViraConnection.mockResolvedValue(storedConnection());
    mockLoadActor.mockReset();
    mockLoadActor.mockResolvedValue({ id: "u-1", name: "Admin", permissions: ["*"] });
    mockBuildViraServer.mockReset();
    mockBuildViraServer.mockImplementation(() => new McpServer({ name: "elorae", version: "1.0.0" }));
  });

  it("Origin header → 403 bad_origin without reading DB", async () => {
    const res = await POST(makeRequest({ origin: "https://elorae.cloud" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "bad_origin" });
    expect(mockReadViraConnection).not.toHaveBeenCalled();
  });

  it("missing, undecryptable, or unconfigured ENCRYPTION_KEY → 401 bad_service_key", async () => {
    for (const status of ["missing", "undecryptable", "unconfigured_key"] as const) {
      mockReadViraConnection.mockResolvedValueOnce({ status });
      const res = await POST(makeRequest());
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "bad_service_key" });
    }
  });

  it("accepts both current and pending service key, reads DB once, passes stored domain and approvalMinutes", async () => {
    const { token } = await signViraToken({ userId: "u-1", passwordHash: "h", tokenSecret: SECRET });

    const resCurrent = await POST(makeRequest({ serviceKey: CURRENT_KEY, token }));
    expect(resCurrent.status).toBe(200);
    expect(mockReadViraConnection).toHaveBeenCalledTimes(1);
    expect(mockBuildViraServer).toHaveBeenCalledWith({
      actor: { id: "u-1", name: "Admin", permissions: ["*"] },
      baseUrl: "https://elorae.cloud",
      tokenSecret: SECRET,
      confirmTtlSeconds: 900,
    });

    mockReadViraConnection.mockClear();
    mockBuildViraServer.mockClear();

    const resPending = await POST(makeRequest({ serviceKey: PENDING_KEY, token }));
    expect(resPending.status).toBe(200);
    expect(mockReadViraConnection).toHaveBeenCalledTimes(1);
    expect(mockBuildViraServer).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: "https://elorae.cloud", confirmTtlSeconds: 900 }),
    );
  });

  it("GET and DELETE → 405 with Allow: POST", async () => {
    expect((await GET()).status).toBe(405);
    expect((await DELETE()).status).toBe(405);
  });
});
