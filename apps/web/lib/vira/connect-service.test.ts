import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  settingFindUnique: vi.fn(),
  settingCreate: vi.fn(),
  settingUpdateMany: vi.fn(),
  settingDeleteMany: vi.fn(),
  logAudit: vi.fn(),
}));

vi.mock("@elorae/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@elorae/db")>();
  return {
    ...actual,
    prisma: {
      user: { findUnique: mocks.userFindUnique },
      systemSetting: {
        findUnique: mocks.settingFindUnique,
        create: mocks.settingCreate,
        updateMany: mocks.settingUpdateMany,
        deleteMany: mocks.settingDeleteMany,
      },
    },
  };
});

vi.mock("@/lib/audit", () => ({
  logAudit: mocks.logAudit,
}));

import { decryptViraConnection, encryptViraConnection, type ViraConnectionRecord } from "./connection";
import {
  __resetViraPasswordThrottleForTests,
  disconnectVira,
  loadViraSettingsPageState,
  pollViraStatus,
  startViraConnect,
  startViraKeyRotate,
  triggerViraCheck,
  updateViraSettings,
  type ViraAdminActor,
} from "./connect-service";

const ENC_KEY = "0123456789abcdef0123456789abcdef";
const ORIGIN = "https://elorae.cloud";
const ADMIN_PASSWORD = "CorrectAdminPassword!2026";
const ADMIN_HASH = bcrypt.hashSync(ADMIN_PASSWORD, 4);

let userSeq = 0;
function newAdmin(): ViraAdminActor {
  userSeq += 1;
  return { id: `admin-${userSeq}`, name: "Admin Utama", permissions: ["*"] };
}

