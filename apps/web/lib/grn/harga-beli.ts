import { hasPermission, PERMISSIONS } from "@/lib/rbac";

/**
 * Who may see purchase prices on a goods receipt (#596): whoever already opens a document that
 * carries them. A warehouse role holding only the inventory codes receives goods by item, variant,
 * quantity, roll and photo; no price may reach its browser. Client-safe: no server imports.
 */
const IZIN_HARGA_BELI = [
  PERMISSIONS.PURCHASE_ORDERS_VIEW,
  PERMISSIONS.SUPPLIER_PAYMENTS_VIEW,
  PERMISSIONS.VENDOR_BILLS_VIEW,
  PERMISSIONS.VENDOR_RETURNS_VIEW,
  PERMISSIONS.JOURNALS_VIEW,
  PERMISSIONS.GOODS_RECEIPTS_CONFIRM_NO_PO,
];

export function bolehLihatHargaBeli(izin: string[] | null | undefined): boolean {
  return IZIN_HARGA_BELI.some((kode) => hasPermission(izin ?? [], kode));
}

/** Every money field `GRN.items` can hold, now or in older rows. */
const KOLOM_HARGA_BARIS = ["unitCost", "totalCost", "hargaPo", "ppnDikapitalisasi", "prevAvgCost", "newAvgCost"];

/** `GRN.items` without its money fields, in the form it was stored (JSON text or array). */
export function barisGrnTanpaHarga(items: unknown): unknown {
  let baris: unknown = items;
  if (typeof items === "string") {
    try {
      baris = JSON.parse(items);
    } catch {
      return "[]";
    }
  }
  if (!Array.isArray(baris)) return typeof items === "string" ? "[]" : [];
  const bersih = baris.map((b) =>
    b && typeof b === "object" ? Object.fromEntries(Object.entries(b).filter(([k]) => !KOLOM_HARGA_BARIS.includes(k))) : b,
  );
  return typeof items === "string" ? JSON.stringify(bersih) : bersih;
}

/** The value fields of a GRN row as `boleh` allows them to be sent. */
export function nilaiGrnUntuk(
  boleh: boolean,
  grn: { totalAmount: unknown; ppnAmount?: unknown; items: unknown },
): { totalAmount: number | null; ppnAmount: number | null; items: unknown } {
  if (!boleh) return { totalAmount: null, ppnAmount: null, items: barisGrnTanpaHarga(grn.items) };
  return {
    totalAmount: Number(grn.totalAmount),
    ppnAmount: grn.ppnAmount == null ? null : Number(grn.ppnAmount),
    items: grn.items,
  };
}
