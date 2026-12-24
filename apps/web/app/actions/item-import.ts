"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@elorae/db";
import { auth } from "@/lib/auth";
import { hasPermission, PERMISSIONS } from "@/lib/rbac";
import { loadItemImportLookups } from "@/lib/items/import/lookups";
import { parseItemImportPayload, validateItemImport } from "@/lib/items/import/validate";
import { createItemFromImport, ItemImportSkuTakenError } from "@/lib/items/import/writer";
import {
  ITEM_IMPORT_MAX_ROWS,
  importError,
  type ItemImportCommitOneResult,
  type ItemImportPreviewResult,
  type ItemImportValidatedResult,
} from "@/lib/items/import/types";
import { parseItemVariants } from "@/lib/items/variants";
import { bacaSaluranJual, dijualDiMarketplace } from "@/lib/items/saluran-jual";
import { getActorName } from "@/lib/notifications/actor-name";
import { getUsersWithPermission, sendNotificationToUsers } from "@/lib/notifications/recipients";

/** Longer than any 1000-row import runs. */
const NOTIFY_WINDOW_MS = 6 * 60 * 60 * 1000;

async function sessionUserWithCreate(): Promise<{ id: string } | null> {
  const session = await auth();
  if (!session?.user || !hasPermission(session.user.permissions, PERMISSIONS.ITEMS_CREATE)) return null;
  return { id: session.user.id };
}

const INVALID_PAYLOAD: ItemImportValidatedResult = {
  errors: [importError("INVALID_PAYLOAD")],
  preview: [],
  artikelCount: 0,
  variantCount: 0,
};

function validatedPart(v: ItemImportValidatedResult): ItemImportValidatedResult {
  return { errors: v.errors, preview: v.preview, artikelCount: v.artikelCount, variantCount: v.variantCount };
}

/** Checks the whole file. Writes nothing. Also run again right before creating. */
export async function previewItemImport(rawRows: unknown): Promise<ItemImportPreviewResult> {
  if (!(await sessionUserWithCreate())) return { status: "forbidden" };
  const rows = parseItemImportPayload(rawRows);
  if (rows === null) return { status: "validated", ...INVALID_PAYLOAD };
  const v = validateItemImport(rows, await loadItemImportLookups(rows));
  return { status: "validated", ...validatedPart(v) };
}

/**
 * Creates one item from the rows of a single Artikel. Takes the raw rows, not a prepared plan, and
 * validates them again: the caller is a browser, and master data may have changed since the preview.
 */
export async function commitOneItemImport(rawRows: unknown, options: unknown): Promise<ItemImportCommitOneResult> {
  const user = await sessionUserWithCreate();
  if (!user) return { status: "forbidden" };
  const rows = parseItemImportPayload(rawRows);
  if (rows === null) return { status: "failed", error: importError("INVALID_PAYLOAD") };

  const v = validateItemImport(rows, await loadItemImportLookups(rows));
  if (v.errors.length > 0) return { status: "failed", error: v.errors[0] };
  if (v.plan?.items.length !== 1) return { status: "failed", error: importError("INVALID_PAYLOAD") };
  const planned = v.plan.items[0];

  // The two ticks (owner answer P3, 2026-11-02): one channel for every finished good of the file.
  // Materials have no channel, like in the item form.
  const salesChannel =
    planned.type === "FINISHED_GOOD"
      ? bacaSaluranJual(
          typeof options === "object" && options !== null ? (options as { salesChannel?: unknown }).salesChannel : undefined,
        )
      : null;
  if (planned.type === "FINISHED_GOOD" && !salesChannel) {
    return { status: "failed", error: importError("SALES_CHANNEL_REQUIRED") };
  }
  const jubelioRequested = dijualDiMarketplace(salesChannel);

  try {
    // Marketplace / both REQUESTS the product in the creating transaction; it waits on
    // Jubelio → Konfirmasi harga and nothing is pushed from here (owner decisions 2026-11-02).
    const item = await createItemFromImport(planned, { salesChannel, olehUserId: user.id });
    revalidatePath("/backoffice/items");
    if (jubelioRequested) revalidatePath("/backoffice/jubelio/harga");
    return { status: "created", item: { ...item, variantCount: v.variantCount, jubelioRequested } };
  } catch (e) {
    if (e instanceof ItemImportSkuTakenError) {
      const again = validateItemImport(rows, await loadItemImportLookups(rows));
      return { status: "failed", error: again.errors[0] ?? importError("SKU_TAKEN") };
    }
    console.error("[item-import] commitOne failed", e);
    return { status: "failed", error: importError("COMMIT_FAILED") };
  }
}

/** One notification for the whole import, sent after the last item. */
export async function notifyItemImportFinished(rawIds: unknown): Promise<void> {
  const user = await sessionUserWithCreate();
  if (!user || !Array.isArray(rawIds) || rawIds.length > ITEM_IMPORT_MAX_ROWS) return;
  const ids = rawIds.filter((id): id is string => typeof id === "string" && id !== "");
  if (ids.length === 0) return;
  // Counted from the database, recent items only: the ids come from a browser.
  const items = await prisma.item.findMany({
    where: { id: { in: ids }, source: "ERP", createdAt: { gte: new Date(Date.now() - NOTIFY_WINDOW_MS) } },
    select: { variants: true },
  });
  const variantCount = items.reduce((sum, item) => sum + parseItemVariants(item.variants).length, 0);
  await notifyItemsImported(user.id, items.length, variantCount).catch((e) => console.error("[item-import] notify failed", e));
}

/**
 * `sendNotificationToUsers` carries its own `VITEST` guard; this one is defence in depth, and also
 * skips the recipient and actor reads a test run has no use for. `ITEM_CREATED` without an `itemId`
 * already routes to the items list in `getNotificationHref`.
 */
async function notifyItemsImported(userId: string, itemCount: number, variantCount: number): Promise<void> {
  if (process.env.VITEST || itemCount === 0) return;
  const users = await getUsersWithPermission(PERMISSIONS.ITEMS_VIEW);
  if (users.length === 0) return;
  const actor = await getActorName(userId);
  await sendNotificationToUsers(users, {
    type: "ITEM_CREATED",
    title: "Items imported",
    body: `${itemCount} items (${variantCount} variants) imported by ${actor}`,
    data: {},
  });
}
