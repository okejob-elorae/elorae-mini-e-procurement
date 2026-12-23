import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  authMock,
  headersMock,
  revalidatePathMock,
  loadStateMock,
  startConnectMock,
  pollStatusMock,
  triggerCheckMock,
  startRotateMock,
  disconnectMock,
  updateSettingsMock,
} = vi.hoisted(() => ({
  authMock: vi.fn(),
  headersMock: vi.fn(),
  revalidatePathMock: vi.fn(),
  loadStateMock: vi.fn(),
  startConnectMock: vi.fn(),
  pollStatusMock: vi.fn(),
  triggerCheckMock: vi.fn(),
  startRotateMock: vi.fn(),
  disconnectMock: vi.fn(),
  updateSettingsMock: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  auth: authMock,
}));

vi.mock("next/headers", () => ({
  headers: headersMock,
}));

vi.mock("next/cache", () => ({
  revalidatePath: revalidatePathMock,
}));

vi.mock("@/lib/vira/connect-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/vira/connect-service")>();
  return {
    ...actual,
    loadViraSettingsPageState: loadStateMock,
    startViraConnect: startConnectMock,
    pollViraStatus: pollStatusMock,
    triggerViraCheck: triggerCheckMock,
    startViraKeyRotate: startRotateMock,
    disconnectVira: disconnectMock,
    updateViraSettings: updateSettingsMock,
  };
});

import {
  checkViraConnectionAction,
  connectViraAction,
  disconnectViraAction,
  getViraSettingsStateAction,
  pollViraStatusAction,
  rotateViraKeyAction,
  updateViraSettingsAction,
} from "./vira";

const SAMPLE_STATE = {
  encryptionKeyConfigured: true,
  connected: true,
  hasPending: false,
  appId: "elorae",
  appName: "Elorae",
  pendingAppName: null,
  connectedByName: "Admin",
  connectedAt: "2026-12-23T00:00:00.000Z",
  lastCheck: null,
  settings: { chatLanguage: "id" as const, approvalMinutes: 5 },
};

describe("app/actions/settings/vira", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    headersMock.mockResolvedValue(
      new Headers({
        "x-forwarded-proto": "https",
        "x-forwarded-host": "elorae.cloud",
      }),
    );
  });

  it("refuses unauthenticated callers on every action", async () => {
    authMock.mockResolvedValue(null);
    expect(await getViraSettingsStateAction()).toEqual({ ok: false, error: "forbidden" });
    expect(await connectViraAction({ code: "vc1_x", password: "pw" })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await pollViraStatusAction()).toEqual({ ok: false, error: "forbidden" });
    expect(await checkViraConnectionAction()).toEqual({ ok: false, error: "forbidden" });
    expect(await rotateViraKeyAction({ password: "pw" })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await disconnectViraAction({ password: "pw" })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(
      await updateViraSettingsAction({
        chatLanguage: "en",
        approvalMinutes: 10,
        password: "pw",
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });

  it("refuses non-wildcard users even when they hold settings_security:manage", async () => {
    authMock.mockResolvedValue({
      user: {
        id: "u1",
        name: "Sec",
        permissions: ["settings_security:manage", "vira:use"],
      },
    });
    expect(await connectViraAction({ code: "vc1_x", password: "pw" })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(startConnectMock).not.toHaveBeenCalled();
  });

  it("forwards ownOrigin and revalidates backoffice layout on connect/promote/rotate/disconnect/settings", async () => {
    authMock.mockResolvedValue({
      user: { id: "admin-1", name: "Admin", permissions: ["*"] },
    });

    startConnectMock.mockResolvedValue({
      ok: true,
      state: SAMPLE_STATE,
      completeAccepted: true,
    });
    const conn = await connectViraAction({ code: "vc1_abc", password: "secret" });
    expect(conn.ok).toBe(true);
    expect(startConnectMock).toHaveBeenCalledWith({
      actor: { id: "admin-1", name: "Admin", permissions: ["*"] },
      ownOrigin: "https://elorae.cloud",
      code: "vc1_abc",
      password: "secret",
    });
    expect(revalidatePathMock).toHaveBeenCalledWith("/backoffice", "layout");
    expect(revalidatePathMock).toHaveBeenCalledWith("/backoffice/settings/vira");

    revalidatePathMock.mockClear();
    pollStatusMock.mockResolvedValue({
      ok: true,
      state: SAMPLE_STATE,
      status: "checking",
      promoted: false,
    });
    await pollViraStatusAction();
    expect(revalidatePathMock).not.toHaveBeenCalled();

    pollStatusMock.mockResolvedValue({
      ok: true,
      state: SAMPLE_STATE,
      status: "connected",
      promoted: true,
    });
    await pollViraStatusAction();
    expect(revalidatePathMock).toHaveBeenCalledWith("/backoffice", "layout");

    revalidatePathMock.mockClear();
    startRotateMock.mockResolvedValue({
      ok: true,
      state: SAMPLE_STATE,
      completeAccepted: true,
    });
    await rotateViraKeyAction({ password: "secret" });
    expect(revalidatePathMock).toHaveBeenCalledWith("/backoffice", "layout");

    revalidatePathMock.mockClear();
    disconnectMock.mockResolvedValue({
      ok: true,
      state: { ...SAMPLE_STATE, connected: false },
      viraNotified: true,
    });
    await disconnectViraAction({ password: "secret" });
    expect(revalidatePathMock).toHaveBeenCalledWith("/backoffice", "layout");
  });

  it("rejects non-finite approvalMinutes before calling updateViraSettings", async () => {
    authMock.mockResolvedValue({
      user: { id: "admin-1", name: "Admin", permissions: ["*"] },
    });
    const res = await updateViraSettingsAction({
      chatLanguage: "id",
      approvalMinutes: Number.NaN,
      password: "secret",
    });
    expect(res).toEqual({ ok: false, error: "invalid_settings" });
    expect(updateSettingsMock).not.toHaveBeenCalled();
  });
});
