import { describe, expect, it } from "vitest";
import {
  denganJahitDiDepan,
  emptyJasaLine,
  jasaLinesValid,
  toWriterSteps,
} from "./WoJasaLines";

describe("WoJasaLines helpers", () => {
  it("jasaLinesValid requires sewing first and does not copy its supplier onto other lines", () => {
    const jahit = { ...emptyJasaLine("v1"), serviceTypeId: "jahit", stepName: "Jahit/CMT", servicePrice: 12_000 };
    expect(jasaLinesValid([jahit])).toBe(false);
    expect(jasaLinesValid([jahit], "jahit")).toBe(true);
    expect(jasaLinesValid([{ ...jahit, supplierId: "" }], "jahit")).toBe(false);
    const bordirDulu = [
      { ...emptyJasaLine("v2"), serviceTypeId: "bordir", stepName: "Bordir" },
      jahit,
    ];
    expect(jasaLinesValid(bordirDulu, "jahit")).toBe(false);
    const bordirKosong = [
      jahit,
      { ...emptyJasaLine(""), serviceTypeId: "bordir", stepName: "Bordir", servicePrice: 1 },
    ];
    expect(jasaLinesValid(bordirKosong, "jahit")).toBe(false);
    expect(toWriterSteps(bordirKosong)).toEqual([
      {
        sequence: 1,
        supplierId: "v1",
        serviceTypeId: "jahit",
        stepName: "Jahit/CMT",
        servicePrice: 12_000,
        servicePpnIncluded: false,
        qty: undefined,
        notes: undefined,
      },
    ]);
  });

  it("denganJahitDiDepan inserts sewing and moves an existing sewing row up", () => {
    const bordir = { ...emptyJasaLine("v2"), sequence: 1, serviceTypeId: "bordir", stepName: "Bordir" };
    const disisip = denganJahitDiDepan([bordir], { id: "jahit", name: "Jahit/CMT" });
    expect(disisip.map((s) => s.serviceTypeId)).toEqual(["jahit", "bordir"]);
    expect(disisip[0].supplierId).toBe("");
    expect(disisip[1].supplierId).toBe("v2");

    const jahitBawah = { ...emptyJasaLine("v1"), sequence: 2, serviceTypeId: "jahit", stepName: "Jahit" };
    const naik = denganJahitDiDepan([bordir, jahitBawah], { id: "jahit", name: "Jahit/CMT" });
    expect(naik[0].supplierId).toBe("v1");
    expect(naik[0].stepName).toBe("Jahit/CMT");
    expect(denganJahitDiDepan(naik, { id: "jahit", name: "Jahit/CMT" })).toBe(naik);

    const jahitLagi = { ...emptyJasaLine("v3"), sequence: 3, serviceTypeId: "jahit", stepName: "Jahit lagi", servicePrice: 9 };
    const dua = denganJahitDiDepan([bordir, jahitBawah, jahitLagi], { id: "jahit", name: "Jahit/CMT" });
    expect(dua.map((s) => s.supplierId)).toEqual(["v1", "v2", "v3"]);
    expect(dua[2].servicePrice).toBe(9);
    expect(denganJahitDiDepan(dua, { id: "jahit", name: "Jahit/CMT" })).toBe(dua);
  });
});
