/*
 * "Hutang yang Belum Tertagih" (#600) — pure rules, no imports.
 *
 * A receipt (a GRN, or a WO step's service) keeps crediting Hutang Usaha (`AP`) in its own journal, as
 * do payments, returns and price corrections. Beside those, ACCRUAL journals move part of the payable
 * between `AP` and `AP_UNBILLED` so that at any time
 *
 *   unbilled balance of a receipt = min(recorded value of the pieces no invoice names, what is still owed)
 *
 * The first term falls when a bill, a return or "tidak perlu invoice" covers pieces and rises again when
 * a bill is voided. The second lets a receipt be paid before its invoice arrives: money settles the
 * billed part first, and only what exceeds it eats into the unbilled part, so `AP` never goes negative
 * for a receipt. The amount owed never changes, only the account it sits on.
 */

/** `Journal.sourceType`; `sourceId` = `<jenis>|<id>#<generation>`. */
export const SUMBER_AKRUAL_UTANG = "PAYABLE_ACCRUAL";
/** `JournalLine.memo` of the `AP_UNBILLED` line: the balance is read from it, whatever account the role had. */
export const MEMO_BELUM_TERTAGIH = "Hutang yang belum tertagih";

export type JenisUnitAkrual = "GRN" | "WO_STEP";
export type UnitAkrual = { jenis: JenisUnitAkrual; id: string };

export const kunciUnit = (u: UnitAkrual) => `${u.jenis}|${u.id}`;

export function unitDariSumber(sourceId: string | null): UnitAkrual | null {
  const m = /^(GRN|WO_STEP)\|([^#]+)#\d+$/.exec(sourceId ?? "");
  return m ? { jenis: m[1] as JenisUnitAkrual, id: m[2]! } : null;
}

export function targetBelumTertagih(nilaiBelumTertagihSen: number, sisaUtangSen: number): number {
  return Math.max(0, Math.min(nilaiBelumTertagihSen, sisaUtangSen));
}

export type KejadianAkrual =
  | { tanggal: string; jenis: "TERIMA" | "TAGIH" | "RETUR" | "BEBAS"; key: string; qty: number }
  | { tanggal: string; jenis: "BAYAR"; sen: number };

export type GerakAkrual = { tanggal: string; deltaSen: number };

/**
 * The accrual history of one receipt from the day it came in: one move per day on which its unbilled
 * balance changed (dates "YYYY-MM-DD", WIB). Bills and payments dated before the receipt count from the
 * receipt's day. The last move lands on `targetAkhirSen`, the live figure, on `tanggalSisa`: it carries
 * whatever has no date of its own (old PO-wide payments, bills recorded per PO line).
 */
export function riwayatAkrual(a: {
  perPotongSen: ReadonlyMap<string, number>;
  kejadian: readonly KejadianAkrual[];
  targetAkhirSen: number;
  tanggalSisa: string;
}): GerakAkrual[] {
  const terima = a.kejadian.filter((k) => k.jenis === "TERIMA").map((k) => k.tanggal).sort();
  if (terima.length === 0) return a.targetAkhirSen === 0 ? [] : [{ tanggal: a.tanggalSisa, deltaSen: a.targetAkhirSen }];
  const awal = terima[0]!;
  const perHari = new Map<string, KejadianAkrual[]>();
  for (const k of a.kejadian) {
    const t = k.tanggal < awal ? awal : k.tanggal;
    perHari.set(t, [...(perHari.get(t) ?? []), k]);
  }
  const diterima = new Map<string, number>();
  const diretur = new Map<string, number>();
  const tertutup = new Map<string, number>();
  let dibayar = 0;
  let saldo = 0;
  const gerak: GerakAkrual[] = [];
  const catat = (tanggal: string, target: number) => {
    if (target === saldo) return;
    const akhir = gerak[gerak.length - 1];
    if (akhir?.tanggal === tanggal) {
      akhir.deltaSen += target - saldo;
      if (akhir.deltaSen === 0) gerak.pop();
    } else gerak.push({ tanggal, deltaSen: target - saldo });
    saldo = target;
  };
  const tambah = (peta: Map<string, number>, key: string, qty: number) => peta.set(key, (peta.get(key) ?? 0) + qty);
  for (const tanggal of [...perHari.keys()].sort()) {
    for (const k of perHari.get(tanggal)!) {
      if (k.jenis === "BAYAR") dibayar += k.sen;
      else if (k.jenis === "TERIMA") tambah(diterima, k.key, k.qty);
      else if (k.jenis === "RETUR") tambah(diretur, k.key, k.qty);
      else tambah(tertutup, k.key, k.qty);
    }
    let belum = 0;
    let utang = 0;
    for (const [key, qty] of diterima) {
      const neto = Math.max(0, qty - (diretur.get(key) ?? 0));
      const harga = a.perPotongSen.get(key) ?? 0;
      utang += Math.round(neto * harga);
      belum += Math.round(Math.max(0, neto - (tertutup.get(key) ?? 0)) * harga);
    }
    catat(tanggal, targetBelumTertagih(belum, utang - dibayar));
  }
  const terakhir = [...perHari.keys()].sort().pop()!;
  catat(a.tanggalSisa < terakhir ? terakhir : a.tanggalSisa, a.targetAkhirSen);
  return gerak;
}
