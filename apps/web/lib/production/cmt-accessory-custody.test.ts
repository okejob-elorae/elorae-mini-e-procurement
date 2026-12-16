import { describe, expect, it } from "vitest";
import {
  consumeBaseQty,
  custodyCloseGate,
  projectAccessoryCustody,
} from "./cmt-accessory-custody";

const steps = [
  { id: "cut", sequence: 1, supplierId: "cutter" },
  { id: "sew", sequence: 2, supplierId: "cmtA" },
  { id: "bordir", sequence: 3, supplierId: "cmtB" },
];

const btnLine = {
  itemId: "btn",
  itemType: "ACCESSORIES" as const,
  qtyRequired: 4,
  wastePercent: 0,
  unlockAfterStepId: "sew",
  consumedByStepId: "sew",
};

describe("consumeBaseQty", () => {
  it("uses handoff OK of consumedByStep when not last", () => {
    expect(
      consumeBaseQty({
        planLine: btnLine,
        steps,
        handoffOkByStepId: { sew: 1000, bordir: 990 },
        fgQtyReceived: 990,
      })
    ).toBe(1000);
  });

  it("uses FG qtyReceived when consumedByStep is last", () => {
    expect(
      consumeBaseQty({
        planLine: { ...btnLine, consumedByStepId: "bordir" },
        steps,
        handoffOkByStepId: { bordir: 995 },
        fgQtyReceived: 990,
      })
    ).toBe(990);
  });
});

describe("projectAccessoryCustody", () => {
  it("4000 ack issued / 990 sew OK / BOM×4 → 40 chargeable; A not charged for B loss", () => {
    const rows = projectAccessoryCustody({
      planLines: [btnLine],
      steps,
      handoffOkByStepId: { sew: 1000, bordir: 990 },
      fgQtyReceived: 990,
      issues: [
        {
          id: "i1",
          supplierId: "cmtA",
          itemId: "btn",
          qty: 4000,
          unitCost: 100,
          acknowledged: true,
          issueType: "ACCESSORIES",
        },
      ],
      returns: [],
      waivers: [],
    });
    // Allowed = 1000 sew × 4 = 4000 → chargeable 0 when sew OK is 1000
    expect(rows[0]!.allowed).toBe(4000);
    expect(rows[0]!.chargeableQty).toBe(0);

    // If sew handoff was only 990 (A delivered 990), chargeable 40
    const short = projectAccessoryCustody({
      planLines: [btnLine],
      steps,
      handoffOkByStepId: { sew: 990 },
      fgQtyReceived: 990,
      issues: [
        {
          id: "i1",
          supplierId: "cmtA",
          itemId: "btn",
          qty: 4000,
          unitCost: 100,
          acknowledged: true,
          issueType: "ACCESSORIES",
        },
      ],
      returns: [],
      waivers: [],
    });
    expect(short[0]!.chargeableQty).toBe(40);
    expect(short[0]!.chargeableRp).toBe(4000);
  });

  it("uses qtyReceived not accepted when last step; unack excluded; over-production anomaly", () => {
    const lastLine = { ...btnLine, consumedByStepId: "bordir", unlockAfterStepId: "bordir" };
    const rows = projectAccessoryCustody({
      planLines: [lastLine],
      steps,
      handoffOkByStepId: {},
      fgQtyReceived: 990, // accepted 980 + rejected 10 returned with buttons
      issues: [
        {
          id: "i1",
          supplierId: "cmtB",
          itemId: "btn",
          qty: 4000,
          unitCost: 50,
          acknowledged: true,
          issueType: "ACCESSORIES",
        },
        {
          id: "i2",
          supplierId: "cmtB",
          itemId: "btn",
          qty: 100,
          unitCost: 50,
          acknowledged: false,
          issueType: "ACCESSORIES",
        },
      ],
      returns: [{ supplierId: "cmtB", itemId: "btn", qty: 30 }],
      waivers: [],
    });
    // allowed = 990×4 = 3960; issuedAck 4000 − return 30 − 3960 = 10
    expect(rows[0]!.issuedUnack).toBe(100);
    expect(rows[0]!.unackBlocker).toBe(true);
    expect(rows[0]!.chargeableQty).toBe(10);

    const over = projectAccessoryCustody({
      planLines: [lastLine],
      steps,
      handoffOkByStepId: {},
      fgQtyReceived: 1000,
      issues: [
        {
          id: "i1",
          supplierId: "cmtB",
          itemId: "btn",
          qty: 100,
          unitCost: 50,
          acknowledged: true,
          issueType: "ACCESSORIES",
        },
      ],
      returns: [],
      waivers: [],
    });
    expect(over[0]!.overProduction).toBe(true);
    expect(over[0]!.chargeableQty).toBe(0);
  });
});

