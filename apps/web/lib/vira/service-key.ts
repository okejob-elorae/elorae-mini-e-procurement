import { createHash, timingSafeEqual } from "node:crypto";
import { readViraConnection } from "./connection";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

export type ServiceKeyMatchResult = {
  valid: boolean;
  matched: "current" | "pending" | null;
};

/**
 * Compares `headerValue` against BOTH `currentKey` and `pendingKey` in constant time.
 * Both comparisons are always evaluated without short-circuiting.
 * Fails closed: no stored key → `{ valid: false, matched: null }`.
 */
export function checkServiceKeyAgainst(
  headerValue: string | null | undefined,
  keys: { currentKey?: string | null; pendingKey?: string | null },
): ServiceKeyMatchResult {
  const hasHeader = typeof headerValue === "string" && headerValue.length > 0;
  const hasCurrent = typeof keys.currentKey === "string" && keys.currentKey.length > 0;
  const hasPending = typeof keys.pendingKey === "string" && keys.pendingKey.length > 0;

  const headerDigest = sha256(hasHeader ? headerValue : "");
  const currentDigest = sha256(hasCurrent ? keys.currentKey! : "");
  const pendingDigest = sha256(hasPending ? keys.pendingKey! : "");

  // Always evaluate both timingSafeEqual calls — never short-circuit.
  const eqCurrent = timingSafeEqual(headerDigest, currentDigest);
  const eqPending = timingSafeEqual(headerDigest, pendingDigest);

  const currentOk = hasHeader && hasCurrent && eqCurrent;
  const pendingOk = hasHeader && hasPending && eqPending;

  if (currentOk) return { valid: true, matched: "current" };
  if (pendingOk) return { valid: true, matched: "pending" };
  return { valid: false, matched: null };
}

/** Reads the stored connection once and checks `headerValue` against current OR pending. */
export async function checkServiceKey(headerValue: string | null | undefined): Promise<boolean> {
  const read = await readViraConnection();
  if (read.status !== "ok") return false;
  return checkServiceKeyAgainst(headerValue, {
    currentKey: read.connection.current?.serviceKey ?? null,
    pendingKey: read.connection.pending?.serviceKey ?? null,
  }).valid;
}
