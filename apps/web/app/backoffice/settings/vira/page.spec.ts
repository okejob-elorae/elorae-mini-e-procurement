import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement } from "react";

const { authMock, headersMock, redirectMock, loadStateMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
  headersMock: vi.fn(),
  redirectMock: vi.fn((target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  }),
  loadStateMock: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  auth: authMock,
}));

vi.mock("next/headers", () => ({
  headers: headersMock,
}));

vi.mock("next/navigation", () => ({
  redirect: redirectMock,
}));

vi.mock("@/lib/vira/connect-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/vira/connect-service")>();
  return {
    ...actual,
    loadViraSettingsPageState: loadStateMock,
  };
});

import ViraSettingsPage from "./page";
import { ViraSettingsClient } from "./ViraSettingsClient";

describe("ViraSettingsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    headersMock.mockResolvedValue(
      new Headers({
        "x-forwarded-proto": "https",
        "x-forwarded-host": "elorae.cloud",
      }),
    );
  });

  it("redirects unauthenticated visitors to /login", async () => {
    authMock.mockResolvedValue(null);
    await expect(ViraSettingsPage()).rejects.toThrow("NEXT_REDIRECT:/login");
    expect(loadStateMock).not.toHaveBeenCalled();
  });

  it("redirects non-wildcard users to /backoffice", async () => {
    authMock.mockResolvedValue({
      user: { id: "u1", name: "User", permissions: ["settings_security:manage", "vira:use"] },
    });
    await expect(ViraSettingsPage()).rejects.toThrow("NEXT_REDIRECT:/backoffice");
    expect(loadStateMock).not.toHaveBeenCalled();
  });

  it("loads sanitized state for top-level admin and passes no secrets to ViraSettingsClient", async () => {
    authMock.mockResolvedValue({
      user: { id: "admin-1", name: "Admin", permissions: ["*"] },
    });
    const publicState = {
      encryptionKeyConfigured: true,
      connected: true,
      hasPending: false,
      appId: "elorae",
      appName: "Elorae",
      pendingAppName: null,
      connectedByName: "Admin",
      connectedAt: "2026-12-23T00:00:00.000Z",
      lastCheck: {
        status: "connected" as const,
        checkedAt: "2026-12-23T00:01:00.000Z",
        lines: [{ name: "mcp", status: "ok", detail: "200" }],
      },
      settings: { chatLanguage: "id" as const, approvalMinutes: 5 },
    };
    loadStateMock.mockResolvedValue({ ok: true, state: publicState });

    const el = await ViraSettingsPage();
    expect(isValidElement(el)).toBe(true);
    expect(el.type).toBe(ViraSettingsClient);
    const props = el.props as { initialState: typeof publicState };
    expect(props.initialState).toEqual(publicState);
    const serialized = JSON.stringify(props);
    expect(serialized).not.toContain("serviceKey");
    expect(serialized).not.toContain("tokenSecret");
    expect(serialized).not.toContain("vsk_");
  });
});
