import { describe, expect, it } from "vitest";
import { distinctWoVendors, headerLooksAutomatic, pemasokJahit, resolveWoHeaderVendorId, WoTanpaJahitError } from "./vendor-resolve";

const JENIS = [
  { id: "jahit", code: "JAHIT" },
  { id: "bordir", code: "BORDIR" },
];

describe("pemasokJahit", () => {
  it("returns the sewing supplier when sewing is the first step", () => {
    expect(
      pemasokJahit(
        [
          { sequence: 2, supplierId: "v2", serviceTypeId: "bordir" },
          { sequence: 1, supplierId: "v1", serviceTypeId: "jahit" },
        ],
        JENIS,
      ),
    ).toBe("v1");
  });

  it("refuses a work order that does not start with sewing", () => {
    expect(() =>
      pemasokJahit([{ sequence: 1, supplierId: "v2", serviceTypeId: "bordir" }], JENIS),
    ).toThrow(WoTanpaJahitError);
    expect(() =>
      pemasokJahit([{ sequence: 1, supplierId: "", serviceTypeId: "jahit" }], JENIS),
    ).toThrow(WoTanpaJahitError);
  });
});

describe("WO header vendor (#604)", () => {
  it("keeps a chosen header and falls back to the first step supplier", () => {
    expect(resolveWoHeaderVendorId("h1", [{ sequence: 2, supplierId: "s2" }, { sequence: 1, supplierId: "s1" }])).toBe("h1");
    expect(resolveWoHeaderVendorId("", [{ sequence: 2, supplierId: "s2" }, { sequence: 1, supplierId: "s1" }])).toBe("s1");
    expect(resolveWoHeaderVendorId(null, [{ sequence: 1, supplierId: "" }])).toBeNull();
  });

  it("lists distinct step vendors with the header as summary", () => {
    const vendors = distinctWoVendors(
      { id: "h1", name: "Header", code: "H" },
      [
        { id: "s1", name: "Jahit", code: "J" },
        { id: "h1", name: "Header", code: "H" },
        { id: "s2", name: "Potong", code: "P" },
        null,
      ],
    );
    expect(vendors.map((v) => v.id)).toEqual(["h1", "s1", "s2"]);
  });

  it("marks header automatic only when it equals the first step supplier", () => {
    expect(headerLooksAutomatic("s1", [{ sequence: 1, supplierId: "s1" }, { sequence: 2, supplierId: "s2" }])).toBe(true);
    expect(headerLooksAutomatic("other", [{ sequence: 1, supplierId: "s1" }])).toBe(false);
    expect(headerLooksAutomatic("", [{ sequence: 1, supplierId: "s1" }])).toBe(false);
  });

  it("supports an old header-only WO with no step suppliers", () => {
    expect(resolveWoHeaderVendorId("legacy", [])).toBe("legacy");
    expect(distinctWoVendors({ id: "legacy", name: "Lama", code: "L" }, [])).toEqual([
      { id: "legacy", name: "Lama", code: "L" },
    ]);
  });

  it("editing step vendors leaves a user-chosen header unchanged; clearing refills from steps", () => {
    const header = "chosen";
    const stepsBefore = [
      { sequence: 1, supplierId: "s1" },
      { sequence: 2, supplierId: "s2" },
    ];
    expect(resolveWoHeaderVendorId(header, stepsBefore)).toBe("chosen");
    expect(headerLooksAutomatic(header, stepsBefore)).toBe(false);
    const stepsAfter = [
      { sequence: 1, supplierId: "s9" },
      { sequence: 2, supplierId: "s8" },
    ];
    expect(resolveWoHeaderVendorId(header, stepsAfter)).toBe("chosen");
    expect(resolveWoHeaderVendorId("", stepsAfter)).toBe("s9");
    expect(resolveWoHeaderVendorId(null, stepsAfter)).toBe("s9");
  });
});
