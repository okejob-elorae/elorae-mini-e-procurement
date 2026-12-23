import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prismaMocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
}));

vi.mock("@elorae/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@elorae/db")>();
  return {
    ...actual,
    prisma: {
      systemSetting: {
        findUnique: prismaMocks.findUnique,
        upsert: prismaMocks.upsert,
        deleteMany: prismaMocks.deleteMany,
      },
    },
  };
});

import { VIRA_CONNECTION_SETTING_KEY } from "./config";
import {
  decryptViraConnection,
  defaultViraSettings,
  deleteViraConnection,
  encryptViraConnection,
  generateViraTokenSecret,
  isViraEncryptionKeyConfigured,
  matchesOwnOrigin,
  matchingSlotForOrigin,
  normalizeOrigin,
  readViraConnection,
  saveViraConnection,
  toPublicConnectionState,
  ViraConnectionCorruptError,
  ViraEncryptionKeyMissingError,
  type ViraConnectionRecord,
} from "./connection";
import { VIRA_ENTITIES } from "./entities";

const ENC_KEY = "0123456789abcdef0123456789abcdef";
const OTHER_KEY = "fedcba9876543210fedcba9876543210";

function sampleRecord(overrides: Partial<ViraConnectionRecord> = {}): ViraConnectionRecord {
  return {
    current: {
      appId: "app_elorae_1",
      appName: "Elorae Prod",
      domain: "https://elorae.cloud",
      serviceKey: "sk_live_super_secret_key_0123456789abcdef",
    },
    pending: null,
    tokenSecret: "tok_secret_super_secret_value_0123456789abcdef",
    settings: { chatLanguage: "id", approvalMinutes: 5 },
    connectedById: "u-admin",
    connectedByName: "Admin Utama",
    connectedAt: "2026-12-23T01:00:00.000Z",
    lastCheck: {
      status: "connected",
      state: "active",
      lines: [{ name: "mcp", status: "ok" }],
      checkedAt: "2026-12-23T01:00:05.000Z",
    },
    ...overrides,
  };
}

function envOf(key?: string): NodeJS.ProcessEnv {
  return (key !== undefined ? { ENCRYPTION_KEY: key } : {}) as NodeJS.ProcessEnv;
}

describe("VIRA connection encryption", () => {
  beforeEach(() => {
    prismaMocks.findUnique.mockReset();
    prismaMocks.upsert.mockReset();
    prismaMocks.deleteMany.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("encrypt → decrypt round-trips without exposing plaintext in ciphertext", () => {
    const rec = sampleRecord();
    const enc = encryptViraConnection(rec, envOf(ENC_KEY));
    expect(enc.startsWith("v1:")).toBe(true);
    expect(enc).not.toContain(rec.current!.serviceKey);
    expect(enc).not.toContain(rec.tokenSecret);
    expect(enc).not.toContain("elorae.cloud");
    expect(decryptViraConnection(enc, envOf(ENC_KEY))).toEqual(rec);
  });

  it("uses random IVs so encrypting the same record twice produces distinct ciphertexts", () => {
    const rec = sampleRecord();
    const a = encryptViraConnection(rec, envOf(ENC_KEY));
    const b = encryptViraConnection(rec, envOf(ENC_KEY));
    expect(a).not.toBe(b);
  });

  it("throws ViraEncryptionKeyMissingError when ENCRYPTION_KEY is missing or < 16 chars", () => {
    expect(isViraEncryptionKeyConfigured(envOf())).toBe(false);
    expect(isViraEncryptionKeyConfigured(envOf("short-key-15chr"))).toBe(false);
    expect(isViraEncryptionKeyConfigured(envOf(ENC_KEY))).toBe(true);

    expect(() => encryptViraConnection(sampleRecord(), envOf())).toThrow(
      ViraEncryptionKeyMissingError,
    );
    expect(() => decryptViraConnection("v1:abc", envOf("short"))).toThrow(
      ViraEncryptionKeyMissingError,
    );
  });

  it("throws ViraConnectionCorruptError on wrong key, tampered ciphertext, or bad format", () => {
    const enc = encryptViraConnection(sampleRecord(), envOf(ENC_KEY));
    expect(() => decryptViraConnection(enc, envOf(OTHER_KEY))).toThrow(ViraConnectionCorruptError);

    const lastChar = enc.at(-1) === "A" ? "B" : "A";
    expect(() => decryptViraConnection(`${enc.slice(0, -1)}${lastChar}`, envOf(ENC_KEY))).toThrow(
      ViraConnectionCorruptError,
    );
    expect(() => decryptViraConnection("not-versioned", envOf(ENC_KEY))).toThrow(
      ViraConnectionCorruptError,
    );
    expect(() => decryptViraConnection("v2:abc", envOf(ENC_KEY))).toThrow(
      ViraConnectionCorruptError,
    );
  });

  it("generates a 32-byte base64url tokenSecret (>= 32 chars, unique)", () => {
    const a = generateViraTokenSecret();
    const b = generateViraTokenSecret();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });
});

describe("readViraConnection / saveViraConnection / deleteViraConnection", () => {
  beforeEach(() => {
    prismaMocks.findUnique.mockReset();
    prismaMocks.upsert.mockReset();
    prismaMocks.deleteMany.mockReset();
  });

  it("returns unconfigured_key without touching DB when ENCRYPTION_KEY is missing", async () => {
    const res = await readViraConnection(envOf());
    expect(res).toEqual({ status: "unconfigured_key" });
    expect(prismaMocks.findUnique).not.toHaveBeenCalled();
  });

  it("returns missing when no SystemSetting row exists", async () => {
    prismaMocks.findUnique.mockResolvedValue(null);
    const res = await readViraConnection(envOf(ENC_KEY));
    expect(res).toEqual({ status: "missing" });
    expect(prismaMocks.findUnique).toHaveBeenCalledWith({
      where: { key: VIRA_CONNECTION_SETTING_KEY },
      select: { value: true },
    });
  });

  it("returns undecryptable without throwing when DB row was encrypted with another key", async () => {
    const enc = encryptViraConnection(sampleRecord(), envOf(OTHER_KEY));
    prismaMocks.findUnique.mockResolvedValue({ value: enc });
    const res = await readViraConnection(envOf(ENC_KEY));
    expect(res).toEqual({ status: "undecryptable" });
  });

  it("returns ok with decrypted record when valid", async () => {
    const rec = sampleRecord();
    prismaMocks.findUnique.mockResolvedValue({ value: encryptViraConnection(rec, envOf(ENC_KEY)) });
    const res = await readViraConnection(envOf(ENC_KEY));
    expect(res).toEqual({ status: "ok", connection: rec });
  });

  it("saveViraConnection upserts encrypted value and deleteViraConnection removes the key", async () => {
    const rec = sampleRecord();
    prismaMocks.upsert.mockResolvedValue({});
    await saveViraConnection(rec, envOf(ENC_KEY));
    expect(prismaMocks.upsert).toHaveBeenCalledOnce();
    const arg = prismaMocks.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ key: VIRA_CONNECTION_SETTING_KEY });
    expect(arg.create.value).toMatch(/^v1:/);
    expect(arg.create.value).not.toContain(rec.current!.serviceKey);
    expect(arg.create.value).not.toContain(rec.tokenSecret);

    prismaMocks.deleteMany.mockResolvedValue({ count: 1 });
    await deleteViraConnection();
    expect(prismaMocks.deleteMany).toHaveBeenCalledWith({
      where: { key: VIRA_CONNECTION_SETTING_KEY },
    });
  });
});

