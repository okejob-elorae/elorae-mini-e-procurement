import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ViraWidgetConfig } from "@/components/vira/ViraWidget";

/*
 * Back-office layout gates the VIRA chat widget on vira:use + a valid current
 * connection whose domain matches this app's own origin. Never leaks secrets.
 */

const state = vi.hoisted(() => ({
  sesi: null as { user: { id: string; permissions: string[] } } | null,
  headersMap: new Map<string, string>(),
  readResult: { status: "missing" } as unknown,
  lastConfig: null as ViraWidgetConfig | null,
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({
    get: (name: string) => state.headersMap.get(name.toLowerCase()) ?? null,
  })),
}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => state.sesi) }));
vi.mock("@/lib/vira/connection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/vira/connection")>();
  return { ...actual, readViraConnection: vi.fn(async () => state.readResult) };
});
vi.mock("./BackofficeShell", () => ({
  BackofficeShell: ({ children }: { children: unknown }) =>
    createElement("div", { "data-shell": "1" }, children as never),
}));
vi.mock("@/components/vira/ViraWidget", () => ({
  ViraWidget: ({ config }: { config: ViraWidgetConfig | null }) => {
    state.lastConfig = config;
    return config ? createElement("span", { "data-vira": config.app }) : null;
  },
}));

const { default: BackofficeLayout } = await import("./layout");

const ISI = createElement("main", null, "isi");

function connected(domain = "https://elorae.cloud") {
  return {
    status: "ok" as const,
    connection: {
      current: {
        appId: "app_elorae_prod",
        appName: "Elorae",
        domain,
        serviceKey: "sk_must_never_leak",
      },
      pending: null,
      tokenSecret: "tok_must_never_leak_0123456789abcdef0123",
      settings: { chatLanguage: "en" as const, approvalMinutes: 10 },
      connectedById: "u1",
      connectedByName: "Admin",
      connectedAt: "2026-12-23T00:00:00.000Z",
      lastCheck: null,
    },
  };
}

beforeEach(() => {
  state.sesi = null;
  state.headersMap = new Map([
    ["x-forwarded-proto", "https"],
    ["x-forwarded-host", "elorae.cloud"],
  ]);
  state.readResult = connected();
  state.lastConfig = null;
});

describe("backoffice layout — VIRA widget gate", () => {
  it("session without vira:use → widget config is null", async () => {
    state.sesi = { user: { id: "u1", permissions: ["dashboard:view"] } };
    const tree = await BackofficeLayout({ children: ISI });
    expect(isValidElement(tree)).toBe(true);
    const html = renderToStaticMarkup(tree as ReactElement);
    expect(state.lastConfig).toBeNull();
    expect(html).not.toContain("data-vira=");
    expect(html).toContain("isi");
  });

  it('session with "*" + matching current connection → passes connected appId, URLs, and locale without secrets', async () => {
    state.sesi = { user: { id: "admin", permissions: ["*"] } };
    const tree = await BackofficeLayout({ children: ISI });
    const html = renderToStaticMarkup(tree as ReactElement);
    expect(state.lastConfig).toEqual({
      app: "app_elorae_prod",
      runtimeUrl: "https://vira.okejob.app",
      widgetUrl: "https://vira.okejob.app/widget/v1/vira.js",
      locale: "en",
    });
    expect(html).toContain('data-vira="app_elorae_prod"');
    expect(JSON.stringify(state.lastConfig)).not.toContain("sk_must_never_leak");
    expect(JSON.stringify(state.lastConfig)).not.toContain("tok_must_never_leak");
  });

  it("domain mismatch, undecryptable, or pending-only → widget hidden without throwing", async () => {
    state.sesi = { user: { id: "admin", permissions: ["*"] } };
    for (const readResult of [
      connected("https://other.elorae.cloud"),
      { status: "undecryptable" },
      { status: "unconfigured_key" },
      { status: "missing" },
      { status: "ok", connection: { ...connected().connection, current: null } },
    ]) {
      state.readResult = readResult;
      const tree = await BackofficeLayout({ children: ISI });
      renderToStaticMarkup(tree as ReactElement);
      expect(state.lastConfig).toBeNull();
    }
  });
});
