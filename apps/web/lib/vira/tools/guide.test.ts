/**
 * Vitest for guide.ts. Callers: vitest only (scripts/verify.sh -F @elorae/web exec vitest).
 * No production data; mocks prisma counts. User: "Tests (vitest, next to the existing VIRA tool tests)".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DAFTAR_BANTUAN } from "@/lib/bantuan/daftar";
import { sebagaiDaftar, type Teks } from "@/lib/bantuan/jenis";
import { navItems } from "@/lib/nav/menu";
import { PERMISSIONS } from "@/lib/rbac";
import { ViraInputError } from "../errors";
import { serialize } from "../output";
import type { ViraToolContext } from "./types";

const counts = vi.hoisted(() => ({
  supplierType: 0,
  supplier: 0,
  supplierPending: 0,
  uom: 0,
  itemCategory: 0,
  item: 0,
  store: 0,
}));

vi.mock("@elorae/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@elorae/db")>();
  return {
    ...actual,
    prisma: {
      ...actual.prisma,
      supplierType: { count: vi.fn(async () => counts.supplierType) },
      supplier: {
        count: vi.fn(async (args?: { where?: { status?: string } }) =>
          args?.where?.status === "PENDING_APPROVAL" ? counts.supplierPending : counts.supplier,
        ),
      },
      uOM: { count: vi.fn(async () => counts.uom) },
      itemCategory: { count: vi.fn(async () => counts.itemCategory) },
      item: { count: vi.fn(async () => counts.item) },
      store: { count: vi.fn(async () => counts.store) },
    },
  };
});

import { __test, tools } from "./guide";

const getAppMenu = tools.find((t) => t.name === "get_app_menu")!;
const searchAppHelp = tools.find((t) => t.name === "search_app_help")!;
const getSetupProgress = tools.find((t) => t.name === "get_setup_progress")!;
const helpSchema = z.object(searchAppHelp.inputShape);

const baseUrl = "https://elorae.test";

function ctx(permissions: string[]): ViraToolContext {
  return { actor: { id: "u1", name: "Uji", permissions }, baseUrl };
}

function hrefsInMenu(groups: Array<{ children: Array<{ url: string }> }>): string[] {
  return groups.flatMap((g) => g.children.map((c) => c.url.replace(baseUrl, "")));
}

beforeEach(() => {
  Object.assign(counts, {
    supplierType: 2,
    supplier: 5,
    supplierPending: 1,
    uom: 3,
    itemCategory: 4,
    item: 10,
    store: 6,
  });
});

describe("mayOpenHelp", () => {
  const all = Object.values(PERMISSIONS);
  it("falls back to the nav entry when ROUTE_PERMISSIONS has no route", () => {
    expect(__test.mayOpenHelp([], "/backoffice/stores")).toBe(false);
    expect(__test.mayOpenHelp([PERMISSIONS.STORES_VIEW], "/backoffice/stores")).toBe(true);
  });
  it("lets everyone open a nav entry without a permission (Bantuan)", () => {
    expect(__test.mayOpenHelp([], "/backoffice/bantuan")).toBe(true);
  });
  it("fails closed for a route neither ROUTE_PERMISSIONS nor the menu maps", () => {
    expect(__test.mayOpenHelp(all, "/tidak-dipetakan/sama-sekali")).toBe(false);
  });
});

describe("get_app_menu permissions", () => {
  it("hides supplier entries without suppliers:view and shows them with it", async () => {
    const without = serialize(await getAppMenu.handler({}, ctx(["dashboard:view", "items:view"]))) as {
      groups: Array<{ children: Array<{ url: string }> }>;
    };
    expect(hrefsInMenu(without.groups)).not.toContain("/backoffice/suppliers");

    const withSup = serialize(
      await getAppMenu.handler({}, ctx(["dashboard:view", PERMISSIONS.SUPPLIERS_VIEW])),
    ) as { groups: Array<{ children: Array<{ url: string }> }> };
    expect(hrefsInMenu(withSup.groups)).toContain("/backoffice/suppliers");
  });

  it("admin has no hiddenItems; staff gets hiddenItems and hint without names", async () => {
    const admin = serialize(await getAppMenu.handler({}, ctx(["*"]))) as {
      groups: unknown[];
      hiddenItems?: boolean;
      hint?: string;
    };
    expect(admin.hiddenItems).toBeUndefined();
    expect(admin.hint).toBeUndefined();

    const staff = serialize(
      await getAppMenu.handler(
        {},
        ctx([
          "vira:use",
          "dashboard:view",
          "items:view",
          "inventory:view",
          "stores:view",
          "suppliers:view",
        ]),
      ),
    ) as { hiddenItems?: boolean; hint?: string };
    expect(staff.hiddenItems).toBe(true);
    expect(staff.hint).toBe(__test.HIDDEN_MENU_HINT);
    expect(JSON.stringify(staff)).not.toContain("hiddenCount");
  });
});

describe("search_app_help permissions + ranking", () => {
  it("returns nothing for /backoffice/suppliers without suppliers:view, and finds it with it", async () => {
    const denied = serialize(
      await searchAppHelp.handler(helpSchema.parse({ query: "tambah vendor" }), ctx(["items:view"])),
    ) as { entries: Array<{ url: string | null }>; hint?: string };
    expect(denied.entries.every((e) => e.url !== `${baseUrl}/backoffice/suppliers`)).toBe(true);

    const allowed = serialize(
      await searchAppHelp.handler(
        helpSchema.parse({ query: "tambah vendor" }),
        ctx([PERMISSIONS.SUPPLIERS_VIEW]),
      ),
    ) as { entries: Array<{ url: string | null }> };
    expect(allowed.entries.some((e) => e.url === `${baseUrl}/backoffice/suppliers`)).toBe(true);
  });

  it("ranks /backoffice/suppliers first for 'gimana cara nambah vendor baru'", async () => {
    const out = serialize(
      await searchAppHelp.handler(
        helpSchema.parse({ query: "gimana cara nambah vendor baru" }),
        ctx([PERMISSIONS.SUPPLIERS_VIEW, "*"]),
      ),
    ) as { entries: Array<{ url: string | null }> };
    expect(out.entries[0]?.url).toBe(`${baseUrl}/backoffice/suppliers`);
  });

  it("path /backoffice/stores/abc returns stores detail with url null", async () => {
    const out = serialize(
      await searchAppHelp.handler(
        helpSchema.parse({ path: "/backoffice/stores/abc" }),
        ctx([PERMISSIONS.STORES_VIEW, "*"]),
      ),
    ) as { entries: Array<{ url: string | null; title: string }> };
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]!.url).toBeNull();
    expect(out.entries[0]!.title.length).toBeGreaterThan(0);
    expect(out.entries[0]!.title.includes(".")).toBe(false);
  });

  it("throws INVALID_INPUT when neither query nor path", async () => {
    await expect(searchAppHelp.handler(helpSchema.parse({}), ctx(["*"]))).rejects.toBeInstanceOf(
      ViraInputError,
    );
  });

  it("staff searching 'jenis pemasok supplier type' gets hiddenMatch and never the types url", async () => {
    // Same view codes as EVAL-STAFF (no supplier_types:view).
    const staff = ctx([
      "vira:use",
      "dashboard:view",
      "items:view",
      "inventory:view",
      "stores:view",
      "suppliers:view",
    ]);
    const out = serialize(
      await searchAppHelp.handler(helpSchema.parse({ query: "jenis pemasok supplier type" }), staff),
    ) as {
      entries: Array<{ url: string | null; title: string; text: string }>;
      hiddenMatch?: boolean;
      hiddenMatches?: number;
      hint?: string;
    };
    expect(out.hiddenMatch).toBe(true);
    expect(out.hiddenMatches).toBeUndefined();
    expect(out.hint).toBe(__test.HIDDEN_HELP_HINT);
    expect(out.hint).toContain("Jangan bilang halaman itu tidak ada");
    const blob = JSON.stringify(out);
    expect(blob).not.toContain("/backoffice/suppliers/types");
    expect(out.entries.every((e) => e.url !== `${baseUrl}/backoffice/suppliers/types`)).toBe(true);
  });

  it("staff searching 'stok barang' does not set hiddenMatch", async () => {
    const staff = ctx([
      "vira:use",
      "dashboard:view",
      "items:view",
      "inventory:view",
      "stores:view",
      "suppliers:view",
    ]);
    const out = serialize(
      await searchAppHelp.handler(helpSchema.parse({ query: "stok barang" }), staff),
    ) as { hiddenMatch?: boolean; entries: unknown[] };
    expect(out.entries.length).toBeGreaterThan(0);
    expect(out.hiddenMatch).toBeUndefined();
  });
});

describe("i18n resolution", () => {
  it("every navItems labelKey resolves under navigation.*", () => {
    for (const item of navItems) {
      expect(__test.resolveNav(item.labelKey).includes(".")).toBe(false);
      if (item.section) expect(__test.resolveNav(item.section).includes(".")).toBe(false);
      for (const c of item.children ?? []) {
        expect(__test.resolveNav(c.labelKey).includes(".")).toBe(false);
      }
    }
  });

  it("every { kunci } in DAFTAR_BANTUAN resolves", () => {
    const teksList: Teks[] = DAFTAR_BANTUAN.flatMap((e) => [
      e.judul,
      ...sebagaiDaftar(e.isi),
      ...(e.kartu ?? []).flatMap((k) => [k.judul, ...sebagaiDaftar(k.isi)]),
    ]);
    for (const teks of teksList) {
      if (typeof teks === "string") continue;
      const resolved = __test.resolveTeks(teks);
      expect(resolved.length).toBeGreaterThan(0);
      expect(resolved).not.toBe(teks.kunci);
    }
  });
});

describe("get_setup_progress", () => {
  it("next follows needs: empty suppliers after types exist", async () => {
    counts.supplierType = 1;
    counts.supplier = 0;
    const out = serialize(
      await getSetupProgress.handler(
        {},
        ctx([
          PERMISSIONS.SUPPLIER_TYPES_VIEW,
          PERMISSIONS.SUPPLIERS_VIEW,
          PERMISSIONS.ITEMS_VIEW,
          PERMISSIONS.STORES_VIEW,
          PERMISSIONS.SETTINGS_UOM_VIEW,
        ]),
      ),
    ) as {
      steps: Array<{ key: string; count: number; pendingApproval?: number; optional?: boolean }>;
      next: { key: string } | null;
    };
    expect(out.steps.find((s) => s.key === "suppliers")?.pendingApproval).toBe(1);
    expect(out.steps.find((s) => s.key === "itemCategories")?.optional).toBe(true);
    expect(out.next?.key).toBe("suppliers");
  });

  it("hides entities the user may not view", async () => {
    const out = serialize(
      await getSetupProgress.handler({}, ctx([PERMISSIONS.STORES_VIEW, PERMISSIONS.ITEMS_VIEW])),
    ) as { steps: Array<{ key: string }> };
    const keys = out.steps.map((s) => s.key);
    expect(keys).not.toContain("supplierTypes");
    expect(keys).not.toContain("suppliers");
    expect(keys).not.toContain("uoms");
    expect(keys).toContain("stores");
    expect(keys).toContain("items");
  });

  it("next skips optional steps", async () => {
    counts.itemCategory = 0;
    counts.item = 0;
    counts.uom = 1;
    const out = serialize(
      await getSetupProgress.handler(
        {},
        ctx([PERMISSIONS.ITEMS_VIEW, PERMISSIONS.SETTINGS_UOM_VIEW, PERMISSIONS.STORES_VIEW]),
      ),
    ) as { next: { key: string } | null; steps: Array<{ key: string; optional?: boolean }> };
    expect(out.steps.find((s) => s.key === "itemCategories")?.optional).toBe(true);
    expect(out.next?.key).toBe("items");
  });

  it("a need the user cannot see blocks next", async () => {
    counts.uom = 5;
    counts.item = 0;
    // items:view but no settings_uom:view — uoms need is invisible → unfilled.
    const out = serialize(
      await getSetupProgress.handler({}, ctx([PERMISSIONS.ITEMS_VIEW, PERMISSIONS.STORES_VIEW])),
    ) as { next: { key: string } | null; steps: Array<{ key: string; needs: string[] }> };
    expect(out.steps.find((s) => s.key === "items")?.needs).toEqual(["uoms"]);
    expect(out.next).toBeNull();
  });
});
