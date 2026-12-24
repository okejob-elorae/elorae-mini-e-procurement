import { beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { PERMISSIONS } from "@/lib/rbac";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/items/import/lookups", () => ({ loadItemTemplateMasterData: vi.fn() }));

import { auth } from "@/lib/auth";
import { loadItemTemplateMasterData } from "@/lib/items/import/lookups";
import { GET } from "./route";

const mockAuth = vi.mocked(auth);
const mockMaster = vi.mocked(loadItemTemplateMasterData);

describe("GET /api/items/import-template", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when unauthenticated", async () => {
    mockAuth.mockResolvedValue(null as never);
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("returns 403 without items:create", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.ITEMS_VIEW] } } as never);
    const res = await GET();
    expect(res.status).toBe(403);
  });

  it("streams a valid .xlsx template with master data sheets for authorized users", async () => {
    mockAuth.mockResolvedValue({ user: { id: "u1", permissions: [PERMISSIONS.ITEMS_CREATE] } } as never);
    mockMaster.mockResolvedValue({
      categories: [],
      uoms: [{ code: "PCS", nameId: "Pcs" }],
      colors: [],
      sizeCharts: [],
      items: [{ sku: "ACC-001", nameId: "Kancing", type: "ACCESSORIES", uomCode: "PCS" }],
    });

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    expect(res.headers.get("Content-Disposition")).toContain("template-import-barang.xlsx");

    const buf = Buffer.from(await res.arrayBuffer());
    const wb = XLSX.read(buf, { type: "buffer" });
    expect(wb.SheetNames).toEqual(expect.arrayContaining(["Produk", "Master Satuan", "Master Barang"]));
  });
});
