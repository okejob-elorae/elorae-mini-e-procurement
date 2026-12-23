import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "@elorae/db";
import {
  VIRA_CONNECTION_SETTING_KEY,
  VIRA_DEFAULT_APPROVAL_MINUTES,
  VIRA_DEFAULT_CHAT_LANGUAGE,
  VIRA_MAX_APPROVAL_MINUTES,
  VIRA_MIN_APPROVAL_MINUTES,
  VIRA_MIN_SECRET_LENGTH,
  type ViraChatLanguage,
} from "./config";

/**
 * Encrypted VIRA connection storage in `SystemSetting` (`vira.connection`).
 *
 * Uses AES-256-GCM with an HKDF-SHA256 key derived from `process.env.ENCRYPTION_KEY`,
 * matching `lib/creative/data-sensitif.ts`, with its own HKDF salt/info and AAD context.
 * No caching across requests: callers read once per request.
 */

const ENCRYPTION_VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HKDF_SALT = "elorae-vira-connection";
const HKDF_INFO = "elorae/vira-connection/v1";
const AAD_CONTEXT = `system_setting:${VIRA_CONNECTION_SETTING_KEY}`;
export const VIRA_ENCRYPTION_KEY_MIN_LENGTH = 16;

export class ViraEncryptionKeyMissingError extends Error {
  constructor() {
    super("ENCRYPTION_KEY is not configured");
    this.name = "ViraEncryptionKeyMissingError";
  }
}

export class ViraConnectionCorruptError extends Error {
  constructor() {
    super("Stored VIRA connection cannot be decrypted or parsed");
    this.name = "ViraConnectionCorruptError";
  }
}

const slotSchema = z.object({
  appId: z.string().min(1).max(191),
  appName: z.string().min(1).max(191),
  domain: z.string().min(1).max(255),
  serviceKey: z.string().min(1).max(512),
});

const checkLineSchema = z.object({
  name: z.string().min(1).max(191),
  status: z.string().min(1).max(64),
  detail: z.string().max(512).optional(),
});

const lastCheckSchema = z.object({
  status: z.enum(["checking", "connected", "failed", "pending"]),
  state: z.string().max(64).optional(),
  lines: z.array(checkLineSchema).max(50),
  checkedAt: z.string().nullable(),
});

const settingsSchema = z.object({
  chatLanguage: z.enum(["id", "en"]).default(VIRA_DEFAULT_CHAT_LANGUAGE),
  approvalMinutes: z
    .number()
    .int()
    .min(VIRA_MIN_APPROVAL_MINUTES)
    .max(VIRA_MAX_APPROVAL_MINUTES)
    .default(VIRA_DEFAULT_APPROVAL_MINUTES),
});

const connectionRecordSchema = z.object({
  current: slotSchema.nullable().default(null),
  pending: slotSchema.nullable().default(null),
  tokenSecret: z.string().min(VIRA_MIN_SECRET_LENGTH).max(512),
  settings: settingsSchema.default({
    chatLanguage: VIRA_DEFAULT_CHAT_LANGUAGE,
    approvalMinutes: VIRA_DEFAULT_APPROVAL_MINUTES,
  }),
  connectedById: z.string().nullable().default(null),
  connectedByName: z.string().nullable().default(null),
  connectedAt: z.string().nullable().default(null),
  lastCheck: lastCheckSchema.nullable().default(null),
});

export type ViraConnectionSlot = z.infer<typeof slotSchema>;
export type ViraCheckLine = z.infer<typeof checkLineSchema>;
export type ViraLastCheck = z.infer<typeof lastCheckSchema>;
export type ViraConnectionSettings = {
  chatLanguage: ViraChatLanguage;
  approvalMinutes: number;
};
export type ViraConnectionRecord = z.infer<typeof connectionRecordSchema>;

export type ViraConnectionReadResult =
  | { status: "missing" }
  | { status: "unconfigured_key" }
  | { status: "undecryptable" }
  | { status: "ok"; connection: ViraConnectionRecord };

