import { Decimal } from "decimal.js";
import type { Prisma } from "@elorae/db";
import { hitungPpnKapitalisasiGrn } from "@/lib/finance/operasional/grn-kapitalisasi-queries";
import { kunciSkuPo } from "@/lib/purchase-orders/baris-ganda";
import { overReceiveAllowance, overReceiveBy } from "@/lib/grn/over-receive";
import { alokasiFifoTerima, alokasiQtyFifo, jumlahQtyPerKunci } from "@/lib/grn/alokasi-fifo";
import { heldUntukKunci } from "@/lib/grn/held-qty";
import type { BarisDasarGrn } from "@/lib/grn/grn-proses";

/**
 * Shared FIFO allocation + capitalised PPN for createGRN and held approval (#593 / #597).
 * Allocation capacity = posted `receivedQty` only. Held qty is used only when
 * `cekTerimaLebih` is true (new-receipt over-receipt gate).
 */

export type FormBarisTerima = {
  itemId: string;
  variantKey: string | null;
  variantSku: string | null;
  qty: number;
  formUnitCost: number;
  itemType: string;
  uomId: string;
  overReceiveThreshold: number | null;
  overReceiveTolerancePercent: number | null;
  rolls: Array<{ rollRef?: string; length: number; notes?: string | null }>;
};

export type PoBarisTerima = {
  id: string;
  itemId: string;
  variantSku: string | null;
  qty: { toString(): string } | number | string;
  receivedQty: { toString(): string } | number | string;
  price: { toString(): string } | number | string;
  lineNo: number | null;
  createdAt: Date;
};

export type HasilBangunBarisTerima = {
  baseItems: BarisDasarGrn[];
  unitCostPerLine: Decimal[];
  totalAmount: Decimal;
  requiresOwnerApproval: boolean;
  /** Plain FIFO qty per PO line for `receivedQty` increments (independent of roll storage). */
  qtyNaikPerPoItem: Map<string, Decimal>;
};

