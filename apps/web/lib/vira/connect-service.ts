import bcrypt from "bcryptjs";
import { prisma } from "@elorae/db";
import { logAudit } from "@/lib/audit";
import { createLoginThrottle } from "@/lib/auth/login-throttle";
import {
  VIRA_CONNECTION_SETTING_KEY,
  VIRA_MAX_APPROVAL_MINUTES,
  VIRA_MIN_APPROVAL_MINUTES,
  VIRA_PASSWORD_MAX_FAILURES,
  VIRA_PASSWORD_WINDOW_MS,
  type ViraChatLanguage,
} from "./config";
import {
  defaultViraSettings,
  deleteViraConnection,
  generateViraTokenSecret,
  isViraEncryptionKeyConfigured,
  matchingSlotForOrigin,
  normalizeOrigin,
  readViraConnection,
  toPublicConnectionState,
  updateViraConnection,
  type ViraConnectionRecord,
  type ViraPublicConnectionState,
} from "./connection";
import {
  completeConnect,
  disconnectFromVira,
  exchangeConnectCode,
  fetchConnectStatus,
  rotateConnectKey,
  type ViraConnectClientError,
  type ViraFetchOptions,
} from "./connect-client";
import { signViraToken } from "./token";

export type ViraAdminActor = {
  id: string;
  name?: string | null;
  permissions: string[];
};

export type ViraServiceError =
  | ViraConnectClientError
  | "forbidden"
  | "encryption_key_missing"
  | "invalid_password"
  | "password_rate_limited"
  | "invalid_code"
  | "save_failed_new_code_needed"
  | "key_change_not_saved"
  | "not_connected"
  | "invalid_settings";

export type ViraServiceResult<T = object> =
  | ({ ok: true; state: ViraPublicConnectionState } & T)
  | { ok: false; error: ViraServiceError; retryAfterSeconds?: number };

/** 5 wrong password attempts per minute per admin user (atomic check-then-record before bcrypt). */
const passwordThrottle = createLoginThrottle({
  maxFailures: VIRA_PASSWORD_MAX_FAILURES,
  windowMs: VIRA_PASSWORD_WINDOW_MS,
  lockMs: VIRA_PASSWORD_WINDOW_MS,
});

export function __resetViraPasswordThrottleForTests(userId: string): void {
  passwordThrottle.reset(userId);
}

export function isTopLevelAdmin(permissions: readonly string[] | undefined): boolean {
  return Array.isArray(permissions) && permissions.includes("*");
}

type PasswordCheckResult =
  | { ok: true; passwordHash: string; userName: string | null }
  | { ok: false; error: "invalid_password" | "password_rate_limited"; retryAfterSeconds?: number };

async function verifyAdminPassword(userId: string, password: string): Promise<PasswordCheckResult> {
  const lockedMs = passwordThrottle.retryAfterMs(userId);
  if (lockedMs > 0) {
    return {
      ok: false,
      error: "password_rate_limited",
      retryAfterSeconds: Math.max(1, Math.ceil(lockedMs / 1000)),
    };
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true, name: true },
  });

  // Check and record failure atomically before `await bcrypt.compare` so concurrent
  // guesses cannot bypass the 5-tries-per-minute limit (same pattern as lib/auth.ts).
  const lockedAfterRead = passwordThrottle.retryAfterMs(userId);
  if (lockedAfterRead > 0) {
    return {
      ok: false,
      error: "password_rate_limited",
      retryAfterSeconds: Math.max(1, Math.ceil(lockedAfterRead / 1000)),
    };
  }
  passwordThrottle.recordFailure(userId);

  if (!user || !user.passwordHash || typeof password !== "string" || password.length === 0) {
    return { ok: false, error: "invalid_password" };
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    return { ok: false, error: "invalid_password" };
  }

  passwordThrottle.reset(userId);
  return { ok: true, passwordHash: user.passwordHash, userName: user.name };
}

