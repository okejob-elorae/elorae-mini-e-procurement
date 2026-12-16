/** Finished-good combobox: the active language leads, the other name stays searchable. */

export function opsiBarangJadi(
  fg: { nameId: string; nameEn?: string | null; sku: string },
  locale: string,
): { label: string; keywords: string } {
  const nameId = fg.nameId.trim();
  const nameEn = (fg.nameEn ?? "").trim();
  const primary = locale === "en" && nameEn ? nameEn : nameId;
  const other = primary.toLowerCase() === nameEn.toLowerCase() ? nameId : nameEn;
  const showOther = other.length > 0 && other.toLowerCase() !== primary.toLowerCase();
  const label = showOther ? `${primary} · ${other} (${fg.sku})` : `${primary} (${fg.sku})`;
  const keywords = [nameId, nameEn, fg.sku].filter((part) => part.length > 0).join(" ");
  return { label, keywords };
}
