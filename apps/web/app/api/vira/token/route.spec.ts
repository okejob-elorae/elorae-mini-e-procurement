import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockReadViraConnection = vi.hoisted(() => vi.fn());

vi.mock("@elorae/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@elorae/db")>();
  return { ...actual, prisma: { user: { findUnique: vi.fn() } } };
});
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/vira/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/vira/connection")>();
  return { ...actual, readViraConnection: mockReadViraConnection };
});

import { prisma } from "@elorae/db";
import { auth } from "@/lib/auth";
import { verifyViraToken } from "@/lib/vira/token";
import { GET, POST } from "./route";

const mockAuth = auth as unknown as ReturnType<typeof vi.fn>;
const mockFindUnique = prisma.user.findUnique as unknown as ReturnType<typeof vi.fn>;

const SECRET = "test-vira-token-secret-0123456789abcdefg";
const SERVICE_KEY = "test-vira-service-key-0123456789abcdef";
const ASAL = "http://localhost:3000";

function connectedRead(domain = ASAL) {
  return {
    status: "ok" as const,
    connection: {
      current: { appId: "app_1", appName: "Elorae", domain, serviceKey: SERVICE_KEY },
      pending: null,
      tokenSecret: SECRET,
      settings: { chatLanguage: "id" as const, approvalMinutes: 5 },
      connectedById: "u-admin",
      connectedByName: "Admin",
      connectedAt: "2026-12-23T00:00:00.000Z",
      lastCheck: null,
    },
  };
}

let nomor = 0;
function penggunaBaru(): string {
  nomor += 1;
  return `u-vira-${nomor}-${Math.random().toString(36).slice(2, 8)}`;
}

function sesi(id: string, permissions: string[]) {
  return { user: { id, permissions } };
}

function minta(headers: Record<string, string> = { origin: ASAL }): Request {
  return new Request(`${ASAL}/api/vira/token`, { method: "POST", headers });
}

describe("POST /api/vira/token", () => {
  beforeEach(() => {
    mockAuth.mockReset();
    mockFindUnique.mockReset();
    mockFindUnique.mockResolvedValue({ passwordHash: "hash" });
    mockReadViraConnection.mockReset();
    mockReadViraConnection.mockResolvedValue(connectedRead());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("no session → 401", async () => {
    mockAuth.mockResolvedValue(null);
    const res = await POST(minta());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthenticated" });
  });

  it("missing Origin → 403 bad_origin", async () => {
    mockAuth.mockResolvedValue(sesi(penggunaBaru(), ["*"]));
    const res = await POST(minta({}));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "bad_origin" });
  });

  it("foreign Origin → 403 bad_origin", async () => {
    mockAuth.mockResolvedValue(sesi(penggunaBaru(), ["*"]));
    const res = await POST(minta({ origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "bad_origin" });
  });

  it("forwarded host origin matches stored domain → 200; mismatched stored domain → 503", async () => {
    mockAuth.mockResolvedValue(sesi(penggunaBaru(), ["*"]));
    mockReadViraConnection.mockResolvedValue(connectedRead("https://elorae.test"));

    const mismatch = await POST(minta({ origin: ASAL }));
    expect(mismatch.status).toBe(503);
    expect(await mismatch.json()).toEqual({ error: "not_configured" });

    const matched = await POST(
      minta({
        origin: "https://elorae.test",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "elorae.test",
      }),
    );
    expect(matched.status).toBe(200);
  });

  it("session without vira:use → 403 forbidden", async () => {
    mockAuth.mockResolvedValue(sesi(penggunaBaru(), ["items:view"]));
    const res = await POST(minta());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it('session with ["*"] → 200', async () => {
    mockAuth.mockResolvedValue(sesi(penggunaBaru(), ["*"]));
    expect((await POST(minta())).status).toBe(200);
  });

  it("missing, undecryptable, or pending-only connection → 503 not_configured", async () => {
    mockAuth.mockResolvedValue(sesi(penggunaBaru(), ["vira:use"]));
    for (const state of [
      { status: "missing" as const },
      { status: "undecryptable" as const },
      { status: "unconfigured_key" as const },
      {
        status: "ok" as const,
        connection: { ...connectedRead().connection, current: null },
      },
    ]) {
      mockReadViraConnection.mockResolvedValueOnce(state);
      const res = await POST(minta());
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "not_configured" });
    }
  });

  it("user gone from the DB → 401 unauthenticated", async () => {
    mockAuth.mockResolvedValue(sesi(penggunaBaru(), ["vira:use"]));
    mockFindUnique.mockResolvedValue(null);
    const res = await POST(minta());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthenticated" });
  });

  it("the 11th call within a minute for the same user → 429 with Retry-After", async () => {
    const id = penggunaBaru();
    mockAuth.mockResolvedValue(sesi(id, ["vira:use"]));
    for (let i = 0; i < 10; i++) expect((await POST(minta())).status).toBe(200);
    const res = await POST(minta());
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "rate_limited" });
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    mockAuth.mockResolvedValue(sesi(penggunaBaru(), ["vira:use"]));
    expect((await POST(minta())).status).toBe(200);
  });

  it("success → reads connection once, mints verifiable token, never leaks secrets", async () => {
    const id = penggunaBaru();
    mockAuth.mockResolvedValue(sesi(id, ["vira:use"]));
    const sebelum = Date.now();
    const res = await POST(minta());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mockReadViraConnection).toHaveBeenCalledTimes(1);
    const raw = await res.text();
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain(SERVICE_KEY);
    const body = JSON.parse(raw) as { token: string; expiresAt: string };
    expect(Object.keys(body).sort()).toEqual(["expiresAt", "token"]);
    const claims = await verifyViraToken(body.token, { tokenSecret: SECRET });
    expect(claims.sub).toBe(id);
    expect(mockFindUnique).toHaveBeenCalledWith({ where: { id }, select: { passwordHash: true } });
    const kedaluwarsa = new Date(body.expiresAt).getTime();
    expect(body.expiresAt).toBe(new Date(kedaluwarsa).toISOString());
    expect(kedaluwarsa).toBeGreaterThanOrEqual(Math.floor(sebelum / 1000) * 1000 + 600_000);
  });
});

describe("GET /api/vira/token", () => {
  it("→ 405 with Allow: POST", async () => {
    const res = await GET();
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe("POST");
  });
});
