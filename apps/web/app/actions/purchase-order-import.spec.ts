import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS } from "@/lib/rbac";
import type { PoImportRow } from "@/lib/purchase-orders/import/types";
import type { PoImportLookups } from "@/lib/purchase-orders/import/validate";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/app/actions/settings/ppn", () => ({ getPpnRatePercent: vi.fn().mockResolvedValue(11) }));
vi.mock("@/lib/purchase-orders/import/lookups", () => ({ loadPoImportLookups: vi.fn() }));
vi.mock("@/lib/purchase-orders/import/writer", () => ({ createPurchaseOrdersFromImport: vi.fn() }));

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { loadPoImportLookups } from "@/lib/purchase-orders/import/lookups";
import { createPurchaseOrdersFromImport } from "@/lib/purchase-orders/import/writer";
import { commitPoImport, previewPoImport } from "./purchase-order-import";

const mockAuth = vi.mocked(auth);
const mockLookups = vi.mocked(loadPoImportLookups);
const mockWriter = vi.mocked(createPurchaseOrdersFromImport);
const mockRevalidate = vi.mocked(revalidatePath);

function sampleLookups(): PoImportLookups {
  return {
    activeSuppliersByCode: new Map([
      ["sup-001", { id: "sup_1", code: "SUP-001", name: "PT Tekstil Jaya", paymentTermsDays: 30 }],
    ]),
    inactiveSupplierCodes: new Set(),
    activeItemsBySku: new Map([
      [
        "acc-001",
        {
          id: "item_1",
          sku: "ACC-001",
          nameId: "Kancing Mutiara",
          uomId: "uom_pcs",
          uomCode: "PCS",
          uomActive: true,
          variantSkuByKey: new Map(),
        },
      ],
    ]),
    inactiveItemSkus: new Set(),
    activeUomsByCode: new Map([["pcs", { id: "uom_pcs", code: "PCS" }]]),
    existingDocNumbers: new Set(),
  };
}

const VALID_ROWS: PoImportRow[] = [
  {
    row: 2,
    docNumber: "PO/2026/0007",
    poGroup: "PO-1",
    supplierCode: "SUP-001",
    itemSku: "ACC-001",
    variantSku: "",
    qty: 10,
    price: 5000,
    uomCode: "PCS",
    ppnIncluded: "Ya",
    etaDate: "2026-12-20",
    paymentTermsDays: null,
    paymentDueDate: "",
    notes: "",
    terms: "",
    lineNotes: "",
  },
];

describe("purchase-order-import server actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLookups.mockResolvedValue(sampleLookups());
  });

  it("forbids users without purchase_orders:create", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_VIEW] } } as never);
    expect(await previewPoImport(VALID_ROWS)).toEqual({ status: "forbidden" });
    expect(await commitPoImport(VALID_ROWS)).toEqual({ status: "forbidden" });
    expect(mockWriter).not.toHaveBeenCalled();
  });

  it("previews valid rows and flags unknown dataset references", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_CREATE] } } as never);

    const ok = await previewPoImport(VALID_ROWS);
    expect(ok.status).toBe("validated");
    if (ok.status === "validated") {
      expect(ok.errors).toEqual([]);
      expect(ok.poCount).toBe(1);
      expect(ok.lineCount).toBe(1);
    }

    const bad = await previewPoImport([{ ...VALID_ROWS[0], supplierCode: "NOT-IN-DB" }]);
    expect(bad.status).toBe("validated");
    if (bad.status === "validated") {
      expect(bad.errors).toEqual([expect.objectContaining({ code: "UNKNOWN_SUPPLIER", row: 2 })]);
    }
  });

  it("commits valid rows via writer and revalidates PO list", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_CREATE] } } as never);
    mockWriter.mockResolvedValue([
      {
        id: "po_1",
        docNumber: "PO/2026/0007",
        poGroup: "PO-1",
        supplierName: "PT Tekstil Jaya",
        lineCount: 1,
        grandTotal: 50_000,
      },
    ]);

    const res = await commitPoImport(VALID_ROWS);
    expect(res).toEqual({
      status: "created",
      orders: [
        {
          id: "po_1",
          docNumber: "PO/2026/0007",
          poGroup: "PO-1",
          supplierName: "PT Tekstil Jaya",
          lineCount: 1,
          grandTotal: 50_000,
        },
      ],
      lineCount: 1,
    });
    expect(mockWriter).toHaveBeenCalledOnce();
    expect(mockWriter.mock.calls[0][0].orders[0].docNumber).toBe("PO/2026/0007");
    expect(mockRevalidate).toHaveBeenCalledWith("/backoffice/purchase-orders");
  });

  it("refuses commit without calling writer when validation fails", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_CREATE] } } as never);
    const res = await commitPoImport([{ ...VALID_ROWS[0], itemSku: "MISSING-ITEM" }]);
    expect(res.status).toBe("invalid");
    expect(mockWriter).not.toHaveBeenCalled();
  });
});