/** Marks a check as running while keeping the previous result on screen. */
function checkingAgain(latest: ViraConnectionRecord): ViraConnectionRecord["lastCheck"] {
  return {
    status: "checking",
    lines: latest.lastCheck?.lines ?? [],
    checkedAt: latest.lastCheck?.checkedAt ?? null,
  };
}

async function readUserPasswordHash(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true },
  });
  return user?.passwordHash ?? null;
}

/**
 * Loads the sanitized state for the VIRA settings page.
 * If a pending slot exists for this origin, polls VIRA `/connect/v1/status` once
 * so a closed tab heals itself.
 */
export async function loadViraSettingsPageState(
  actor: ViraAdminActor,
  ownOrigin: string,
  fetchOpts?: ViraFetchOptions,
): Promise<ViraServiceResult> {
  if (!isTopLevelAdmin(actor.permissions)) {
    return { ok: false, error: "forbidden" };
  }
  const read = await readViraConnection();
  if (read.status === "ok" && matchingSlotForOrigin(read.connection.pending, ownOrigin)) {
    const polled = await pollViraStatus(actor, ownOrigin, fetchOpts);
    if (polled.ok) return polled;
    // If VIRA is unreachable during initial self-heal, still render the stored state cleanly.
    const latest = await readViraConnection();
    return { ok: true, state: toPublicConnectionState(latest, ownOrigin) };
  }
  return { ok: true, state: toPublicConnectionState(read, ownOrigin) };
}

/**
 * Connect (or reconnect) Elorae to VIRA using a one-time connect code.
 * Order: verify admin + password → exchange → save pending → commit → audit → call complete.
 * Never waits on VIRA's background check.
 */
export async function startViraConnect(
  input: { actor: ViraAdminActor; ownOrigin: string; code: string; password: string },
  fetchOpts?: ViraFetchOptions,
): Promise<ViraServiceResult<{ completeAccepted: boolean }>> {
  if (!isTopLevelAdmin(input.actor.permissions)) {
    return { ok: false, error: "forbidden" };
  }
  if (!isViraEncryptionKeyConfigured()) {
    return { ok: false, error: "encryption_key_missing" };
  }

  const pw = await verifyAdminPassword(input.actor.id, input.password);
  if (!pw.ok) return pw;

  const trimmedCode = input.code.trim();
  if (!trimmedCode || trimmedCode.length > 256) {
    return { ok: false, error: "invalid_code" };
  }

  const normalizedOwn = normalizeOrigin(input.ownOrigin);
  if (!normalizedOwn) {
    return { ok: false, error: "invalid_request" };
  }

  const exchanged = await exchangeConnectCode(
    { code: trimmedCode, appUrl: normalizedOwn },
    fetchOpts,
  );
  if (!exchanged.ok) {
    return { ok: false, error: exchanged.error };
  }

  // Keep existing current + tokenSecret + settings on reconnect for the same origin;
  // otherwise start clean with a fresh 32-byte tokenSecret.
  const pendingSlot = {
    appId: exchanged.data.appId,
    appName: exchanged.data.appName,
    domain: exchanged.data.domain,
    serviceKey: exchanged.data.serviceKey,
  };
  const checking = { status: "checking" as const, lines: [], checkedAt: null };
  let nextRecord: ViraConnectionRecord | null = null;
  try {
    nextRecord = await updateViraConnection((latest) => {
      const current = matchingSlotForOrigin(latest?.current, normalizedOwn);
      return latest && current
        ? { ...latest, current, pending: pendingSlot, lastCheck: checking }
        : {
            current: null,
            pending: pendingSlot,
            tokenSecret: generateViraTokenSecret(),
            settings: defaultViraSettings(),
            connectedById: null,
            connectedByName: null,
            connectedAt: null,
            lastCheck: checking,
          };
    });
  } catch {
    nextRecord = null;
  }
  if (!nextRecord) return { ok: false, error: "save_failed_new_code_needed" };

  await logAudit({
    userId: input.actor.id,
    action: nextRecord.current ? "VIRA_RECONNECT_STARTED" : "VIRA_CONNECT_STARTED",
    entityType: "SystemSetting",
    entityId: VIRA_CONNECTION_SETTING_KEY,
    metadata: { appId: exchanged.data.appId, appName: exchanged.data.appName },
  });

  const { token: userToken } = await signViraToken({
    userId: input.actor.id,
    passwordHash: pw.passwordHash,
    tokenSecret: nextRecord.tokenSecret,
  });

  const completed = await completeConnect(
    {
      appId: exchanged.data.appId,
      serviceKey: exchanged.data.serviceKey,
      userToken,
    },
    fetchOpts,
  );

  return {
    ok: true,
    completeAccepted: completed.ok,
    state: toPublicConnectionState({ status: "ok", connection: nextRecord }, normalizedOwn),
  };
}