/** Sanitized state safe to pass to client components / page state. Never contains keys or secrets. */
export type ViraPublicConnectionState = {
  encryptionKeyConfigured: boolean;
  connected: boolean;
  hasPending: boolean;
  appId: string | null;
  appName: string | null;
  pendingAppName: string | null;
  connectedByName: string | null;
  connectedAt: string | null;
  lastCheck: ViraLastCheck | null;
  settings: ViraConnectionSettings;
};

function readEncryptionKeyMaterial(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.ENCRYPTION_KEY ?? "";
  return raw.length >= VIRA_ENCRYPTION_KEY_MIN_LENGTH ? raw : null;
}

export function isViraEncryptionKeyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return readEncryptionKeyMaterial(env) !== null;
}

function deriveKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const material = readEncryptionKeyMaterial(env);
  if (!material) throw new ViraEncryptionKeyMissingError();
  return Buffer.from(hkdfSync("sha256", material, HKDF_SALT, HKDF_INFO, 32));
}

export function generateViraTokenSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function defaultViraSettings(): ViraConnectionSettings {
  return {
    chatLanguage: VIRA_DEFAULT_CHAT_LANGUAGE,
    approvalMinutes: VIRA_DEFAULT_APPROVAL_MINUTES,
  };
}

export function encryptViraConnection(
  record: ViraConnectionRecord,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const validated = connectionRecordSchema.parse(record);
  const key = deriveKey(env);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(AAD_CONTEXT, "utf8"));
  const plaintext = JSON.stringify(validated);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const payload = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
  return `${ENCRYPTION_VERSION}:${payload}`;
}

