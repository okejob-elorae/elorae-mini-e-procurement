import { beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { PERMISSIONS } from "@/lib/rbac";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/purchase-orders/import/lookups", () => ({ loadPoTemplateMasterData: vi.fn() }));

import { auth } from "@/lib/auth";
import { loadPoTemplateMasterData } from "@/lib/purchase-orders/import/lookups";
import { GET } from "./route";

const mockAuth = vi.mocked(auth);
const mockMaster = vi.mocked(loadPoTemplateMasterData);

describe("GET /api/purchase-orders/import-template", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockAuth.mockResolvedValue(null as never);
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns 403 without purchase_orders:create", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_VIEW] } } as never);
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("streams a valid .xlsx template with master data sheets for authorized users", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.PURCHASE_ORDERS_CREATE] } } as never);
    mockMaster.mockResolvedValue({
      suppliers: [{ code: "SUP-001", name: "PT Tekstil", paymentTermsDays: 30 }],
      items: [{ sku: "ACC-001", nameId: "Kancing", uomCode: "PCS", hasVariants: false }],
      variants: [],
      uoms: [{ code: "PCS", nameId: "Pcs" }],
    });

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(res.headers.get("Content-Disposition")).toContain("template-import-po.xlsx");

    const buf = Buffer.from(await res.arrayBuffer());
    const wb = XLSX.read(buf, { type: "buffer" });
    expect(wb.SheetNames).toContain("PO");
    expect(wb.SheetNames).toContain("Master Pemasok");
    expect(wb.SheetNames).toContain("Master Barang");
  });
});