function jsonResp(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeStored(overrides: Partial<ViraConnectionRecord> = {}): ViraConnectionRecord {
  return {
    current: {
      appId: "app_1",
      appName: "Elorae Prod",
      domain: ORIGIN,
      serviceKey: "sk_current_secret_0123456789abcdef",
    },
    pending: null,
    tokenSecret: "tok_secret_value_0123456789abcdef01234567",
    settings: { chatLanguage: "id", approvalMinutes: 5 },
    connectedById: "admin-0",
    connectedByName: "Admin Lama",
    connectedAt: "2026-12-20T00:00:00.000Z",
    lastCheck: {
      status: "connected",
      state: "active",
      lines: [{ name: "mcp", status: "ok" }],
      checkedAt: "2026-12-20T00:00:05.000Z",
    },
    ...overrides,
  };
}

/** In-memory SystemSetting store backed by the mocked Prisma delegate. */
function installMemoryStore(initialValue: string | null = null) {
  let value: string | null = initialValue;
  mocks.settingFindUnique.mockImplementation(async () => (value ? { value } : null));
  mocks.settingCreate.mockImplementation(async ({ data }: { data: { value: string } }) => {
    if (value !== null) throw Object.assign(new Error("duplicate"), { code: "P2002" });
    value = data.value;
    return { value };
  });
  mocks.settingUpdateMany.mockImplementation(
    async ({ where, data }: { where: { value: string }; data: { value: string } }) => {
      if (value !== where.value) return { count: 0 };
      value = data.value;
      return { count: 1 };
    },
  );
  mocks.settingDeleteMany.mockImplementation(async () => {
    value = null;
    return { count: 1 };
  });
  return {
    get: () => value,
    set: (v: string | null) => {
      value = v;
    },
  };
}

describe("VIRA connect service", () => {
  beforeEach(() => {
    vi.stubEnv("ENCRYPTION_KEY", ENC_KEY);
    mocks.userFindUnique.mockReset();
    mocks.userFindUnique.mockResolvedValue({ passwordHash: ADMIN_HASH, name: "Admin Utama" });
    mocks.settingFindUnique.mockReset();
    mocks.settingCreate.mockReset();
    mocks.settingUpdateMany.mockReset();
    mocks.settingDeleteMany.mockReset();
    mocks.logAudit.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("refuses non-wildcard users on every operation", async () => {
    const staff: ViraAdminActor = { id: "staff-1", name: "Staff", permissions: ["settings_security:manage", "vira:use"] };
    expect(await loadViraSettingsPageState(staff, ORIGIN)).toEqual({ ok: false, error: "forbidden" });
    expect(await startViraConnect({ actor: staff, ownOrigin: ORIGIN, code: "vc1_x", password: ADMIN_PASSWORD })).toEqual({ ok: false, error: "forbidden" });
    expect(await pollViraStatus(staff, ORIGIN)).toEqual({ ok: false, error: "forbidden" });
    expect(await triggerViraCheck(staff, ORIGIN)).toEqual({ ok: false, error: "forbidden" });
    expect(await startViraKeyRotate({ actor: staff, ownOrigin: ORIGIN, password: ADMIN_PASSWORD })).toEqual({ ok: false, error: "forbidden" });
    expect(await disconnectVira({ actor: staff, ownOrigin: ORIGIN, password: ADMIN_PASSWORD })).toEqual({ ok: false, error: "forbidden" });
    expect(
      await updateViraSettings({
        actor: staff,
        ownOrigin: ORIGIN,
        chatLanguage: "en",
        approvalMinutes: 10,
        password: ADMIN_PASSWORD,
      }),
    ).toEqual({ ok: false, error: "forbidden" });
  });

  it("refuses connect when ENCRYPTION_KEY is missing", async () => {
    vi.stubEnv("ENCRYPTION_KEY", "");
    const admin = newAdmin();
    const res = await startViraConnect({
      actor: admin,
      ownOrigin: ORIGIN,
      code: "vc1_abc",
      password: ADMIN_PASSWORD,
    });
    expect(res).toEqual({ ok: false, error: "encryption_key_missing" });
  });

  it("enforces 5 wrong password tries per minute (including concurrent race)", async () => {
    const admin = newAdmin();
    installMemoryStore(null);
    const compareSpy = vi.spyOn(bcrypt, "compare");

    // 7 simultaneous wrong guesses — at most 5 reach bcrypt, the rest get password_rate_limited.
    const results = await Promise.all(
      Array.from({ length: 7 }, () =>
        startViraConnect({
          actor: admin,
          ownOrigin: ORIGIN,
          code: "vc1_abc",
          password: "wrong-password",
        }),
      ),
    );

    const invalidCount = results.filter((r) => !r.ok && r.error === "invalid_password").length;
    const limitedCount = results.filter((r) => !r.ok && r.error === "password_rate_limited").length;
    expect(invalidCount).toBe(5);
    expect(limitedCount).toBe(2);
    expect(compareSpy).toHaveBeenCalledTimes(5);

    // Even the right password is blocked while locked.
    const blocked = await startViraConnect({
      actor: admin,
      ownOrigin: ORIGIN,
      code: "vc1_abc",
      password: ADMIN_PASSWORD,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.error).toBe("password_rate_limited");
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    }

    __resetViraPasswordThrottleForTests(admin.id);
  });

  it("connect flow: exchange → save pending → audit → complete → poll promotes pending to current; no secrets leaked", async () => {
    const admin = newAdmin();
    const store = installMemoryStore(null);
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const CODE = "vc1_one_time_secret_code_123456";
    const NEW_KEY = "sk_new_pending_secret_key_9876543210";
    const calls: string[] = [];

    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      if (path === "/connect/v1/exchange") {
        // Must happen BEFORE save
        expect(store.get()).toBeNull();
        return jsonResp(200, {
          appId: "app_elorae",
          appName: "Elorae Cloud",
          domain: ORIGIN,
          serviceKey: NEW_KEY,
          contractVersion: 1,
        });
      }
      if (path === "/connect/v1/complete") {
        // Pending row MUST already be saved before calling complete!
        expect(store.get()).toMatch(/^v1:/);
        const body = JSON.parse(String(init?.body)) as { userToken?: string };
        expect(body.userToken).toBeTruthy();
        return jsonResp(202, { status: "checking" });
      }
      if (path === "/connect/v1/status") {
        return jsonResp(200, {
          status: "connected",
          state: "active",
          keyIsCurrent: true,
          lines: [{ name: "mcp", status: "ok" }],
          checkedAt: "2026-12-23T02:00:00.000Z",
        });
      }
      throw new Error(`unexpected ${path}`);
    });

    const started = await startViraConnect(
      { actor: admin, ownOrigin: ORIGIN, code: CODE, password: ADMIN_PASSWORD },
      { fetchFn: fetchFn as unknown as typeof fetch },
    );
    expect(started.ok).toBe(true);
    if (started.ok) {
      expect(started.completeAccepted).toBe(true);
      expect(started.state.connected).toBe(false);
      expect(started.state.hasPending).toBe(true);
      expect(started.state.pendingAppName).toBe("Elorae Cloud");
    }
    expect(calls).toEqual(["/connect/v1/exchange", "/connect/v1/complete"]);

    const polled = await pollViraStatus(admin, ORIGIN, {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(polled.ok).toBe(true);
    if (polled.ok) {
      expect(polled.promoted).toBe(true);
      expect(polled.state.connected).toBe(true);
      expect(polled.state.hasPending).toBe(false);
      expect(polled.state.appId).toBe("app_elorae");
      expect(polled.state.appName).toBe("Elorae Cloud");
    }

    // Verify zero secret leakage across responses, audit calls, and console logs.
    const dump = JSON.stringify({
      started,
      polled,
      audit: mocks.logAudit.mock.calls,
      consoleErr: consoleSpy.mock.calls,
      consoleLog: logSpy.mock.calls,
    });
    expect(dump).not.toContain(CODE);
    expect(dump).not.toContain(NEW_KEY);
    expect(dump).not.toContain(ADMIN_PASSWORD);
  });

  it("reports save_failed_new_code_needed if DB upsert throws after exchange", async () => {
    const admin = newAdmin();
    installMemoryStore(null);
    mocks.settingCreate.mockRejectedValueOnce(new Error("db write failed"));

    const fetchFn = vi.fn(async () =>
      jsonResp(200, {
        appId: "app_1",
        appName: "Elorae",
        domain: ORIGIN,
        serviceKey: "sk_pending_x",
        contractVersion: 1,
      }),
    );

    const res = await startViraConnect(
      { actor: admin, ownOrigin: ORIGIN, code: "vc1_abc", password: ADMIN_PASSWORD },
      { fetchFn: fetchFn as unknown as typeof fetch },
    );
    expect(res).toEqual({ ok: false, error: "save_failed_new_code_needed" });
  });

  it("failed check keeps pending for retry and leaves existing current connection intact", async () => {
    const admin = newAdmin();
    const rec = makeStored({
      pending: {
        appId: "app_1",
        appName: "Elorae Prod",
        domain: ORIGIN,
        serviceKey: "sk_pending_retry",
      },
    });
    installMemoryStore(encryptViraConnection(rec));

    const fetchFn = vi.fn(async () =>
      jsonResp(200, {
        status: "failed",
        state: "active",
        keyIsCurrent: false,
        lines: [{ name: "mcp", status: "failed", detail: "timeout" }],
        checkedAt: "2026-12-23T02:05:00.000Z",
      }),
    );

    const polled = await pollViraStatus(admin, ORIGIN, {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(polled.ok).toBe(true);
    if (polled.ok) {
      expect(polled.promoted).toBe(false);
      expect(polled.status).toBe("failed");
      expect(polled.state.connected).toBe(true);
      expect(polled.state.hasPending).toBe(true);
      expect(polled.state.lastCheck?.lines[0]?.status).toBe("failed");
    }
  });

  it("opening the page with a pending row polls status once to self-heal", async () => {
    const admin = newAdmin();
    const rec = makeStored({
      current: null,
      pending: {
        appId: "app_1",
        appName: "Elorae Prod",
        domain: ORIGIN,
        serviceKey: "sk_pending_heal",
      },
    });
    installMemoryStore(encryptViraConnection(rec));

    const fetchFn = vi.fn(async () =>
      jsonResp(200, {
        status: "connected",
        state: "active",
        keyIsCurrent: true,
        lines: [{ name: "mcp", status: "ok" }],
        checkedAt: "2026-12-23T02:10:00.000Z",
      }),
    );

    const loaded = await loadViraSettingsPageState(admin, ORIGIN, {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      expect(loaded.state.connected).toBe(true);
      expect(loaded.state.hasPending).toBe(false);
    }
  });

  it("domain mismatch (e.g. prod DB copied to staging): treated as not connected and NEVER contacts VIRA", async () => {
    const admin = newAdmin();
    const rec = makeStored();
    installMemoryStore(encryptViraConnection(rec));
    const fetchFn = vi.fn();

    const STAGING = "https://staging.elorae.cloud";
    const loaded = await loadViraSettingsPageState(admin, STAGING, {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.state.connected).toBe(false);

    expect(
      await pollViraStatus(admin, STAGING, { fetchFn: fetchFn as unknown as typeof fetch }),
    ).toEqual({ ok: false, error: "not_connected" });
    expect(
      await triggerViraCheck(admin, STAGING, { fetchFn: fetchFn as unknown as typeof fetch }),
    ).toEqual({ ok: false, error: "not_connected" });
    expect(
      await startViraKeyRotate(
        { actor: admin, ownOrigin: STAGING, password: ADMIN_PASSWORD },
        { fetchFn: fetchFn as unknown as typeof fetch },
      ),
    ).toEqual({ ok: false, error: "not_connected" });

    // Even disconnect must NOT contact VIRA with production's key, only delete locally.
    const disc = await disconnectVira(
      { actor: admin, ownOrigin: STAGING, password: ADMIN_PASSWORD },
      { fetchFn: fetchFn as unknown as typeof fetch },
    );
    expect(disc.ok).toBe(true);
    if (disc.ok) expect(disc.viraNotified).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("concurrent disconnect during status poll does not resurrect the deleted connection", async () => {
    const admin = newAdmin();
    const rec = makeStored({
      current: null,
      pending: { appId: "app_1", appName: "Elorae", domain: ORIGIN, serviceKey: "sk_pend" },
    });
    const store = installMemoryStore(encryptViraConnection(rec));

    const fetchFn = vi.fn(async () => {
      // Simulate disconnect deleting the row while status HTTP call is in flight.
      store.set(null);
      return jsonResp(200, {
        status: "connected",
        state: "active",
        keyIsCurrent: true,
        lines: [],
        checkedAt: "2026-12-23T02:20:00.000Z",
      });
    });

    const res = await pollViraStatus(admin, ORIGIN, {
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.promoted).toBe(false);
      expect(res.state.connected).toBe(false);
    }
    expect(store.get()).toBeNull();
  });

  it("rotate keeps current + tokenSecret, saves pending, audits, calls complete", async () => {
    const admin = newAdmin();
    const rec = makeStored();
    installMemoryStore(encryptViraConnection(rec));

    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      const path = new URL(String(url)).pathname;
      if (path === "/connect/v1/rotate") return jsonResp(200, { serviceKey: "sk_rotated_pending" });
      if (path === "/connect/v1/complete") return jsonResp(202, { status: "checking" });
      throw new Error(`unexpected ${path}`);
    });

    const res = await startViraKeyRotate(
      { actor: admin, ownOrigin: ORIGIN, password: ADMIN_PASSWORD },
      { fetchFn: fetchFn as unknown as typeof fetch },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.state.connected).toBe(true);
      expect(res.state.hasPending).toBe(true);
    }
    expect(JSON.stringify(mocks.logAudit.mock.calls)).not.toContain("sk_rotated_pending");
    expect(JSON.stringify(mocks.logAudit.mock.calls)).not.toContain(rec.tokenSecret);
  });

  it("disconnect deletes locally even when VIRA is unreachable and reports viraNotified: false", async () => {
    const admin = newAdmin();
    const store = installMemoryStore(encryptViraConnection(makeStored()));
    const fetchFn = vi.fn(async () => {
      throw new Error("network down");
    });

    const res = await disconnectVira(
      { actor: admin, ownOrigin: ORIGIN, password: ADMIN_PASSWORD },
      { fetchFn: fetchFn as unknown as typeof fetch },
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.viraNotified).toBe(false);
      expect(res.state.connected).toBe(false);
    }
    expect(store.get()).toBeNull();
  });

  it("updateViraSettings validates approvalMinutes (5-30) and chatLanguage, saves and audits", async () => {
    const admin = newAdmin();
    installMemoryStore(encryptViraConnection(makeStored()));

    expect(
      await updateViraSettings({
        actor: admin,
        ownOrigin: ORIGIN,
        chatLanguage: "id",
        approvalMinutes: 4,
        password: ADMIN_PASSWORD,
      }),
    ).toEqual({ ok: false, error: "invalid_settings" });

    expect(
      await updateViraSettings({
        actor: admin,
        ownOrigin: ORIGIN,
        chatLanguage: "id",
        approvalMinutes: 31,
        password: ADMIN_PASSWORD,
      }),
    ).toEqual({ ok: false, error: "invalid_settings" });

    const ok = await updateViraSettings({
      actor: admin,
      ownOrigin: ORIGIN,
      chatLanguage: "en",
      approvalMinutes: 20,
      password: ADMIN_PASSWORD,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.state.settings).toEqual({ chatLanguage: "en", approvalMinutes: 20 });
    }
    expect(mocks.logAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "VIRA_SETTINGS_UPDATED",
        changes: {
          before: { chatLanguage: "id", approvalMinutes: 5 },
          after: { chatLanguage: "en", approvalMinutes: 20 },
        },
      }),
    );
  });

  describe("changes made while VIRA is answering", () => {
    const pendingOf = (serviceKey: string) => ({
      appId: "app_1",
      appName: "Elorae Prod",
      domain: ORIGIN,
      serviceKey,
    });
    const answer = (keyIsCurrent: boolean) =>
      jsonResp(200, {
        status: keyIsCurrent ? "connected" : "checking",
        state: "active",
        keyIsCurrent,
        lines: [],
        checkedAt: null,
      });
    /** Runs `during` after the request left and before VIRA's answer arrives. */
    const slowStatus = (during: () => void, keyIsCurrent: boolean) =>
      vi.fn(async () => {
        during();
        return answer(keyIsCurrent);
      }) as unknown as typeof fetch;

    it("keeps a newer pending key when an older status check finishes", async () => {
      const store = installMemoryStore(encryptViraConnection(makeStored()));
      const newer = makeStored({ pending: pendingOf("sk_newer_pending_0123456789abcdef") });
      for (const keyIsCurrent of [false, true]) {
        store.set(encryptViraConnection(makeStored({ pending: pendingOf("sk_old_pending_0123456789abcdef") })));
        const res = await pollViraStatus(newAdmin(), ORIGIN, {
          fetchFn: slowStatus(() => store.set(encryptViraConnection(newer)), keyIsCurrent),
        });
        expect(res).toMatchObject({ ok: true, promoted: false });
        expect(decryptViraConnection(store.get()!)).toEqual(newer);
      }
    });

    it("does not bring back a connection that was disconnected meanwhile", async () => {
      const store = installMemoryStore(encryptViraConnection(makeStored()));
      const res = await pollViraStatus(newAdmin(), ORIGIN, {
        fetchFn: slowStatus(() => store.set(null), true),
      });
      expect(res).toMatchObject({ ok: true, state: { connected: false } });
      expect(store.get()).toBeNull();
    });

    it("applies on top of a settings change saved between its own read and write", async () => {
      const store = installMemoryStore(encryptViraConnection(makeStored()));
      const changed = makeStored({ settings: { chatLanguage: "en", approvalMinutes: 20 } });
      mocks.settingUpdateMany.mockImplementationOnce(async () => {
        store.set(encryptViraConnection(changed));
        return { count: 0 };
      });
      await pollViraStatus(newAdmin(), ORIGIN, { fetchFn: slowStatus(() => {}, true) });
      const saved = decryptViraConnection(store.get()!);
      expect(saved.settings).toEqual(changed.settings);
      expect(saved.lastCheck?.status).toBe("connected");
    });

    it("keeps the old key and says so when a new key cannot be saved", async () => {
      const before = makeStored();
      const store = installMemoryStore(encryptViraConnection(before));
      mocks.settingUpdateMany.mockRejectedValueOnce(new Error("db write failed"));
      const fetchFn = vi.fn(async () => jsonResp(200, { serviceKey: "sk_rotated_0123456789abcdef0123" }));
      const res = await startViraKeyRotate(
        { actor: newAdmin(), ownOrigin: ORIGIN, password: ADMIN_PASSWORD },
        { fetchFn: fetchFn as unknown as typeof fetch },
      );
      expect(res).toEqual({ ok: false, error: "key_change_not_saved" });
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(decryptViraConnection(store.get()!)).toEqual(before);
    });
  });
});
