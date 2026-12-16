import { Decimal } from "decimal.js";

/**
 * FIFO allocation of a received qty over matching PO lines (#593).
 * Order: lineNo, createdAt, id. Fill each line's remaining before the next;
 * any excess lands on the last matching line.
 */

export type PoLineAlokasi = {
  id: string;
  qty: number | string;
  /** Posted received qty only — waiting/held receipts do not shrink capacity (#597 fix). */
  receivedQty: number | string;
  price: number | string;
  lineNo?: number | null;
  createdAt: Date | string;
};

export type RollAlokasi = {
  rollRef?: string;
  length: number;
  notes?: string | null;
};

export type HasilAlokasiBaris = {
  poItemId: string;
  qty: Decimal;
  /** Unit price booked for this allocation (PO line price, or weighted when a roll straddles). */
  unitCost: Decimal;
  rolls: RollAlokasi[];
};

function sisaKapasitas(line: PoLineAlokasi): Decimal {
  const ordered = new Decimal(line.qty);
  const posted = new Decimal(line.receivedQty);
  return Decimal.max(0, ordered.minus(posted));
}

/** Stable FIFO order for matching PO lines. */
export function urutFifoPo(lines: readonly PoLineAlokasi[]): PoLineAlokasi[] {
  return [...lines].sort((a, b) => {
    const la = a.lineNo ?? Number.MAX_SAFE_INTEGER;
    const lb = b.lineNo ?? Number.MAX_SAFE_INTEGER;
    if (la !== lb) return la - lb;
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    if (ta !== tb) return ta - tb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Allocate `receiveQty` over `poLines` (same SKU). When `formUnitCost` is set and
 * only one PO line matches, that cost is used (operator override). With duplicates,
 * each part books at its own PO line price.
 *
 * Fabric rolls stay whole on one stored line. If a roll would straddle two PO lines
 * under FIFO, the whole roll stays on the first of those lines at the quantity-weighted
 * cost so the total value stays exact.
 */
export function alokasiFifoTerima(args: {
  poLines: readonly PoLineAlokasi[];
  receiveQty: number | string;
  rolls?: readonly RollAlokasi[];
  formUnitCost?: number | string | null;
}): HasilAlokasiBaris[] {
  const ordered = urutFifoPo(args.poLines);
  if (ordered.length === 0) return [];

  const receiveQty = new Decimal(args.receiveQty);
  if (!receiveQty.isFinite() || receiveQty.lte(0)) return [];

  const single = ordered.length === 1;
  const override =
    single && args.formUnitCost != null && args.formUnitCost !== ""
      ? new Decimal(args.formUnitCost)
      : null;

  const rolls = args.rolls ?? [];
  if (rolls.length > 0) {
    return alokasiDenganRoll(ordered, receiveQty, rolls, override);
  }
  return alokasiTanpaRoll(ordered, receiveQty, override);
}

function alokasiTanpaRoll(
  ordered: PoLineAlokasi[],
  receiveQty: Decimal,
  override: Decimal | null,
): HasilAlokasiBaris[] {
  const out: HasilAlokasiBaris[] = [];
  let sisa = receiveQty;
  for (let i = 0; i < ordered.length; i++) {
    const line = ordered[i]!;
    const last = i === ordered.length - 1;
    const kap = sisaKapasitas(line);
    const ambil = last ? sisa : Decimal.min(sisa, kap);
    if (ambil.lte(0)) continue;
    out.push({
      poItemId: line.id,
      qty: ambil,
      unitCost: override ?? new Decimal(line.price),
      rolls: [],
    });
    sisa = sisa.minus(ambil);
    if (sisa.lte(0)) break;
  }
  return gabungPerPoItem(out);
}

function alokasiDenganRoll(
  ordered: PoLineAlokasi[],
  receiveQty: Decimal,
  rolls: readonly RollAlokasi[],
  override: Decimal | null,
): HasilAlokasiBaris[] {
  const kap = ordered.map((l) => sisaKapasitas(l));
  const acc = new Map<
    string,
    { qty: Decimal; value: Decimal; rolls: RollAlokasi[]; priceFallback: Decimal }
  >();

  const pastikan = (line: PoLineAlokasi) => {
    let cur = acc.get(line.id);
    if (!cur) {
      cur = {
        qty: new Decimal(0),
        value: new Decimal(0),
        rolls: [],
        priceFallback: override ?? new Decimal(line.price),
      };
      acc.set(line.id, cur);
    }
    return cur;
  };

  let sisaTerima = receiveQty;
  for (const roll of rolls) {
    const len = new Decimal(roll.length);
    if (!len.isFinite() || len.lte(0) || sisaTerima.lte(0)) continue;
    const pakai = Decimal.min(len, sisaTerima);

    let sisaRoll = pakai;
    const potongan: Array<{ line: PoLineAlokasi; qty: Decimal; idx: number }> = [];
    for (let i = 0; i < ordered.length && sisaRoll.gt(0); i++) {
      const last = i === ordered.length - 1;
      const bisa = last ? sisaRoll : Decimal.min(sisaRoll, kap[i]!);
      if (bisa.lte(0)) continue;
      potongan.push({ line: ordered[i]!, qty: bisa, idx: i });
      sisaRoll = sisaRoll.minus(bisa);
    }
    if (potongan.length === 0) continue;

    const pertama = potongan[0]!;
    let nilai = new Decimal(0);
    for (const p of potongan) {
      const harga = override ?? new Decimal(p.line.price);
      nilai = nilai.plus(p.qty.mul(harga));
    }
    const cur = pastikan(pertama.line);
    cur.qty = cur.qty.plus(pakai);
    cur.value = cur.value.plus(nilai);
    cur.rolls.push({
      rollRef: roll.rollRef,
      length: pakai.toNumber(),
      notes: roll.notes ?? null,
    });

    for (const p of potongan) {
      kap[p.idx] = Decimal.max(0, kap[p.idx]!.minus(p.qty));
    }
    sisaTerima = sisaTerima.minus(pakai);
  }

  if (sisaTerima.gt(0)) {
    for (let i = 0; i < ordered.length && sisaTerima.gt(0); i++) {
      const last = i === ordered.length - 1;
      const bisa = last ? sisaTerima : Decimal.min(sisaTerima, kap[i]!);
      if (bisa.lte(0)) continue;
      const line = ordered[i]!;
      const harga = override ?? new Decimal(line.price);
      const cur = pastikan(line);
      cur.qty = cur.qty.plus(bisa);
      cur.value = cur.value.plus(bisa.mul(harga));
      kap[i] = Decimal.max(0, kap[i]!.minus(bisa));
      sisaTerima = sisaTerima.minus(bisa);
    }
  }

  const out: HasilAlokasiBaris[] = [];
  for (const line of ordered) {
    const cur = acc.get(line.id);
    if (!cur || cur.qty.lte(0)) continue;
    out.push({
      poItemId: line.id,
      qty: cur.qty,
      unitCost: cur.qty.gt(0) ? cur.value.div(cur.qty) : cur.priceFallback,
      rolls: cur.rolls,
    });
  }
  return out;
}

function gabungPerPoItem(rows: HasilAlokasiBaris[]): HasilAlokasiBaris[] {
  const map = new Map<string, HasilAlokasiBaris>();
  const order: string[] = [];
  for (const r of rows) {
    const cur = map.get(r.poItemId);
    if (!cur) {
      map.set(r.poItemId, { ...r, rolls: [...r.rolls] });
      order.push(r.poItemId);
      continue;
    }
    const nilai = cur.qty.mul(cur.unitCost).plus(r.qty.mul(r.unitCost));
    const qty = cur.qty.plus(r.qty);
    cur.qty = qty;
    cur.unitCost = qty.gt(0) ? nilai.div(qty) : cur.unitCost;
    cur.rolls = cur.rolls.concat(r.rolls);
  }
  return order.map((id) => map.get(id)!);
}

/**
 * Plain FIFO qty split over PO lines — no rolls (#597 fix item 4).
 * Used to increment `receivedQty` so a straddling roll still closes both lines.
 * Stored GRN lines keep whole rolls on one line at weighted cost via `alokasiFifoTerima`.
 */
export function alokasiQtyFifo(args: {
  poLines: readonly PoLineAlokasi[];
  receiveQty: number | string;
}): Array<{ poItemId: string; qty: Decimal }> {
  const ordered = urutFifoPo(args.poLines);
  if (ordered.length === 0) return [];
  const receiveQty = new Decimal(args.receiveQty);
  if (!receiveQty.isFinite() || receiveQty.lte(0)) return [];
  const out: Array<{ poItemId: string; qty: Decimal }> = [];
  let sisa = receiveQty;
  for (let i = 0; i < ordered.length; i++) {
    const line = ordered[i]!;
    const last = i === ordered.length - 1;
    const kap = sisaKapasitas(line);
    const ambil = last ? sisa : Decimal.min(sisa, kap);
    if (ambil.lte(0)) continue;
    out.push({ poItemId: line.id, qty: ambil });
    sisa = sisa.minus(ambil);
    if (sisa.lte(0)) break;
  }
  return out;
}

/**
 * Sum received form lines by SKU key before the over-receipt check (#593):
 * two form lines of 60 against an ordered 100 must be checked as 120.
 */
export function jumlahQtyPerKunci<T extends { itemId: string; variantSku?: string | null; qty: number }>(
  baris: readonly T[],
  kunci: (itemId: string, variantSku?: string | null) => string,
): Map<string, { qty: number; baris: T[] }> {
  const map = new Map<string, { qty: number; baris: T[] }>();
  for (const b of baris) {
    const k = kunci(b.itemId, b.variantSku);
    const cur = map.get(k) ?? { qty: 0, baris: [] };
    cur.qty = new Decimal(cur.qty).plus(b.qty).toNumber();
    cur.baris.push(b);
    map.set(k, cur);
  }
  return map;
}
