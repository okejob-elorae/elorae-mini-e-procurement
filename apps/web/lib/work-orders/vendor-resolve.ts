/**
 * `WorkOrder.vendorId` stays non-null. It is the sewing supplier: the CMT who receives
 * fabric and starts the finished good. The form no longer has a separate summary vendor.
 * A saved header that differs from sewing is left as stored until the draft is saved again.
 *
 * Callers: createWorkOrder / updateWorkOrder in app/actions/production.ts;
 * list/detail serializers; vendor-resolve.test.ts.
 */

/** Service type that must be step 1. Seeded as Jahit/CMT. */
export const KODE_JASA_JAHIT = "JAHIT";

export type VendorRef = { id: string; name: string; code: string };

export class WoTanpaJahitError extends Error {
  constructor() {
    super("Perintah kerja harus dimulai dari jasa Jahit/CMT dan pemasoknya");
    this.name = "WoTanpaJahitError";
  }
}

/** Supplier of the first step when that step is sewing. Throws otherwise. */
export function pemasokJahit(
  steps: Array<{ sequence: number; supplierId?: string | null; serviceTypeId?: string | null }>,
  types: Array<{ id: string; code: string }>,
): string {
  const codeOf = new Map(types.map((t) => [t.id, t.code.trim().toUpperCase()]));
  const first = [...steps].sort((a, b) => a.sequence - b.sequence)[0];
  const supplier = first?.supplierId?.trim() ?? "";
  if (!first || codeOf.get(first.serviceTypeId ?? "") !== KODE_JASA_JAHIT || !supplier) {
    throw new WoTanpaJahitError();
  }
  return supplier;
}

/** Pick the header vendor id, or the first step supplier by sequence. */
export function resolveWoHeaderVendorId(
  headerVendorId: string | null | undefined,
  steps: Array<{ sequence: number; supplierId?: string | null }>,
): string | null {
  const header = typeof headerVendorId === "string" ? headerVendorId.trim() : "";
  if (header) return header;
  const ordered = [...steps].sort((a, b) => a.sequence - b.sequence);
  for (const s of ordered) {
    const id = typeof s.supplierId === "string" ? s.supplierId.trim() : "";
    if (id) return id;
  }
  return null;
}

/** Distinct vendors for list/detail/print: header first as summary, then step vendors. */
export function distinctWoVendors(
  header: VendorRef | null | undefined,
  stepSuppliers: Array<VendorRef | null | undefined>,
): VendorRef[] {
  const out: VendorRef[] = [];
  const seen = new Set<string>();
  const add = (v: VendorRef | null | undefined) => {
    if (!v?.id || seen.has(v.id)) return;
    seen.add(v.id);
    out.push({ id: v.id, name: v.name, code: v.code });
  };
  add(header ?? null);
  for (const s of stepSuppliers) add(s ?? null);
  return out;
}

/**
 * True when the shown header equals what auto-fill would pick from steps and the
 * user did not type a different header (no extra column — compare to first step).
 */
export function headerLooksAutomatic(
  headerVendorId: string | null | undefined,
  steps: Array<{ sequence: number; supplierId?: string | null }>,
): boolean {
  const header = typeof headerVendorId === "string" ? headerVendorId.trim() : "";
  if (!header) return false;
  const ordered = [...steps].sort((a, b) => a.sequence - b.sequence);
  const first = ordered.find((s) => {
    const id = typeof s.supplierId === "string" ? s.supplierId.trim() : "";
    return !!id;
  });
  return !!first && (first.supplierId ?? "").trim() === header;
}
