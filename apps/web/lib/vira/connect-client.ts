import { z } from "zod";
import {
  getViraBaseUrl,
  VIRA_CONNECT_PREFIX,
  VIRA_CONNECT_TIMEOUT_MS,
} from "./config";

export type ViraConnectClientError =
  | "code_invalid"
  | "domain_mismatch"
  | "invalid_request"
  | "bad_service_key"
  | "rate_limited"
  | "unreachable";

export type ViraExchangeResult =
  | {
      ok: true;
      data: {
        appId: string;
        appName: string;
        domain: string;
        serviceKey: string;
        contractVersion: 1;
      };
    }
  | { ok: false; error: ViraConnectClientError };

export type ViraCompleteResult =
  | { ok: true; status: "checking" }
  | { ok: false; error: ViraConnectClientError };

export type ViraStatusData = {
  status: "checking" | "connected" | "failed" | "pending";
  state: string;
  keyIsCurrent: boolean;
  lines: Array<{ name: string; status: string; detail?: string }>;
  checkedAt: string | null;
};

export type ViraStatusResult =
  | { ok: true; data: ViraStatusData }
  | { ok: false; error: ViraConnectClientError };

export type ViraRotateResult =
  | { ok: true; serviceKey: string }
  | { ok: false; error: ViraConnectClientError };

export type ViraDisconnectResult =
  | { ok: true }
  | { ok: false; error: ViraConnectClientError };

const exchangeResponseSchema = z.object({
  appId: z.string().min(1).max(191),
  appName: z.string().min(1).max(191),
  domain: z.string().min(1).max(255),
  serviceKey: z.string().min(1).max(512),
  contractVersion: z.literal(1),
});

const statusLineSchema = z.object({
  name: z.string().min(1).max(191),
  status: z.string().min(1).max(64),
  detail: z.string().max(512).optional(),
});

const statusResponseSchema = z.object({
  status: z.enum(["checking", "connected", "failed", "pending"]),
  state: z.string().max(64),
  keyIsCurrent: z.boolean(),
  lines: z.array(statusLineSchema).max(50),
  checkedAt: z.string().nullable(),
});

const rotateResponseSchema = z.object({
  serviceKey: z.string().min(1).max(512),
});

const errorBodySchema = z.object({
  error: z.string().min(1).max(64),
});

export type ViraFetchOptions = {
  baseUrl?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
};

async function viraRequest(
  path: string,
  init: { method: "GET" | "POST"; headers?: Record<string, string>; body?: string },
  opts: ViraFetchOptions = {},
): Promise<{ status: number; json: unknown } | { networkError: true }> {
  const baseUrl = (opts.baseUrl ?? getViraBaseUrl()).replace(/\/+$/, "");
  const timeoutMs = opts.timeoutMs ?? VIRA_CONNECT_TIMEOUT_MS;
  const fetchFn = opts.fetchFn ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...init.headers,
    };
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetchFn(`${baseUrl}${VIRA_CONNECT_PREFIX}${path}`, {
      method: init.method,
      headers,
      body: init.body,
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      return { networkError: true };
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, json };
  } catch {
    return { networkError: true };
  } finally {
    clearTimeout(timer);
  }
}

function readErrorCode(json: unknown): string | null {
  const parsed = errorBodySchema.safeParse(json);
  return parsed.success ? parsed.data.error : null;
}

function mapAuthError(status: number, json: unknown): ViraConnectClientError {
  if (status === 401) return "bad_service_key";
  if (status === 429) return "rate_limited";
  const code = readErrorCode(json);
  if (code === "bad_service_key") return "bad_service_key";
  if (code === "rate_limited") return "rate_limited";
  return "unreachable";
}

function authHeaders(appId: string, serviceKey: string): Record<string, string> {
  return {
    "X-Vira-App": appId,
    "X-Vira-Service-Key": serviceKey,
  };
}