/**
 * Polls `GET /connect/v1/status` for the pending slot (if any) or current slot.
 * Promotes pending → current when `keyIsCurrent === true`.
 * Never contacts VIRA when the stored domain does not match `ownOrigin`.
 */
export async function pollViraStatus(
  actor: ViraAdminActor,
  ownOrigin: string,
  fetchOpts?: ViraFetchOptions,
): Promise<ViraServiceResult<{ status: "checking" | "connected" | "failed" | "pending"; promoted: boolean }>> {
  if (!isTopLevelAdmin(actor.permissions)) {
    return { ok: false, error: "forbidden" };
  }
  const read = await readViraConnection();
  if (read.status !== "ok") {
    return { ok: false, error: "not_connected" };
  }

  const conn = read.connection;
  const pending = matchingSlotForOrigin(conn.pending, ownOrigin);
  const current = matchingSlotForOrigin(conn.current, ownOrigin);
  const target = pending ?? current;
  if (!target) {
    // Stored domain does not match this app's origin — never contact VIRA with that key.
    return { ok: false, error: "not_connected" };
  }

  const res = await fetchConnectStatus(
    { appId: target.appId, serviceKey: target.serviceKey },
    fetchOpts,
  );
  if (!res.ok) {
    return { ok: false, error: res.error };
  }

  const nextLastCheck = {
    status: res.data.status,
    state: res.data.state,
    lines: res.data.lines,
    checkedAt: res.data.checkedAt,
  };

  // VIRA took a while to answer: apply the result only if this key is still the stored one.
  const promoted = pending !== null && res.data.keyIsCurrent;
  const updated = await updateViraConnection((latest) => {
    const slot = pending ? latest?.pending : latest?.current;
    if (!latest || !slot || slot.serviceKey !== target.serviceKey) return null;
    if (!promoted) return { ...latest, lastCheck: nextLastCheck };
    return {
      ...latest,
      current: slot,
      pending: null,
      connectedById: actor.id,
      connectedByName: actor.name ?? null,
      connectedAt: new Date().toISOString(),
      lastCheck: nextLastCheck,
    };
  });

  if (!updated) {
    return {
      ok: true,
      status: res.data.status,
      promoted: false,
      state: toPublicConnectionState(await readViraConnection(), ownOrigin),
    };
  }

  if (promoted) {
    await logAudit({
      userId: actor.id,
      action: "VIRA_CONNECTED",
      entityType: "SystemSetting",
      entityId: VIRA_CONNECTION_SETTING_KEY,
      metadata: { appId: target.appId, appName: target.appName },
    });
  }

  return {
    ok: true,
    status: res.data.status,
    promoted,
    state: toPublicConnectionState({ status: "ok", connection: updated }, ownOrigin),
  };
}