export function decryptViraConnection(
  stored: string,
  env: NodeJS.ProcessEnv = process.env,
): ViraConnectionRecord {
  const key = deriveKey(env);
  const sep = stored.indexOf(":");
  if (sep <= 0) throw new ViraConnectionCorruptError();
  const version = stored.slice(0, sep);
  const body = stored.slice(sep + 1);
  if (version !== ENCRYPTION_VERSION || !body) throw new ViraConnectionCorruptError();
  const buf = Buffer.from(body, "base64url");
  if (buf.length < IV_BYTES + TAG_BYTES) throw new ViraConnectionCorruptError();
  let plaintext: string;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(AAD_CONTEXT, "utf8"));
    decipher.setAuthTag(buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    plaintext = Buffer.concat([
      decipher.update(buf.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new ViraConnectionCorruptError();
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(plaintext);
  } catch {
    throw new ViraConnectionCorruptError();
  }
  const parsed = connectionRecordSchema.safeParse(parsedJson);
  if (!parsed.success) throw new ViraConnectionCorruptError();
  return parsed.data;
}

/** Normalize an origin string (scheme + host + non-default port). Returns null for invalid URLs. */
export function normalizeOrigin(urlOrOrigin: string | null | undefined): string | null {
  if (!urlOrOrigin) return null;
  try {
    const parsed = new URL(urlOrOrigin.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/** True only when both are valid http/https origins and match exactly. */
export function matchesOwnOrigin(storedDomain: string | null | undefined, ownOrigin: string): boolean {
  const a = normalizeOrigin(storedDomain);
  const b = normalizeOrigin(ownOrigin);
  return a !== null && b !== null && a === b;
}

/** Returns the slot only if it exists AND its domain matches this app's own origin. */
export function matchingSlotForOrigin(
  slot: ViraConnectionSlot | null | undefined,
  ownOrigin: string,
): ViraConnectionSlot | null {
  if (!slot) return null;
  return matchesOwnOrigin(slot.domain, ownOrigin) ? slot : null;
}

/**
 * Reads the VIRA connection from `SystemSetting` once (no cross-request cache).
 * Never throws on missing `ENCRYPTION_KEY` or undecryptable data — callers treat
 * non-`"ok"` as not connected.
 */
export async function readViraConnection(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ViraConnectionReadResult> {
  if (!isViraEncryptionKeyConfigured(env)) {
    return { status: "unconfigured_key" };
  }
  const row = await prisma.systemSetting.findUnique({
    where: { key: VIRA_CONNECTION_SETTING_KEY },
    select: { value: true },
  });
  if (!row || !row.value) return { status: "missing" };
  try {
    const connection = decryptViraConnection(row.value, env);
    return { status: "ok", connection };
  } catch {
    return { status: "undecryptable" };
  }
}

export async function saveViraConnection(
  record: ViraConnectionRecord,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const encrypted = encryptViraConnection(record, env);
  await prisma.systemSetting.upsert({
    where: { key: VIRA_CONNECTION_SETTING_KEY },
    create: { key: VIRA_CONNECTION_SETTING_KEY, value: encrypted },
    update: { value: encrypted },
  });
}

const UPDATE_ATTEMPTS = 5;

/**
 * Changes the stored connection only if nobody else changed it since it was read,
 * and tries again on the newest version otherwise. A slow status check must never
 * overwrite a key saved, or a disconnect made, while it was waiting for VIRA.
 *
 * `change` gets null when nothing usable is stored, and returns null to leave the
 * row as it is. Returns what was saved, or null when nothing was.
 */
export async function updateViraConnection(
  change: (latest: ViraConnectionRecord | null) => ViraConnectionRecord | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ViraConnectionRecord | null> {
  for (let attempt = 0; attempt < UPDATE_ATTEMPTS; attempt += 1) {
    const row = await prisma.systemSetting.findUnique({
      where: { key: VIRA_CONNECTION_SETTING_KEY },
      select: { value: true },
    });
    let latest: ViraConnectionRecord | null = null;
    if (row?.value) {
      try {
        latest = decryptViraConnection(row.value, env);
      } catch (err) {
        if (!(err instanceof ViraConnectionCorruptError)) throw err;
      }
    }

    const next = change(latest);
    if (next === null) return null;
    const value = encryptViraConnection(next, env);

    if (row) {
      const saved = await prisma.systemSetting.updateMany({
        where: { key: VIRA_CONNECTION_SETTING_KEY, value: row.value },
        data: { value },
      });
      if (saved.count === 1) return next;
    } else {
      try {
        await prisma.systemSetting.create({ data: { key: VIRA_CONNECTION_SETTING_KEY, value } });
        return next;
      } catch (err) {
        if ((err as { code?: string } | null)?.code !== "P2002") throw err;
      }
    }
  }
  throw new Error("VIRA connection kept changing while it was being saved");
}

export async function deleteViraConnection(): Promise<void> {
  await prisma.systemSetting.deleteMany({
    where: { key: VIRA_CONNECTION_SETTING_KEY },
  });
}

/** Builds the sanitized public state for the settings page. Never exposes keys or secrets. */
export function toPublicConnectionState(
  read: ViraConnectionReadResult,
  ownOrigin: string,
  env: NodeJS.ProcessEnv = process.env,
): ViraPublicConnectionState {
  const encryptionKeyConfigured = isViraEncryptionKeyConfigured(env);
  if (read.status !== "ok") {
    return {
      encryptionKeyConfigured,
      connected: false,
      hasPending: false,
      appId: null,
      appName: null,
      pendingAppName: null,
      connectedByName: null,
      connectedAt: null,
      lastCheck: null,
      settings: defaultViraSettings(),
    };
  }

  const current = matchingSlotForOrigin(read.connection.current, ownOrigin);
  const pending = matchingSlotForOrigin(read.connection.pending, ownOrigin);
  const hasAnyMatching = current !== null || pending !== null;

  return {
    encryptionKeyConfigured,
    connected: current !== null,
    hasPending: pending !== null,
    appId: current?.appId ?? null,
    appName: current?.appName ?? null,
    pendingAppName: pending?.appName ?? null,
    connectedByName: current ? read.connection.connectedByName : null,
    connectedAt: current ? read.connection.connectedAt : null,
    lastCheck: hasAnyMatching ? read.connection.lastCheck : null,
    settings: current ? { ...read.connection.settings } : defaultViraSettings(),
  };
}