export async function bangunBarisTerimaDariPo(
  tx: Prisma.TransactionClient,
  a: {
    poId: string;
    formLines: readonly FormBarisTerima[];
    poItems: readonly PoBarisTerima[];
    tanggal: Date;
    /** Held qty by SKU key — only for the new-receipt over-check. */
    heldByKey?: Map<string, Decimal>;
    /** When true, set requiresOwnerApproval from posted+held vs allowance. */
    cekTerimaLebih?: boolean;
  },
): Promise<HasilBangunBarisTerima> {
  const byKey = new Map<string, PoBarisTerima[]>();
  for (const p of a.poItems) {
    const k = kunciSkuPo(p.itemId, p.variantSku);
    const list = byKey.get(k) ?? [];
    list.push(p);
    byKey.set(k, list);
  }

  let requiresOwnerApproval = false;
  if (a.cekTerimaLebih) {
    const held = a.heldByKey ?? new Map<string, Decimal>();
    const qtyPerKunci = jumlahQtyPerKunci(a.formLines, kunciSkuPo);
    for (const [k, grup] of qtyPerKunci) {
      const matching = byKey.get(k);
      if (!matching?.length) continue;
      let ordered = new Decimal(0);
      let posted = new Decimal(0);
      for (const p of matching) {
        ordered = ordered.plus(String(p.qty));
        posted = posted.plus(String(p.receivedQty));
      }
      const heldSum = heldUntukKunci(held, matching[0]!.itemId, matching[0]!.variantSku);
      const sample = a.formLines.find((f) => kunciSkuPo(f.itemId, f.variantSku) === k)!;
      const overBy = overReceiveBy(posted.plus(heldSum).toString(), grup.qty, ordered.toString());
      const allowance = overReceiveAllowance(
        ordered.toString(),
        sample.overReceiveThreshold,
        sample.overReceiveTolerancePercent,
      );
      if (overBy.gt(allowance)) requiresOwnerApproval = true;
    }
  }

  // Allocation cursor: posted only (other waiting receipts do not shrink remainder).
  const cursorRecv = new Map<string, Decimal>();
  for (const p of a.poItems) {
    cursorRecv.set(p.id, new Decimal(String(p.receivedQty)));
  }

  const allocated: BarisDasarGrn[] = [];
  const qtyNaikPerPoItem = new Map<string, Decimal>();

  // Per-key form totals for plain FIFO receivedQty (rolls may land on one stored line).
  const qtyFormPerKunci = jumlahQtyPerKunci(a.formLines, kunciSkuPo);
  for (const [k, grup] of qtyFormPerKunci) {
    const matching = byKey.get(k);
    if (!matching?.length) continue;
    const poLines = matching.map((p) => ({
      id: p.id,
      qty: String(p.qty),
      receivedQty: String(p.receivedQty),
      price: String(p.price),
      lineNo: p.lineNo,
      createdAt: p.createdAt,
    }));
    for (const part of alokasiQtyFifo({ poLines, receiveQty: grup.qty })) {
      qtyNaikPerPoItem.set(
        part.poItemId,
        (qtyNaikPerPoItem.get(part.poItemId) ?? new Decimal(0)).plus(part.qty),
      );
    }
  }

  for (const form of a.formLines) {
    const matching = byKey.get(kunciSkuPo(form.itemId, form.variantSku)) ?? [];
    if (matching.length === 0) {
      allocated.push({
        itemId: form.itemId,
        variantKey: form.variantKey,
        variantSku: form.variantSku,
        qty: form.qty,
        unitCost: form.formUnitCost,
        itemType: form.itemType,
        uomId: form.uomId,
        overReceiveThreshold: form.overReceiveThreshold,
        overReceiveTolerancePercent: form.overReceiveTolerancePercent,
        poItemId: null,
        rolls: form.rolls,
        totalCost: new Decimal(form.qty).mul(form.formUnitCost).toNumber(),
      });
      continue;
    }
    const poLines = matching.map((p) => ({
      id: p.id,
      qty: String(p.qty),
      receivedQty: (cursorRecv.get(p.id) ?? new Decimal(0)).toString(),
      price: String(p.price),
      lineNo: p.lineNo,
      createdAt: p.createdAt,
    }));
    const parts = alokasiFifoTerima({
      poLines,
      receiveQty: form.qty,
      rolls: form.itemType === "FABRIC" ? form.rolls : [],
      formUnitCost: form.formUnitCost,
    });
    for (const part of parts) {
      cursorRecv.set(part.poItemId, (cursorRecv.get(part.poItemId) ?? new Decimal(0)).plus(part.qty));
      allocated.push({
        itemId: form.itemId,
        variantKey: form.variantKey,
        variantSku: form.variantSku,
        qty: part.qty.toNumber(),
        unitCost: part.unitCost.toNumber(),
        itemType: form.itemType,
        uomId: form.uomId,
        overReceiveThreshold: form.overReceiveThreshold,
        overReceiveTolerancePercent: form.overReceiveTolerancePercent,
        poItemId: part.poItemId,
        rolls: part.rolls,
        totalCost: part.qty.mul(part.unitCost).toNumber(),
      });
    }
  }

  const ppnModalFifo = await hitungPpnKapitalisasiGrn(tx, {
    poId: a.poId,
    baris: allocated.map((row) => ({
      itemId: row.itemId,
      variantSku: row.variantSku,
      nilai: row.totalCost,
    })),
    tanggal: a.tanggal,
  });

  let totalAmount = new Decimal(0);
  const unitCostPerLine: Decimal[] = [];
  const baseItems = allocated.map((row, idx) => {
    const qty = new Decimal(row.qty);
    const hargaDasar = new Decimal(row.unitCost);
    const ppnBaris = new Decimal(ppnModalFifo[idx] ?? 0);
    const lineTotal = qty.mul(hargaDasar).plus(ppnBaris);
    const unitCost = ppnBaris.gt(0) && qty.gt(0) ? lineTotal.div(qty) : hargaDasar;
    totalAmount = totalAmount.plus(lineTotal);
    unitCostPerLine[idx] = unitCost;
    return {
      ...row,
      unitCost: unitCost.toNumber(),
      hargaPo: ppnBaris.gt(0) ? hargaDasar.toNumber() : undefined,
      ppnDikapitalisasi: ppnBaris.gt(0) ? ppnBaris.toNumber() : undefined,
      totalCost: lineTotal.toNumber(),
    };
  });

  return { baseItems, unitCostPerLine, totalAmount, requiresOwnerApproval, qtyNaikPerPoItem };
}