/** Triggers `POST /connect/v1/complete` for the pending slot (retry) or current slot (health check). */
export async function triggerViraCheck(
  actor: ViraAdminActor,
  ownOrigin: string,
  fetchOpts?: ViraFetchOptions,
): Promise<ViraServiceResult> {
  if (!isTopLevelAdmin(actor.permissions)) {
    return { ok: false, error: "forbidden" };
  }
  const read = await readViraConnection();
  if (read.status !== "ok") {
    return { ok: false, error: "not_connected" };
  }

  const pending = matchingSlotForOrigin(read.connection.pending, ownOrigin);
  const current = matchingSlotForOrigin(read.connection.current, ownOrigin);
  const target = pending ?? current;
  if (!target) {
    return { ok: false, error: "not_connected" };
  }

  const passwordHash = await readUserPasswordHash(actor.id);
  const { token: userToken } = await signViraToken({
    userId: actor.id,
    passwordHash,
    tokenSecret: read.connection.tokenSecret,
  });

  const completed = await completeConnect(
    { appId: target.appId, serviceKey: target.serviceKey, userToken },
    fetchOpts,
  );
  if (!completed.ok) {
    return { ok: false, error: completed.error };
  }

  const updated = await updateViraConnection((latest) => {
    const slot = pending ? latest?.pending : latest?.current;
    if (!latest || !slot || slot.serviceKey !== target.serviceKey) return null;
    return { ...latest, lastCheck: checkingAgain(latest) };
  });
  if (!updated) return { ok: false, error: "not_connected" };

  return {
    ok: true,
    state: toPublicConnectionState({ status: "ok", connection: updated }, ownOrigin),
  };
}

/** Rotates the service key: calls `/connect/v1/rotate`, saves pending, commits, audits, calls `complete`. */
export async function startViraKeyRotate(
  input: { actor: ViraAdminActor; ownOrigin: string; password: string },
  fetchOpts?: ViraFetchOptions,
): Promise<ViraServiceResult<{ completeAccepted: boolean }>> {
  if (!isTopLevelAdmin(input.actor.permissions)) {
    return { ok: false, error: "forbidden" };
  }
  if (!isViraEncryptionKeyConfigured()) {
    return { ok: false, error: "encryption_key_missing" };
  }

  const pw = await verifyAdminPassword(input.actor.id, input.password);
  if (!pw.ok) return pw;

  const read = await readViraConnection();
  if (read.status !== "ok") {
    return { ok: false, error: "not_connected" };
  }
  const current = matchingSlotForOrigin(read.connection.current, input.ownOrigin);
  if (!current) {
    return { ok: false, error: "not_connected" };
  }

  const rotated = await rotateConnectKey(
    { appId: current.appId, serviceKey: current.serviceKey },
    fetchOpts,
  );
  if (!rotated.ok) {
    return { ok: false, error: rotated.error };
  }

  const pendingSlot = {
    appId: current.appId,
    appName: current.appName,
    domain: current.domain,
    serviceKey: rotated.serviceKey,
  };
  let nextRecord: ViraConnectionRecord | null = null;
  try {
    nextRecord = await updateViraConnection((latest) =>
      latest?.current?.serviceKey === current.serviceKey
        ? { ...latest, pending: pendingSlot, lastCheck: checkingAgain(latest) }
        : null,
    );
  } catch {
    nextRecord = null;
  }
  if (!nextRecord) return { ok: false, error: "key_change_not_saved" };

  await logAudit({
    userId: input.actor.id,
    action: "VIRA_KEY_ROTATE_STARTED",
    entityType: "SystemSetting",
    entityId: VIRA_CONNECTION_SETTING_KEY,
    metadata: { appId: current.appId, appName: current.appName },
  });

  const { token: userToken } = await signViraToken({
    userId: input.actor.id,
    passwordHash: pw.passwordHash,
    tokenSecret: nextRecord.tokenSecret,
  });
  const completed = await completeConnect(
    { appId: pendingSlot.appId, serviceKey: pendingSlot.serviceKey, userToken },
    fetchOpts,
  );

  return {
    ok: true,
    completeAccepted: completed.ok,
    state: toPublicConnectionState({ status: "ok", connection: nextRecord }, input.ownOrigin),
  };
}

