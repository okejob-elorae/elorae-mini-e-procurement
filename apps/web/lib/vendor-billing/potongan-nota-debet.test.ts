import { describe, expect, it } from "vitest";
import { bagiPotonganKeLangkah } from "./potongan-nota-debet";

describe("bagiPotonganKeLangkah", () => {
  it("takes a bill's deduction off its WO step lines in line order, each up to its own amount", () => {
    const out = bagiPotonganKeLangkah([
      { billId: "b1", type: "WO_STEP", woStepId: "s1", amount: 100_000 },
      { billId: "b1", type: "WO_STEP", woStepId: "s2", amount: 50_000 },
      { billId: "b1", type: "CMT_MATERIAL_CLAIM", woStepId: null, amount: -120_000.5 },
    ]);
    expect(out.get("s1")).toBe(10_000_000);
    expect(out.get("s2")).toBe(2_000_050);
  });

  it("keeps bills apart and ignores bills without a claim line", () => {
    const out = bagiPotonganKeLangkah([
      { billId: "b1", type: "WO_STEP", woStepId: "s1", amount: 100_000 },
      { billId: "b2", type: "WO_STEP", woStepId: "s1", amount: 100_000 },
      { billId: "b2", type: "CMT_MATERIAL_CLAIM", woStepId: null, amount: -1_000 },
    ]);
    expect(out.get("s1")).toBe(100_000);
    expect(out.size).toBe(1);
  });
});