/**
 * Rebuild form-level lines from stored held GRN lines for re-allocation on approve.
 * Sum per SKU key, rolls concatenated in order, base price = hargaPo ?? unitCost.
 */
export function bentukFormDariBarisTersimpan(
  baris: readonly BarisDasarGrn[],
): FormBarisTerima[] {
  const map = new Map<string, FormBarisTerima & { value: Decimal }>();
  const order: string[] = [];
  for (const b of baris) {
    const k = kunciSkuPo(b.itemId, b.variantSku);
    const hargaDasar = new Decimal(b.hargaPo ?? b.unitCost);
    const qty = new Decimal(b.qty);
    const cur = map.get(k);
    if (!cur) {
      map.set(k, {
        itemId: b.itemId,
        variantKey: b.variantKey,
        variantSku: b.variantSku,
        qty: qty.toNumber(),
        formUnitCost: hargaDasar.toNumber(),
        itemType: b.itemType,
        uomId: b.uomId,
        overReceiveThreshold: b.overReceiveThreshold,
        overReceiveTolerancePercent: b.overReceiveTolerancePercent ?? null,
        rolls: [...b.rolls],
        value: qty.mul(hargaDasar),
      });
      order.push(k);
      continue;
    }
    cur.qty = new Decimal(cur.qty).plus(qty).toNumber();
    cur.value = cur.value.plus(qty.mul(hargaDasar));
    cur.formUnitCost = cur.qty > 0 ? cur.value.div(cur.qty).toNumber() : cur.formUnitCost;
    cur.rolls = cur.rolls.concat(b.rolls);
  }
  return order.map((k) => {
    const cur = map.get(k)!;
    return {
      itemId: cur.itemId,
      variantKey: cur.variantKey,
      variantSku: cur.variantSku,
      qty: cur.qty,
      formUnitCost: cur.formUnitCost,
      itemType: cur.itemType,
      uomId: cur.uomId,
      overReceiveThreshold: cur.overReceiveThreshold,
      overReceiveTolerancePercent: cur.overReceiveTolerancePercent,
      rolls: cur.rolls,
    };
  });
}

/** Excess qty vs posted remaining capacity (no held) — for approve+return and UI. */
export function hitungKelebihanTerhadapPosted(
  formLines: readonly FormBarisTerima[],
  poItems: readonly PoBarisTerima[],
): Array<{ itemId: string; variantSku: string | null; itemType: string; qty: number; formUnitCost: number }> {
  const byKey = new Map<string, PoBarisTerima[]>();
  for (const p of poItems) {
    const k = kunciSkuPo(p.itemId, p.variantSku);
    const list = byKey.get(k) ?? [];
    list.push(p);
    byKey.set(k, list);
  }
  const qtyPerKunci = jumlahQtyPerKunci(formLines, kunciSkuPo);
  const out: Array<{
    itemId: string;
    variantSku: string | null;
    itemType: string;
    qty: number;
    formUnitCost: number;
  }> = [];
  for (const [k, grup] of qtyPerKunci) {
    const matching = byKey.get(k) ?? [];
    let sisa = new Decimal(0);
    for (const p of matching) {
      sisa = sisa.plus(Decimal.max(0, new Decimal(String(p.qty)).minus(String(p.receivedQty))));
    }
    const lebih = Decimal.max(0, new Decimal(grup.qty).minus(sisa));
    if (lebih.lte(0)) continue;
    const sample = grup.baris[0]!;
    out.push({
      itemId: sample.itemId,
      variantSku: sample.variantSku,
      itemType: sample.itemType,
      qty: lebih.toNumber(),
      formUnitCost: sample.formUnitCost,
    });
  }
  return out;
}
