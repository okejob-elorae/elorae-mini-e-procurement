"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { getPpnRatePercent } from "@/app/actions/settings/ppn";
import { loadPoImportLookups } from "@/lib/purchase-orders/import/lookups";
import { parsePoImportPayload, validatePoImport } from "@/lib/purchase-orders/import/validate";
import { createPurchaseOrdersFromImport } from "@/lib/purchase-orders/import/writer";
import {
  poImportError,
  type PoImportCommitResult,
  type PoImportPreviewResult,
  type PoImportValidatedResult,
} from "@/lib/purchase-orders/import/types";
import { getActorName } from "@/lib/notifications/actor-name";
import { getUsersWithPermission, sendNotificationToUsers } from "@/lib/notifications/recipients";
import { notifyPOCreated } from "@/lib/notifications/events";

async function sessionUserWithCreate(): Promise<{ id: string } | null> {
  const session = await auth();
  if (!session?.user?.id || !hasPermission(session.user.permissions ?? [], PERMISSIONS.PURCHASE_ORDERS_CREATE)) {
    return null;
  }
  return { id: session.user.id };
}

function invalidPayload(ppnRatePercent: number): PoImportValidatedResult {
  return {
    errors: [poImportError("INVALID_PAYLOAD")],
    preview: [],
    poCount: 0,
    lineCount: 0,
    ppnRatePercent,
  };
}

function validatedPart(v: PoImportValidatedResult): PoImportValidatedResult {
  return {
    errors: v.errors,
    preview: v.preview,
    poCount: v.poCount,
    lineCount: v.lineCount,
    ppnRatePercent: v.ppnRatePercent,
  };
}

export async function previewPoImport(rawRows: unknown): Promise<PoImportPreviewResult> {
  if (!(await sessionUserWithCreate())) return { status: "forbidden" };
  const ppnRatePercent = await getPpnRatePercent();
  const rows = parsePoImportPayload(rawRows);
  if (rows === null) return { status: "validated", ...invalidPayload(ppnRatePercent) };

  const lookups = await loadPoImportLookups();
  const v = validatePoImport(rows, lookups, ppnRatePercent);
  return { status: "validated", ...validatedPart(v) };
}

export async function commitPoImport(rawRows: unknown): Promise<PoImportCommitResult> {
  const user = await sessionUserWithCreate();
  if (!user) return { status: "forbidden" };
  const ppnRatePercent = await getPpnRatePercent();
  const rows = parsePoImportPayload(rawRows);
  if (rows === null) return { status: "invalid", ...invalidPayload(ppnRatePercent) };

  const lookups = await loadPoImportLookups();
  const v = validatePoImport(rows, lookups, ppnRatePercent);
  if (!v.plan) return { status: "invalid", ...validatedPart(v) };

  let created;
  try {
    created = await createPurchaseOrdersFromImport(v.plan, user.id);
  } catch (e) {
    console.error("[po-import] commit failed", e);
    return { status: "failed" };
  }

  void notifyPoImported(user.id, created).catch(() => {});
  revalidatePath("/backoffice/purchase-orders");
  return { status: "created", orders: created, lineCount: v.lineCount };
}

async function notifyPoImported(
  userId: string,
  orders: Array<{ id: string; docNumber: string }>,
): Promise<void> {
  if (process.env.VITEST || orders.length === 0) return;
  const actor = await getActorName(userId);
  if (orders.length === 1) {
    await notifyPOCreated(orders[0].id, orders[0].docNumber, actor);
    return;
  }
  const users = await getUsersWithPermission(PERMISSIONS.PURCHASE_ORDERS_VIEW);
  if (users.length === 0) return;
  await sendNotificationToUsers(users, {
    type: "PO_CREATED",
    title: "Purchase orders imported",
    body: `${orders.length} purchase orders imported by ${actor}`,
    data: {},
  });
}
