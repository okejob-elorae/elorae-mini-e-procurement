import { beforeEach, describe, expect, it, vi } from "vitest";

const mockReadViraConnection = vi.hoisted(() => vi.fn());

vi.mock("./connection", () => ({
  readViraConnection: mockReadViraConnection,
}));

import { checkServiceKey, checkServiceKeyAgainst } from "./service-key";

const CURRENT_KEY = "test-vira-current-key-0123456789abcdef";
const PENDING_KEY = "test-vira-pending-key-fedcba9876543210";

describe("checkServiceKeyAgainst", () => {
  it("accepts current key and identifies slot", () => {
    expect(
      checkServiceKeyAgainst(CURRENT_KEY, { currentKey: CURRENT_KEY, pendingKey: PENDING_KEY }),
    ).toEqual({ valid: true, matched: "current" });
  });

  it("accepts pending key and identifies slot", () => {
    expect(
      checkServiceKeyAgainst(PENDING_KEY, { currentKey: CURRENT_KEY, pendingKey: PENDING_KEY }),
    ).toEqual({ valid: true, matched: "pending" });
  });

  it("accepts pending key when current key is absent (first connect)", () => {
    expect(
      checkServiceKeyAgainst(PENDING_KEY, { currentKey: null, pendingKey: PENDING_KEY }),
    ).toEqual({ valid: true, matched: "pending" });
  });

  it("rejects wrong key, empty string, null, undefined, and extra whitespace", () => {
    const keys = { currentKey: CURRENT_KEY, pendingKey: PENDING_KEY };
    expect(checkServiceKeyAgainst(`${CURRENT_KEY}x`, keys)).toEqual({ valid: false, matched: null });
    expect(checkServiceKeyAgainst("wrong-key-wrong-key-wrong-key-wrong", keys)).toEqual({
      valid: false,
      matched: null,
    });
    expect(checkServiceKeyAgainst(` ${CURRENT_KEY}`, keys)).toEqual({ valid: false, matched: null });
    expect(checkServiceKeyAgainst(`${PENDING_KEY}\n`, keys)).toEqual({ valid: false, matched: null });
    expect(checkServiceKeyAgainst("", keys)).toEqual({ valid: false, matched: null });
    expect(checkServiceKeyAgainst(null, keys)).toEqual({ valid: false, matched: null });
    expect(checkServiceKeyAgainst(undefined, keys)).toEqual({ valid: false, matched: null });
  });

  it("fails closed when neither key is stored", () => {
    expect(checkServiceKeyAgainst(CURRENT_KEY, { currentKey: null, pendingKey: null })).toEqual({
      valid: false,
      matched: null,
    });
    expect(checkServiceKeyAgainst("", { currentKey: null, pendingKey: null })).toEqual({
      valid: false,
      matched: null,
    });
  });
});

describe("checkServiceKey (DB-backed)", () => {
  beforeEach(() => {
    mockReadViraConnection.mockReset();
  });

  it("returns true for current or pending stored key", async () => {
    mockReadViraConnection.mockResolvedValue({
      status: "ok",
      connection: {
        current: { appId: "a", appName: "A", domain: "https://a.test", serviceKey: CURRENT_KEY },
        pending: { appId: "a", appName: "A", domain: "https://a.test", serviceKey: PENDING_KEY },
      },
    });
    await expect(checkServiceKey(CURRENT_KEY)).resolves.toBe(true);
    await expect(checkServiceKey(PENDING_KEY)).resolves.toBe(true);
    await expect(checkServiceKey("wrong")).resolves.toBe(false);
  });

  it("returns false when missing, undecryptable, or ENCRYPTION_KEY unconfigured", async () => {
    mockReadViraConnection.mockResolvedValueOnce({ status: "missing" });
    await expect(checkServiceKey(CURRENT_KEY)).resolves.toBe(false);

    mockReadViraConnection.mockResolvedValueOnce({ status: "undecryptable" });
    await expect(checkServiceKey(CURRENT_KEY)).resolves.toBe(false);

    mockReadViraConnection.mockResolvedValueOnce({ status: "unconfigured_key" });
    await expect(checkServiceKey(CURRENT_KEY)).resolves.toBe(false);
  });
});
