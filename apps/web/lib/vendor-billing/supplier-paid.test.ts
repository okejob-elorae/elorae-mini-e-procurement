import { describe, expect, it } from "vitest";
import { figuresWithSupplierPaid } from "./supplier-paid";

describe("figuresWithSupplierPaid", () => {
  it("a bill with a claim deduction settled at the net payable reads PAID", () => {
    // Step line Rp 1.000.000 − claim Rp 80.000 → total 920.000; Supplier payments paid the net.
    const f = figuresWithSupplierPaid({
      total: 920_000,
      vendorPaidAmount: 0,
      supplierPaidCents: 92_000_000,
      voided: false,
      menungguKeputusan: false,
    });
    expect(f.paidAmount).toBe(920_000);
    expect(f.status).toBe("PAID");
  });

  it("paidAmount never exceeds the bill total when payments overshoot the claim-netted total", () => {
    const f = figuresWithSupplierPaid({
      total: 920_000,
      vendorPaidAmount: 0,
      supplierPaidCents: 100_000_000,
      voided: false,
      menungguKeputusan: false,
    });
    expect(f.paidAmount).toBe(920_000);
    expect(f.paidAmount).toBeLessThanOrEqual(920_000);
    expect(f.status).toBe("PAID");
  });

  it("a zero-total bill (fully claimed) reads PAID with paidAmount 0", () => {
    const f = figuresWithSupplierPaid({
      total: 0,
      vendorPaidAmount: 0,
      supplierPaidCents: 0,
      voided: false,
      menungguKeputusan: false,
    });
    expect(f.paidAmount).toBe(0);
    expect(f.status).toBe("PAID");
  });
});