describe("projectAccessoryCustody — waivers and the finished-goods fallback", () => {
  const issue = (supplierId: string, qty: number) => ({
    id: `i-${supplierId}`,
    supplierId,
    itemId: "btn",
    qty,
    unitCost: 100,
    acknowledged: true,
    issueType: "ACCESSORIES",
  });

  it("a waiver reduces what is charged, never below zero", () => {
    const rows = projectAccessoryCustody({
      planLines: [btnLine],
      steps,
      handoffOkByStepId: { sew: 990 },
      fgQtyReceived: 990,
      issues: [issue("cmtA", 4000)],
      returns: [],
      waivers: [{ supplierId: "cmtA", itemId: "btn", qty: 25 }],
    });
    expect(rows[0]!.waived).toBe(25);
    expect(rows[0]!.chargeableQty).toBe(15);
  });

  it("finished-goods consume allows the item once, shared across holders up to what each holds", () => {
    const rows = projectAccessoryCustody({
      planLines: [{ ...btnLine, consumedByStepId: null }],
      steps,
      handoffOkByStepId: {},
      fgQtyReceived: 100,
      issues: [issue("cmtA", 300), issue("cmtB", 300)],
      returns: [],
      waivers: [],
    });
    expect(rows.reduce((s, r) => s + r.allowed, 0)).toBe(400);
    expect(rows.find((r) => r.supplierId === "cmtA")!.allowed).toBe(300);
    expect(rows.find((r) => r.supplierId === "cmtB")!.chargeableQty).toBe(200);
  });

  it("proven use clears the consuming supplier first, then whoever else was handed the goods", () => {
    const sisa = (qtyA: number, qtyB: number) => {
      const rows = projectAccessoryCustody({
        planLines: [btnLine],
        steps,
        handoffOkByStepId: { sew: 100 },
        fgQtyReceived: 0,
        issues: [...(qtyA ? [issue("cmtA", qtyA)] : []), issue("cmtB", qtyB)],
        returns: [],
        waivers: [],
      });
      return ["cmtA", "cmtB"].map((id) => rows.find((r) => r.supplierId === id)!.chargeableQty);
    };
    expect(sisa(0, 400)).toEqual([0, 0]);
    expect(sisa(300, 150)).toEqual([0, 50]);
    expect(sisa(400, 50)).toEqual([0, 50]);
    expect(sisa(450, 0)).toEqual([50, 0]);
  });
});

describe("custodyCloseGate", () => {
  it("blocks LEGACY, unack, unexplained residual; allows clean CUSTODY", () => {
    expect(
      custodyCloseGate({ custodyMode: "LEGACY", custodyClosedAt: null, rows: [] }).blockers
    ).toContain("LEGACY_MODE");

    const dirty = custodyCloseGate({
      custodyMode: "CUSTODY",
      custodyClosedAt: null,
      rows: [
        {
          supplierId: "a",
          itemId: "btn",
          issuedAck: 10,
          issuedUnack: 1,
          returned: 0,
          allowed: 0,
          waived: 0,
          chargeableQty: 10,
          chargeableRp: 100,
          avgUnitCost: 10,
          overProduction: false,
          unackBlocker: true,
        },
      ],
    });
    expect(dirty.canTutup).toBe(false);
    expect(dirty.blockers).toEqual(expect.arrayContaining(["UNACK_ISSUE", "UNEXPLAINED_RESIDUAL"]));

    expect(
      custodyCloseGate({
        custodyMode: "CUSTODY",
        custodyClosedAt: null,
        rows: [
          {
            supplierId: "a",
            itemId: "btn",
            issuedAck: 10,
            issuedUnack: 0,
            returned: 10,
            allowed: 0,
            waived: 0,
            chargeableQty: 0,
            chargeableRp: 0,
            avgUnitCost: 10,
            overProduction: false,
            unackBlocker: false,
          },
        ],
      }).canTutup
    ).toBe(true);
  });
});