/**
 * Disconnects from VIRA: notifies VIRA (if the stored domain matches ownOrigin),
 * then ALWAYS deletes locally (including tokenSecret). Reports whether VIRA was reached.
 */
export async function disconnectVira(
  input: { actor: ViraAdminActor; ownOrigin: string; password: string },
  fetchOpts?: ViraFetchOptions,
): Promise<ViraServiceResult<{ viraNotified: boolean }>> {
  if (!isTopLevelAdmin(input.actor.permissions)) {
    return { ok: false, error: "forbidden" };
  }

  const pw = await verifyAdminPassword(input.actor.id, input.password);
  if (!pw.ok) return pw;

  const read = await readViraConnection();
  let viraNotified = false;
  let appId: string | null = null;

  if (read.status === "ok") {
    const current = matchingSlotForOrigin(read.connection.current, input.ownOrigin);
    const pending = matchingSlotForOrigin(read.connection.pending, input.ownOrigin);
    // Contract: current key, or the pending key when there is no current key.
    const slot = current ?? pending;
    if (slot) {
      appId = slot.appId;
      const res = await disconnectFromVira(
        { appId: slot.appId, serviceKey: slot.serviceKey },
        fetchOpts,
      );
      viraNotified = res.ok;
    }
  }

  await deleteViraConnection();

  await logAudit({
    userId: input.actor.id,
    action: "VIRA_DISCONNECTED",
    entityType: "SystemSetting",
    entityId: VIRA_CONNECTION_SETTING_KEY,
    metadata: { ...(appId ? { appId } : {}), viraNotified },
  });

  return {
    ok: true,
    viraNotified,
    state: toPublicConnectionState({ status: "missing" }, input.ownOrigin),
  };
}

/** Updates chat language ("id" | "en") and approval minutes (5–30). Requires admin + password. */
export async function updateViraSettings(input: {
  actor: ViraAdminActor;
  ownOrigin: string;
  chatLanguage: ViraChatLanguage;
  approvalMinutes: number;
  password: string;
}): Promise<ViraServiceResult> {
  if (!isTopLevelAdmin(input.actor.permissions)) {
    return { ok: false, error: "forbidden" };
  }
  if (!isViraEncryptionKeyConfigured()) {
    return { ok: false, error: "encryption_key_missing" };
  }

  if (
    (input.chatLanguage !== "id" && input.chatLanguage !== "en") ||
    !Number.isInteger(input.approvalMinutes) ||
    input.approvalMinutes < VIRA_MIN_APPROVAL_MINUTES ||
    input.approvalMinutes > VIRA_MAX_APPROVAL_MINUTES
  ) {
    return { ok: false, error: "invalid_settings" };
  }

  const pw = await verifyAdminPassword(input.actor.id, input.password);
  if (!pw.ok) return pw;

  const read = await readViraConnection();
  if (read.status !== "ok") {
    return { ok: false, error: "not_connected" };
  }
  const current = matchingSlotForOrigin(read.connection.current, input.ownOrigin);
  if (!current) {
    return { ok: false, error: "not_connected" };
  }

  const after = {
    chatLanguage: input.chatLanguage,
    approvalMinutes: input.approvalMinutes,
  };
  let before = read.connection.settings;
  const updated = await updateViraConnection((latest) => {
    if (!latest || !matchingSlotForOrigin(latest.current, input.ownOrigin)) return null;
    before = latest.settings;
    return { ...latest, settings: after };
  });
  if (!updated) return { ok: false, error: "not_connected" };

  await logAudit({
    userId: input.actor.id,
    action: "VIRA_SETTINGS_UPDATED",
    entityType: "SystemSetting",
    entityId: VIRA_CONNECTION_SETTING_KEY,
    changes: { before, after },
    metadata: { appId: current.appId },
  });

  return {
    ok: true,
    state: toPublicConnectionState({ status: "ok", connection: updated }, input.ownOrigin),
  };
}
