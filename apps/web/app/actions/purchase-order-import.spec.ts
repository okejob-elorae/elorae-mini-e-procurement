import { beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS } from "@/lib/rbac";
import type { PoImportRow } from "@/lib/purchase-orders/import/types";
import type { PoImportLookups } from "@/lib/purchase-orders/import/validate";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/app/actions/settings/ppn", () => ({ getPpnRatePercent: vi.fn().mockResolvedValue(11) }));
vi.mock("@/lib/purchase-orders/import/lookups", () => ({
  loadPoImportLookups: vi.fn(),
  findSimilarPos: vi.fn(),
}));
vi.mock("@/lib/purchase-orders/import/writer", () => ({
  createPurchaseOrderFromImport: vi.fn(),
  PurchaseOrderDocNumberExistsError: class extends Error {
    constructor(readonly docNumber: string) {
      super(docNumber);
    }
  },
}));

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { findSimilarPos, loadPoImportLookups } from "@/lib/purchase-orders/import/lookups";
import { createPurchaseOrderFromImport, PurchaseOrderDocNumberExistsError } from "@/lib/purchase-orders/import/writer";
import { commitOnePoImport, previewPoImport } from "./purchase-order-import";

const mockAuth = vi.mocked(auth);
const mockLookups = vi.mocked(loadPoImportLookups);
const mockWriter = vi.mocked(createPurchaseOrderFromImport);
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
    vi.mocked(findSimilarPos).mockResolvedValue(new Map());
  });

  it("forbids users without purchase_orders:create", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_VIEW] } } as never);
    expect(await previewPoImport(VALID_ROWS)).toEqual({ status: "forbidden" });
    expect(await commitOnePoImport(VALID_ROWS)).toEqual({ status: "forbidden" });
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

  it("marks a group that matches an existing PO", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_CREATE] } } as never);
    vi.mocked(findSimilarPos).mockResolvedValue(new Map([["PO-1", "PO/2026/0003"]]));
    const res = await previewPoImport([{ ...VALID_ROWS[0], docNumber: "" }]);
    expect(res.status === "validated" && res.preview[0].similarDocNumber).toBe("PO/2026/0003");
    expect(res.status === "validated" && res.errors).toEqual([]);
  });

  it("creates one PO from its rows, keeping the PPN mode", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_CREATE] } } as never);
    const order = {
      id: "po_1",
      docNumber: "PO/2026/0007",
      poGroup: "PO-1",
      supplierName: "PT Tekstil Jaya",
      lineCount: 1,
      grandTotal: 55_500,
    };
    mockWriter.mockResolvedValue(order);

    expect(await commitOnePoImport([{ ...VALID_ROWS[0], ppnIncluded: "Tidak" }])).toEqual({ status: "created", order });
    expect(mockWriter).toHaveBeenCalledOnce();
    expect(mockWriter.mock.calls[0][0]).toMatchObject({ docNumber: "PO/2026/0007", ppnMode: "EXCLUSIVE" });
    expect(mockRevalidate).toHaveBeenCalledWith("/backoffice/purchase-orders");
  });

  it("validates again at creation and refuses rows that are no longer valid", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_CREATE] } } as never);
    const lookups = sampleLookups();
    lookups.activeSuppliersByCode.clear();
    lookups.inactiveSupplierCodes.add("sup-001");
    mockLookups.mockResolvedValue(lookups);
    expect(await commitOnePoImport(VALID_ROWS)).toEqual({
      status: "failed",
      code: "SUPPLIER_NOT_ACTIVE",
      detail: "SUP-001",
    });
    expect(mockWriter).not.toHaveBeenCalled();
  });

  it("refuses rows of more than one PO, and a prepared plan", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_CREATE] } } as never);
    const two = [VALID_ROWS[0], { ...VALID_ROWS[0], row: 3, docNumber: "", poGroup: "PO-2" }];
    expect(await commitOnePoImport(two)).toMatchObject({ status: "failed", code: "INVALID_PAYLOAD" });
    expect(await commitOnePoImport({ supplierId: "sup_1", items: [] })).toMatchObject({ code: "INVALID_PAYLOAD" });
    expect(mockWriter).not.toHaveBeenCalled();
  });

  it("reports a number taken in the meantime", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_CREATE] } } as never);
    mockWriter.mockRejectedValue(new PurchaseOrderDocNumberExistsError("PO/2026/0007"));
    expect(await commitOnePoImport(VALID_ROWS)).toEqual({
      status: "failed",
      code: "DOC_NUMBER_EXISTS",
      detail: "PO/2026/0007",
    });
  });
});
