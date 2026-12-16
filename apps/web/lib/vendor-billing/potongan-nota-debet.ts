/**
 * How an applied accessory debit note (`CMT_MATERIAL_CLAIM` bill line, negative amount) reduces the
 * payables subledger: per live bill, the deduction is taken off that bill's WO step lines in line
 * order, each up to its own amount. `createVendorBill` refuses a deduction above the bill's step
 * lines, so nothing is left over. Pure — the reader is `daftarHutangJasa`.
 */
export type BarisTagihanPotongan = {
  billId: string;
  type: string;
  woStepId: string | null;
  /** Rupiah; the claim line is negative. */
  amount: number;
};

/** Cents of debit-note deduction per WO step. */
export function bagiPotonganKeLangkah(lines: readonly BarisTagihanPotongan[]): Map<string, number> {
  const perBill = new Map<string, BarisTagihanPotongan[]>();
  for (const l of lines) {
    const list = perBill.get(l.billId) ?? [];
    list.push(l);
    perBill.set(l.billId, list);
  }
  const out = new Map<string, number>();
  for (const list of perBill.values()) {
    let sisa = list.filter((l) => l.type === "CMT_MATERIAL_CLAIM").reduce((s, l) => s - Math.round(l.amount * 100), 0);
    for (const l of list) {
      if (sisa <= 0) break;
      if (l.type !== "WO_STEP" || !l.woStepId) continue;
      const ambil = Math.min(sisa, Math.max(0, Math.round(l.amount * 100)));
      if (ambil <= 0) continue;
      out.set(l.woStepId, (out.get(l.woStepId) ?? 0) + ambil);
      sisa -= ambil;
    }
  }
  return out;
}
