/**
 * Same-SKU lines on a PO (#593). Key = itemId + trimmed variantSku.
 */

export type BarisSkuPo = {
  itemId: string;
  variantSku?: string | null;
  price: number;
  /** 1-based form / array index for messages. */
  baris: number;
  /** Optional label for messages (SKU). */
  label?: string;
};

export type PasanganGanda = {
  key: string;
  label: string;
  barisA: number;
  barisB: number;
  priceA: number;
  priceB: number;
};

export function kunciSkuPo(itemId: string, variantSku?: string | null): string {
  return `${itemId}\t${(variantSku ?? "").trim()}`;
}

export function hargaPo2dp(price: number): number {
  return Math.round(Number(price) * 100) / 100;
}

export function temukanBarisGanda(baris: readonly BarisSkuPo[]): {
  hargaSama: PasanganGanda[];
  hargaBeda: PasanganGanda[];
} {
  const byKey = new Map<string, BarisSkuPo[]>();
  for (const b of baris) {
    if (!b.itemId) continue;
    const k = kunciSkuPo(b.itemId, b.variantSku);
    const list = byKey.get(k) ?? [];
    list.push(b);
    byKey.set(k, list);
  }
  const hargaSama: PasanganGanda[] = [];
  const hargaBeda: PasanganGanda[] = [];
  for (const [key, group] of byKey) {
    if (group.length < 2) continue;
    const label = group[0]?.label || key.split("\t")[0] || key;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i]!;
        const b = group[j]!;
        const pair: PasanganGanda = {
          key,
          label,
          barisA: a.baris,
          barisB: b.baris,
          priceA: hargaPo2dp(a.price),
          priceB: hargaPo2dp(b.price),
        };
        if (pair.priceA === pair.priceB) hargaSama.push(pair);
        else hargaBeda.push(pair);
      }
    }
  }
  return { hargaSama, hargaBeda };
}

/** Keys that already hold a same-price duplicate on a legacy PO. */
export function kunciHargaSama(baris: readonly BarisSkuPo[]): Set<string> {
  return new Set(temukanBarisGanda(baris).hargaSama.map((p) => p.key));
}

/**
 * Edit guard: refuse only when the new lines introduce a same-price duplicate
 * key that was not already present on the stored PO.
 */
export function hargaSamaBaru(
  lama: readonly BarisSkuPo[],
  baru: readonly BarisSkuPo[],
): PasanganGanda[] {
  const sudahAda = kunciHargaSama(lama);
  return temukanBarisGanda(baru).hargaSama.filter((p) => !sudahAda.has(p.key));
}