describe("origin matching & sanitized public state", () => {
  it("normalizes origins and enforces exact scheme+host+port match", () => {
    expect(normalizeOrigin("https://Elorae.Cloud/some/path")).toBe("https://elorae.cloud");
    expect(normalizeOrigin("https://elorae.cloud:443/")).toBe("https://elorae.cloud");
    expect(normalizeOrigin("http://localhost:3000/")).toBe("http://localhost:3000");
    expect(normalizeOrigin("not-a-url")).toBeNull();

    expect(matchesOwnOrigin("https://elorae.cloud", "https://elorae.cloud/")).toBe(true);
    expect(matchesOwnOrigin("https://elorae.cloud", "https://staging.elorae.cloud")).toBe(false);
    expect(matchesOwnOrigin("http://elorae.cloud", "https://elorae.cloud")).toBe(false);
    expect(matchingSlotForOrigin(sampleRecord().current, "https://staging.elorae.cloud")).toBeNull();
  });

  it("treats domain mismatch and undecryptable data as not connected", () => {
    const rec = sampleRecord();
    expect(
      toPublicConnectionState({ status: "ok", connection: rec }, "https://staging.elorae.cloud", envOf(ENC_KEY)),
    ).toMatchObject({
      encryptionKeyConfigured: true,
      connected: false,
      hasPending: false,
      appId: null,
      appName: null,
      settings: defaultViraSettings(),
    });

    expect(
      toPublicConnectionState({ status: "undecryptable" }, "https://elorae.cloud", envOf(ENC_KEY)),
    ).toMatchObject({
      encryptionKeyConfigured: true,
      connected: false,
      hasPending: false,
    });
  });

  it("never includes serviceKey or tokenSecret in sanitized public state", () => {
    const rec = sampleRecord({
      pending: {
        appId: "app_elorae_1",
        appName: "Elorae Pending",
        domain: "https://elorae.cloud",
        serviceKey: "sk_pending_secret_9876543210",
      },
    });
    const pub = toPublicConnectionState({ status: "ok", connection: rec }, "https://elorae.cloud", envOf(ENC_KEY));
    const serialized = JSON.stringify(pub);
    expect(serialized).not.toContain(rec.current!.serviceKey);
    expect(serialized).not.toContain(rec.pending!.serviceKey);
    expect(serialized).not.toContain(rec.tokenSecret);
    expect(pub.connected).toBe(true);
    expect(pub.hasPending).toBe(true);
    expect(pub.appId).toBe("app_elorae_1");
    expect(pub.appName).toBe("Elorae Prod");
  });

  it("keeps SystemSetting out of VIRA generic entity queries", () => {
    const models = VIRA_ENTITIES.map((e) => e.model.toLowerCase());
    const names = VIRA_ENTITIES.map((e) => e.name.toLowerCase());
    expect(models).not.toContain("systemsetting");
    expect(names).not.toContain("system_setting");
    expect(names).not.toContain("systemsetting");
  });
});
