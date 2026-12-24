import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@elorae/db", async (original) => ({
  ...(await original<typeof import("@elorae/db")>()),
  prisma: { item: { findMany: vi.fn().mockResolvedValue([]) } },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/items/import/lookups", () => ({ loadItemImportLookups: vi.fn() }));
vi.mock("@/lib/items/import/writer", async () => {
  class ItemImportSkuTakenError extends Error {}
  return { createItemFromImport: vi.fn(), ItemImportSkuTakenError };
});
vi.mock("@/lib/jubelio/product-push", () => ({ createProductPushRow: vi.fn(), fireProductPushNow: vi.fn() }));
vi.mock("@/lib/notifications/actor-name", () => ({ getActorName: vi.fn().mockResolvedValue("Admin") }));
vi.mock("@/lib/notifications/recipients", () => ({
  getUsersWithPermission: vi.fn().mockResolvedValue([]),
  sendNotificationToUsers: vi.fn(),
}));

import { prisma } from "@elorae/db";
import { auth } from "@/lib/auth";
import { loadItemImportLookups } from "@/lib/items/import/lookups";
import { createItemFromImport, ItemImportSkuTakenError } from "@/lib/items/import/writer";
import { createProductPushRow } from "@/lib/jubelio/product-push";
import { commitOneItemImport, notifyItemImportFinished, previewItemImport } from "./item-import";

const lookups = (existing: string[] = []) => ({
  uoms: [{ id: "uom-pcs", code: "PCS" }],
  categories: [],
  existingItemSkus: new Set(existing),
  existingVariantSkus: new Set<string>(),
  existingBarcodes: new Set<string>(),
  sizeCharts: [],
  colors: new Map([["merah", "c-1"]]),
  pantoneByKey: new Map<string, string>(),
  existingSkuByName: new Map<string, string>(),
});
const kemeja = { row: 2, artikel: "KMJ-01", nama: "Kemeja", jenis: "Barang Jadi", satuan: "PCS", hargaJual: 100, warna: "Merah", ukuran: "M" };
const kain = { row: 3, artikel: "KAIN-01", nama: "Kain", jenis: "Kain", satuan: "PCS" };
const rows = [kemeja, kain];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth).mockResolvedValue({ user: { id: "u1", permissions: ["items:create"] } } as never);
  vi.mocked(loadItemImportLookups).mockResolvedValue(lookups());
  vi.mocked(createItemFromImport).mockResolvedValue({ id: "i1", sku: "KMJ-01", nameId: "Kemeja" });
});

describe("previewItemImport", () => {
  it("refuses without items:create", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "u1", permissions: ["items:view"] } } as never);
    expect(await previewItemImport(rows)).toEqual({ status: "forbidden" });
  });

  it("returns the validation without writing", async () => {
    const r = await previewItemImport(rows);
    expect(r).toMatchObject({ status: "validated", errors: [], artikelCount: 2, variantCount: 1 });
    expect(createItemFromImport).not.toHaveBeenCalled();
  });

  it("reports a malformed payload as INVALID_PAYLOAD", async () => {
    const r = await previewItemImport("nope");
    expect(r.status === "validated" && r.errors.map((e) => e.code)).toEqual(["INVALID_PAYLOAD"]);
  });
});

