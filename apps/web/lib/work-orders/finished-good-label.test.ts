import { describe, expect, it } from "vitest";
import { cocokOpsi } from "@/components/ui/searchable-combobox";
import { opsiBarangJadi } from "./finished-good-label";

const fg = { nameId: "Jaket Pria", nameEn: "Men Jacket", sku: "MJ-01" };

describe("opsiBarangJadi", () => {
  it("leads with the English name in English and keeps the Indonesian name searchable", () => {
    const opsi = opsiBarangJadi(fg, "en");
    expect(opsi.label).toBe("Men Jacket · Jaket Pria (MJ-01)");
    expect(cocokOpsi("Men Jacket", opsi.label, opsi.keywords)).toBe(true);
    expect(cocokOpsi("jaket", opsi.label, opsi.keywords)).toBe(true);
    expect(cocokOpsi("MJ-01", opsi.label, opsi.keywords)).toBe(true);
    const apostrophe = opsiBarangJadi({ nameId: "Jaket Pria", nameEn: "Men's Jacket", sku: "MJ-01" }, "id");
    expect(cocokOpsi("Men Jacket", apostrophe.label, apostrophe.keywords)).toBe(true);
  });

  it("leads with the Indonesian name otherwise", () => {
    expect(opsiBarangJadi(fg, "id").label).toBe("Jaket Pria · Men Jacket (MJ-01)");
  });

  it("does not repeat a name that is the same in both languages", () => {
    expect(opsiBarangJadi({ nameId: "Kaos", nameEn: "kaos", sku: "K1" }, "id").label).toBe("Kaos (K1)");
  });
});