/** POST /connect/v1/exchange — trades one-time connect code for a pending service key. */
export async function exchangeConnectCode(
  input: { code: string; appUrl: string },
  opts?: ViraFetchOptions,
): Promise<ViraExchangeResult> {
  const res = await viraRequest(
    "/exchange",
    {
      method: "POST",
      body: JSON.stringify({ code: input.code, appUrl: input.appUrl }),
    },
    opts,
  );
  if ("networkError" in res) return { ok: false, error: "unreachable" };

  if (res.status === 200) {
    const parsed = exchangeResponseSchema.safeParse(res.json);
    if (!parsed.success) return { ok: false, error: "unreachable" };
    return { ok: true, data: parsed.data };
  }

  const code = readErrorCode(res.json);
  if (res.status === 410 || code === "code_invalid") return { ok: false, error: "code_invalid" };
  if (res.status === 409 || code === "domain_mismatch") {
    return { ok: false, error: "domain_mismatch" };
  }
  if (res.status === 400 || code === "invalid_request") {
    return { ok: false, error: "invalid_request" };
  }
  if (res.status === 429 || code === "rate_limited") return { ok: false, error: "rate_limited" };
  return { ok: false, error: "unreachable" };
}

/** POST /connect/v1/complete — asks VIRA to run its background check (returns 202 immediately). */
export async function completeConnect(
  input: { appId: string; serviceKey: string; userToken?: string },
  opts?: ViraFetchOptions,
): Promise<ViraCompleteResult> {
  const body = input.userToken ? JSON.stringify({ userToken: input.userToken }) : "{}";
  const res = await viraRequest(
    "/complete",
    {
      method: "POST",
      headers: authHeaders(input.appId, input.serviceKey),
      body,
    },
    opts,
  );
  if ("networkError" in res) return { ok: false, error: "unreachable" };
  if (res.status === 202 || res.status === 200) return { ok: true, status: "checking" };
  return { ok: false, error: mapAuthError(res.status, res.json) };
}

/** GET /connect/v1/status — checks whether the presented key passed and is now current. */
export async function fetchConnectStatus(
  input: { appId: string; serviceKey: string },
  opts?: ViraFetchOptions,
): Promise<ViraStatusResult> {
  const res = await viraRequest(
    "/status",
    {
      method: "GET",
      headers: authHeaders(input.appId, input.serviceKey),
    },
    opts,
  );
  if ("networkError" in res) return { ok: false, error: "unreachable" };
  if (res.status === 200) {
    const parsed = statusResponseSchema.safeParse(res.json);
    if (!parsed.success) return { ok: false, error: "unreachable" };
    return { ok: true, data: parsed.data };
  }
  return { ok: false, error: mapAuthError(res.status, res.json) };
}

/** POST /connect/v1/rotate — asks VIRA for a new pending service key (current key only). */
export async function rotateConnectKey(
  input: { appId: string; serviceKey: string },
  opts?: ViraFetchOptions,
): Promise<ViraRotateResult> {
  const res = await viraRequest(
    "/rotate",
    {
      method: "POST",
      headers: authHeaders(input.appId, input.serviceKey),
      body: "{}",
    },
    opts,
  );
  if ("networkError" in res) return { ok: false, error: "unreachable" };
  if (res.status === 200) {
    const parsed = rotateResponseSchema.safeParse(res.json);
    if (!parsed.success) return { ok: false, error: "unreachable" };
    return { ok: true, serviceKey: parsed.data.serviceKey };
  }
  return { ok: false, error: mapAuthError(res.status, res.json) };
}

/** POST /connect/v1/disconnect — tells VIRA to wipe keys and return app to registered state. */
export async function disconnectFromVira(
  input: { appId: string; serviceKey: string },
  opts?: ViraFetchOptions,
): Promise<ViraDisconnectResult> {
  const res = await viraRequest(
    "/disconnect",
    {
      method: "POST",
      headers: authHeaders(input.appId, input.serviceKey),
      body: "{}",
    },
    opts,
  );
  if ("networkError" in res) return { ok: false, error: "unreachable" };
  if (res.status === 200) return { ok: true };
  return { ok: false, error: mapAuthError(res.status, res.json) };
}