describe("commitOneItemImport", () => {
  const code = (r: Awaited<ReturnType<typeof commitOneItemImport>>) => (r.status === "failed" ? r.error.code : r.status);

  it("refuses without a session or without items:create, reading and writing nothing", async () => {
    vi.mocked(auth).mockResolvedValueOnce(null as never);
    expect(await commitOneItemImport([kemeja], { salesChannel: "BOTH" })).toEqual({ status: "forbidden" });
    vi.mocked(auth).mockResolvedValueOnce({ user: { id: "u1", permissions: ["items:view", "items:edit"] } } as never);
    expect(await commitOneItemImport([kemeja], { salesChannel: "BOTH" })).toEqual({ status: "forbidden" });
    expect(loadItemImportLookups).not.toHaveBeenCalled();
    expect(createItemFromImport).not.toHaveBeenCalled();
  });

  /* Owner answer P3 (2026-11-02): the import's two ticks give every finished good its channel. */
  it.each([
    ["MARKETPLACE", true],
    ["BOTH", true],
    ["OFFLINE", false],
  ] as const)("sales channel %s → stored, requested for Jubelio = %s, nothing pushed", async (salesChannel, diajukan) => {
    const r = await commitOneItemImport([kemeja], { salesChannel });
    expect(r).toEqual({
      status: "created",
      item: { id: "i1", sku: "KMJ-01", nameId: "Kemeja", variantCount: 1, jubelioRequested: diajukan },
    });
    expect(vi.mocked(createItemFromImport).mock.calls[0][1]).toEqual({ salesChannel, olehUserId: "u1" });
    expect(createProductPushRow).not.toHaveBeenCalled();
  });

  it.each([[{}], [{ salesChannel: "TOKO" }], [null], [{ pushToJubelio: true }]])(
    "refuses a finished good without a valid sales channel (%j) and creates nothing",
    async (options) => {
      expect(code(await commitOneItemImport([kemeja], options))).toBe("SALES_CHANNEL_REQUIRED");
      expect(createItemFromImport).not.toHaveBeenCalled();
    },
  );

  it("creates a material without a channel, and ignores one a client sends", async () => {
    const r = await commitOneItemImport([kain], { salesChannel: "BOTH" });
    expect(r).toMatchObject({ status: "created", item: { jubelioRequested: false } });
    expect(vi.mocked(createItemFromImport).mock.calls[0][1]).toEqual({ salesChannel: null, olehUserId: "u1" });
  });

  it("refuses rows of more than one artikel", async () => {
    expect(code(await commitOneItemImport(rows, { salesChannel: "BOTH" }))).toBe("INVALID_PAYLOAD");
    expect(createItemFromImport).not.toHaveBeenCalled();
  });

  it("re-validates, so replaying a created item answers ARTIKEL_EXISTS", async () => {
    vi.mocked(loadItemImportLookups).mockResolvedValue(lookups(["kmj-01"]));
    expect(code(await commitOneItemImport([kemeja], { salesChannel: "BOTH" }))).toBe("ARTIKEL_EXISTS");
    expect(createItemFromImport).not.toHaveBeenCalled();
  });

  it("names the clash when a concurrent create took the SKU, or says SKU_TAKEN when it cannot", async () => {
    vi.mocked(createItemFromImport).mockRejectedValueOnce(new ItemImportSkuTakenError());
    vi.mocked(loadItemImportLookups)
      .mockResolvedValueOnce(lookups())
      .mockResolvedValueOnce(lookups(["kmj-01"]));
    expect(code(await commitOneItemImport([kemeja], { salesChannel: "BOTH" }))).toBe("ARTIKEL_EXISTS");
    vi.mocked(createItemFromImport).mockRejectedValueOnce(new ItemImportSkuTakenError());
    expect(code(await commitOneItemImport([kemeja], { salesChannel: "BOTH" }))).toBe("SKU_TAKEN");
  });

  it("returns COMMIT_FAILED on an unexpected writer error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(createItemFromImport).mockRejectedValueOnce(new Error("db down"));
    expect(code(await commitOneItemImport([kemeja], { salesChannel: "BOTH" }))).toBe("COMMIT_FAILED");
  });
});

describe("notifyItemImportFinished", () => {
  it("reads nothing without items:create or for a malformed list", async () => {
    vi.mocked(auth).mockResolvedValueOnce({ user: { id: "u1", permissions: ["items:view"] } } as never);
    await notifyItemImportFinished(["i1"]);
    await notifyItemImportFinished("i1");
    await notifyItemImportFinished([1, ""]);
    expect(prisma.item.findMany).not.toHaveBeenCalled();
    await notifyItemImportFinished(["i1"]);
    expect(prisma.item.findMany).toHaveBeenCalledTimes(1);
  });
});
