/**
 * Header vendor is an optional summary (#604). The DB column stays non-null: when the
 * header is empty the server fills it from the first step (by sequence) that has a
 * supplier. Steps left without a vendor keep falling back to the header.
 *
 * Callers: createWorkOrder / updateWorkOrder in app/actions/production.ts;
 * new/edit WO forms; list/detail serializers; vendor-resolve.test.ts.
 */

export type VendorRef = { id: string; name: string; code: string };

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
