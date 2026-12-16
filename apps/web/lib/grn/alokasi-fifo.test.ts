import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import { alokasiFifoTerima, alokasiQtyFifo, jumlahQtyPerKunci, urutFifoPo } from "./alokasi-fifo";

const t0 = new Date("2026-01-01T00:00:00Z");
const t1 = new Date("2026-01-02T00:00:00Z");

describe("urutFifoPo", () => {
  it("orders by lineNo, createdAt, id", () => {
    const rows = urutFifoPo([
      { id: "c", qty: 1, receivedQty: 0, price: 1, lineNo: 2, createdAt: t0 },
      { id: "a", qty: 1, receivedQty: 0, price: 1, lineNo: 1, createdAt: t1 },
      { id: "b", qty: 1, receivedQty: 0, price: 1, lineNo: 1, createdAt: t0 },
    ]);
    expect(rows.map((r) => r.id)).toEqual(["b", "a", "c"]);
  });
});

describe("alokasiFifoTerima", () => {
  it("fills remaining before the next line; excess on the last", () => {
    const out = alokasiFifoTerima({
      receiveQty: 150,
      poLines: [
        { id: "a", qty: 100, receivedQty: 40, price: 10, lineNo: 1, createdAt: t0 },
        { id: "b", qty: 50, receivedQty: 0, price: 12, lineNo: 2, createdAt: t0 },
      ],
    });
    expect(out).toHaveLength(2);
    expect(out[0]!.poItemId).toBe("a");
    expect(out[0]!.qty.toNumber()).toBe(60);
    expect(out[0]!.unitCost.toNumber()).toBe(10);
    expect(out[1]!.poItemId).toBe("b");
    expect(out[1]!.qty.toNumber()).toBe(90);
    expect(out[1]!.unitCost.toNumber()).toBe(12);
  });

  it("uses form unit cost only when a single PO line matches", () => {
    const one = alokasiFifoTerima({
      receiveQty: 5,
      formUnitCost: 99,
      poLines: [{ id: "a", qty: 10, receivedQty: 0, price: 10, lineNo: 1, createdAt: t0 }],
    });
    expect(one[0]!.unitCost.toNumber()).toBe(99);

    const two = alokasiFifoTerima({
      receiveQty: 5,
      formUnitCost: 99,
      poLines: [
        { id: "a", qty: 3, receivedQty: 0, price: 10, lineNo: 1, createdAt: t0 },
        { id: "b", qty: 10, receivedQty: 0, price: 12, lineNo: 2, createdAt: t0 },
      ],
    });
    expect(two[0]!.unitCost.toNumber()).toBe(10);
    expect(two[1]!.unitCost.toNumber()).toBe(12);
  });

  it("keeps a straddling fabric roll on one line at weighted cost", () => {
    const out = alokasiFifoTerima({
      receiveQty: 50,
      rolls: [{ rollRef: "R1", length: 50 }],
      poLines: [
        { id: "a", qty: 40, receivedQty: 0, price: 100, lineNo: 1, createdAt: t0 },
        { id: "b", qty: 60, receivedQty: 0, price: 120, lineNo: 2, createdAt: t0 },
      ],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.poItemId).toBe("a");
    expect(out[0]!.qty.toNumber()).toBe(50);
    expect(out[0]!.rolls).toHaveLength(1);
    // (40*100 + 10*120) / 50 = 104
    expect(out[0]!.unitCost.toNumber()).toBe(104);
    expect(out[0]!.qty.mul(out[0]!.unitCost).toNumber()).toBe(5200);
  });

  it("ignores other waiting receipts — capacity is posted receivedQty only", () => {
    const out = alokasiFifoTerima({
      receiveQty: 30,
      poLines: [
        { id: "a", qty: 100, receivedQty: 50, price: 10, lineNo: 1, createdAt: t0 },
        { id: "b", qty: 50, receivedQty: 0, price: 12, lineNo: 2, createdAt: t0 },
      ],
    });
    expect(out[0]!.poItemId).toBe("a");
    expect(out[0]!.qty.toNumber()).toBe(30);
  });

  it("matches today when only one PO line matches", () => {
    const out = alokasiFifoTerima({
      receiveQty: 7.5,
      formUnitCost: 15.5,
      poLines: [{ id: "a", qty: 10, receivedQty: 2, price: 10, lineNo: 1, createdAt: t0 }],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.qty.toNumber()).toBe(7.5);
    expect(out[0]!.unitCost.toNumber()).toBe(15.5);
  });
});

describe("alokasiQtyFifo", () => {
  it("splits rolls that straddle two PO lines so receivedQty can close both", () => {
    // Stored GRN may keep both 50m rolls on line A at weighted cost; plain FIFO
    // still raises receivedQty 60 on A and 40 on B.
    const out = alokasiQtyFifo({
      receiveQty: 100,
      poLines: [
        { id: "a", qty: 60, receivedQty: 0, price: 100, lineNo: 1, createdAt: t0 },
        { id: "b", qty: 40, receivedQty: 0, price: 120, lineNo: 2, createdAt: t0 },
      ],
    });
    expect(out.map((r) => [r.poItemId, r.qty.toNumber()])).toEqual([
      ["a", 60],
      ["b", 40],
    ]);
  });
});

describe("jumlahQtyPerKunci", () => {
  it("sums two form lines on the same key", () => {
    const map = jumlahQtyPerKunci(
      [
        { itemId: "i1", variantSku: null, qty: 60 },
        { itemId: "i1", variantSku: "", qty: 60 },
      ],
      (id, v) => `${id}\t${(v ?? "").trim()}`,
    );
    expect(map.get("i1\t")!.qty).toBe(120);
  });
});

describe("decimal exactness", () => {
  it("keeps roll totals exact with Decimal", () => {
    const out = alokasiFifoTerima({
      receiveQty: new Decimal("100.3").toNumber(),
      rolls: [{ length: 50.1 }, { length: 50.2 }],
      poLines: [
        { id: "a", qty: "60.1", receivedQty: 0, price: "10", lineNo: 1, createdAt: t0 },
        { id: "b", qty: "50", receivedQty: 0, price: "20", lineNo: 2, createdAt: t0 },
      ],
    });
    const total = out.reduce((s, r) => s.plus(r.qty), new Decimal(0));
    expect(total.toNumber()).toBe(100.3);
  });
});
