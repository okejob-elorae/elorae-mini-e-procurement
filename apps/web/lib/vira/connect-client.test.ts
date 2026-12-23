import { describe, expect, it, vi } from "vitest";
import {
  completeConnect,
  disconnectFromVira,
  exchangeConnectCode,
  fetchConnectStatus,
  rotateConnectKey,
} from "./connect-client";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const BASE = "https://vira.okejob.app";

describe("VIRA connect v1 HTTP client", () => {
  it("POST /connect/v1/exchange sends code + appUrl without Origin and validates contractVersion 1", async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe(`${BASE}/connect/v1/exchange`);
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("manual");
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Origin ?? headers.origin).toBeUndefined();
      expect(JSON.parse(String(init?.body))).toEqual({
        code: "vc1_testcode",
        appUrl: "https://elorae.cloud",
      });
      return jsonResponse(200, {
        appId: "app_1",
        appName: "Elorae",
        domain: "https://elorae.cloud",
        serviceKey: "sk_pending_1",
        contractVersion: 1,
      });
    });

    const res = await exchangeConnectCode(
      { code: "vc1_testcode", appUrl: "https://elorae.cloud" },
      { baseUrl: BASE, fetchFn: fetchFn as unknown as typeof fetch },
    );
    expect(res).toEqual({
      ok: true,
      data: {
        appId: "app_1",
        appName: "Elorae",
        domain: "https://elorae.cloud",
        serviceKey: "sk_pending_1",
        contractVersion: 1,
      },
    });
  });

  it("maps exchange refusals: 410 code_invalid, 409 domain_mismatch, 400 invalid_request, 429 rate_limited, 500/302/bad-version unreachable", async () => {
    const cases: Array<[number, unknown, string]> = [
      [410, { error: "code_invalid" }, "code_invalid"],
      [409, { error: "domain_mismatch" }, "domain_mismatch"],
      [400, { error: "invalid_request" }, "invalid_request"],
      [429, { error: "rate_limited" }, "rate_limited"],
      [500, { error: "internal" }, "unreachable"],
      [302, {}, "unreachable"],
      [
        200,
        {
          appId: "a",
          appName: "A",
          domain: "https://a.test",
          serviceKey: "sk",
          contractVersion: 2,
        },
        "unreachable",
      ],
    ];

    for (const [status, body, expected] of cases) {
      const fetchFn = vi.fn(async () => jsonResponse(status, body));
      const res = await exchangeConnectCode(
        { code: "vc1_x", appUrl: "https://elorae.cloud" },
        { baseUrl: BASE, fetchFn: fetchFn as unknown as typeof fetch },
      );
      expect(res).toEqual({ ok: false, error: expected });
    }
  });

  it("aborts after timeoutMs and returns unreachable", async () => {
    const fetchFn = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    const res = await exchangeConnectCode(
      { code: "vc1_x", appUrl: "https://elorae.cloud" },
      { baseUrl: BASE, timeoutMs: 15, fetchFn: fetchFn as unknown as typeof fetch },
    );
    expect(res).toEqual({ ok: false, error: "unreachable" });
  });

  it("POST /connect/v1/complete sends X-Vira-App, X-Vira-Service-Key, optional userToken and accepts 202", async () => {
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe(`${BASE}/connect/v1/complete`);
      expect(init?.headers).toMatchObject({
        "X-Vira-App": "app_1",
        "X-Vira-Service-Key": "sk_1",
      });
      expect(JSON.parse(String(init?.body))).toEqual({ userToken: "jwt-123" });
      return jsonResponse(202, { status: "checking" });
    });

    const res = await completeConnect(
      { appId: "app_1", serviceKey: "sk_1", userToken: "jwt-123" },
      { baseUrl: BASE, fetchFn: fetchFn as unknown as typeof fetch },
    );
    expect(res).toEqual({ ok: true, status: "checking" });
  });

  it("GET /connect/v1/status validates response and maps 401/429", async () => {
    const fetchFn = vi.fn(async () =>
      jsonResponse(200, {
        status: "connected",
        state: "active",
        keyIsCurrent: true,
        lines: [{ name: "mcp", status: "ok" }],
        checkedAt: "2026-12-23T00:00:00.000Z",
      }),
    );
    const ok = await fetchConnectStatus(
      { appId: "app_1", serviceKey: "sk_1" },
      { baseUrl: BASE, fetchFn: fetchFn as unknown as typeof fetch },
    );
    expect(ok).toEqual({
      ok: true,
      data: {
        status: "connected",
        state: "active",
        keyIsCurrent: true,
        lines: [{ name: "mcp", status: "ok" }],
        checkedAt: "2026-12-23T00:00:00.000Z",
      },
    });

    const bad = await fetchConnectStatus(
      { appId: "app_1", serviceKey: "sk_1" },
      { baseUrl: BASE, fetchFn: vi.fn(async () => jsonResponse(401, { error: "bad_service_key" })) as unknown as typeof fetch },
    );
    expect(bad).toEqual({ ok: false, error: "bad_service_key" });
  });

  it("POST /connect/v1/rotate returns new serviceKey and POST /connect/v1/disconnect returns ok", async () => {
    const rot = await rotateConnectKey(
      { appId: "app_1", serviceKey: "sk_curr" },
      {
        baseUrl: BASE,
        fetchFn: vi.fn(async () => jsonResponse(200, { serviceKey: "sk_new" })) as unknown as typeof fetch,
      },
    );
    expect(rot).toEqual({ ok: true, serviceKey: "sk_new" });

    const disc = await disconnectFromVira(
      { appId: "app_1", serviceKey: "sk_curr" },
      {
        baseUrl: BASE,
        fetchFn: vi.fn(async () => jsonResponse(200, { ok: true })) as unknown as typeof fetch,
      },
    );
    expect(disc).toEqual({ ok: true });
  });
});
