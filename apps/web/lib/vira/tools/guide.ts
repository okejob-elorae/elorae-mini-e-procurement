/**
 * Read-only VIRA tools that point new users at existing menu + Bantuan content.
 * Wired from tools/index.ts MODULES.
 */
import { z } from "zod";
import { prisma } from "@elorae/db";
import idMessages from "@/lib/i18n/messages/id.json";
import { DAFTAR_BANTUAN } from "@/lib/bantuan/daftar";
import {
  BAGIAN_HP,
  bisaDibuka,
  cariEntri,
  sebagaiDaftar,
  untukHp,
  type BagianBantuan,
  type EntriBantuan,
  type Teks,
} from "@/lib/bantuan/jenis";
import { bolehAnak, navItems } from "@/lib/nav/menu";
import { getRequiredPermission, hasPermission, PERMISSIONS } from "@/lib/rbac";
import { ViraInputError } from "../errors";
import { recordUrl } from "../output";
import { defineTool, type ParityCase, type ViraTool, type ViraToolContext } from "./types";

const TEXT_MAX = 1500;
const NO_HELP_HINT =
  "Tidak ada penjelasan untuk itu di Bantuan. Jangan menebak nama menu; tawarkan get_app_menu.";

/** Query word expansions kept in one place (search_app_help). */
const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  vendor: ["pemasok"],
  supplier: ["pemasok"],
  barang: ["item"],
  produk: ["item"],
  toko: ["store"],
};

const STOPWORDS = new Set([
  "cara",
  "gimana",
  "bagaimana",
  "di",
  "mana",
  "menu",
  "yang",
  "apa",
  "saya",
  "aku",
  "mau",
  "buat",
  "untuk",
  "bisa",
  "ada",
]);

/** Same alias map as BantuanClient for office group titles. */
const BAGIAN_NAV_ALIAS: Partial<Record<BagianBantuan, string>> = {
  navGroupMasterData: "navGroupMasterDataKalimat",
  navGroupFieldTeam: "navGroupFieldTeamKalimat",
  navGroupArchive: "navGroupArchiveKalimat",
};

/** Resolve a dotted id.json path; throws if missing (tests must not leak raw keys). */
export function resolveIdKey(dotted: string): string {
  let node: unknown = idMessages;
  for (const segment of dotted.split(".")) {
    if (!node || typeof node !== "object") throw new Error(`missing i18n key: ${dotted}`);
    node = (node as Record<string, unknown>)[segment];
  }
  if (typeof node !== "string") throw new Error(`missing i18n key: ${dotted}`);
  return node;
}

function resolveNav(labelKey: string): string {
  return resolveIdKey(`navigation.${labelKey}`);
}

function resolveTeks(teks: Teks): string {
  return typeof teks === "string" ? teks : resolveIdKey(teks.kunci);
}

function resolveBagian(bagian: BagianBantuan): string {
  if ((BAGIAN_HP as readonly string[]).includes(bagian)) {
    return resolveIdKey(`bantuan.bagian.${bagian}`);
  }
  return resolveNav(BAGIAN_NAV_ALIAS[bagian] ?? bagian);
}

/** Fill dynamic Next segments so getRequiredPermission can prefix-match. */
function concretePath(rute: string): string {
  return rute.replace(/\[(?:\.\.\.)?\w+\]/g, "x");
}

function mayOpenHelp(permissions: string[], rute: string): boolean {
  const required = getRequiredPermission(concretePath(rute));
  return required === null || hasPermission(permissions, required);
}

function entryText(e: EntriBantuan): string {
  const parts = [
    ...sebagaiDaftar(e.isi).map(resolveTeks),
    ...(e.kartu ?? []).flatMap((k) => {
      const judul = resolveTeks(k.judul);
      return sebagaiDaftar(k.isi).map((p) => `${judul}: ${resolveTeks(p)}`);
    }),
  ];
  return parts.join("\n");
}

function truncateText(text: string): { text: string; truncated: boolean } {
  if (text.length <= TEXT_MAX) return { text, truncated: false };
  return { text: text.slice(0, TEXT_MAX), truncated: true };
}

function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0 && !STOPWORDS.has(w));
}

function expandWord(word: string): string[] {
  return [word, ...(SYNONYMS[word] ?? [])];
}

function scoreEntry(title: string, body: string, words: string[], rute: string): number {
  const t = title.toLowerCase();
  const b = body.toLowerCase();
  let score = 0;
  for (const w of words) {
    // One hit per query word (synonym forms are alternatives, not additive).
    if (expandWord(w).some((form) => t.includes(form))) score += 3;
    if (expandWord(w).some((form) => b.includes(form))) score += 1;
  }
  // Menu list pages beat nested /new help that only shares a word like "vendor"/"baru".
  if (MENU_HREFS.has(rute)) score += 5;
  return score;
}

const MENU_HREFS = new Set(
  navItems.flatMap((i) => [i.href, ...(i.children ?? []).map((c) => c.href)]),
);

function buildMenuGroups(ctx: ViraToolContext) {
  const perms = ctx.actor.permissions;
  const groups: Array<{
    section: string;
    label: string;
    url: string;
    children: Array<{ label: string; url: string; hasHelp: boolean }>;
  }> = [];

  for (const item of navItems) {
    const childSrc = item.children?.length
      ? item.children.filter((c) => bolehAnak(perms, c.permission))
      : bolehAnak(perms, item.permission)
        ? [{ labelKey: item.labelKey, href: item.href, permission: item.permission }]
        : [];

    if (childSrc.length === 0) continue;
    if (item.children?.length) {
      // Same gate as BackofficeShell.terizinkan for groups with children.
      if (item.permission && hasPermission(perms, item.permission)) {
        // ok
      } else if (!childSrc.some((c) => c.permission !== undefined && bolehAnak(perms, c.permission))) {
        continue;
      }
    }

    groups.push({
      section: item.section ? resolveNav(item.section) : "",
      label: resolveNav(item.labelKey),
      url: recordUrl(ctx.baseUrl, item.href),
      children: childSrc.map((c) => ({
        label: resolveNav(c.labelKey),
        url: recordUrl(ctx.baseUrl, c.href),
        hasHelp: cariEntri(c.href, DAFTAR_BANTUAN) !== null,
      })),
    });
  }
  return { groups };
}

type SetupStepDef = {
  key: string;
  /** navigation.* or other dotted id.json key for the label. */
  labelKey: string;
  href: string;
  view: string;
  needs: string[];
  count: () => Promise<number>;
  pendingApproval?: () => Promise<number>;
};

/**
 * Master-data order for a new company. needs[] = foreign keys / zod requireds.
 * No Warehouse master table exists (MAIN is built-in) — omitted on purpose.
 */
const SETUP_STEPS: SetupStepDef[] = [
  // Supplier.typeId required (supplierSchema + FK Restrict).
  {
    key: "supplierTypes",
    labelKey: "navigation.supplierType",
    href: "/backoffice/suppliers/types",
    view: PERMISSIONS.SUPPLIER_TYPES_VIEW,
    needs: [],
    count: () => prisma.supplierType.count(),
  },
  // PO/GRN need a supplier; typeId required at create.
  {
    key: "suppliers",
    labelKey: "navigation.masterSuppliers",
    href: "/backoffice/suppliers",
    view: PERMISSIONS.SUPPLIERS_VIEW,
    needs: ["supplierTypes"],
    count: () => prisma.supplier.count(),
    pendingApproval: () => prisma.supplier.count({ where: { status: "PENDING_APPROVAL" } }),
  },
  // Item.uomId required on create (mutations refuse empty uomId).
  {
    key: "uoms",
    labelKey: "uom.pageTitle",
    href: "/backoffice/settings/uom",
    view: PERMISSIONS.SETTINGS_UOM_VIEW,
    needs: [],
    count: () => prisma.uOM.count(),
  },
  // Optional on Item; used for SPG commission category + assortment.
  {
    key: "itemCategories",
    labelKey: "navigation.navItemsCategory",
    href: "/backoffice/items/categories",
    view: PERMISSIONS.ITEMS_VIEW,
    needs: [],
    count: () => prisma.itemCategory.count(),
  },
  // PO lines and field-sales lines both require catalog items.
  {
    key: "items",
    labelKey: "navigation.navItemsAll",
    href: "/backoffice/items",
    view: PERMISSIONS.ITEMS_VIEW,
    needs: ["uoms"],
    count: () => prisma.item.count(),
  },
  // Field-sales / konsi / putus orders need a Store row.
  {
    key: "stores",
    labelKey: "navigation.masterStores",
    href: "/backoffice/stores",
    view: PERMISSIONS.STORES_VIEW,
    needs: [],
    count: () => prisma.store.count(),
  },
];

async function buildSetupProgress(ctx: ViraToolContext) {
  const perms = ctx.actor.permissions;
  const visible = SETUP_STEPS.filter((s) => hasPermission(perms, s.view));
  const steps = [];
  for (const s of visible) {
    const count = await s.count();
    const step: {
      key: string;
      label: string;
      count: number;
      url: string;
      needs: string[];
      pendingApproval?: number;
    } = {
      key: s.key,
      label: resolveIdKey(s.labelKey),
      count,
      url: recordUrl(ctx.baseUrl, s.href),
      needs: s.needs.filter((n) => visible.some((v) => v.key === n)),
    };
    if (s.pendingApproval) step.pendingApproval = await s.pendingApproval();
    steps.push(step);
  }
  const byKey = new Map(steps.map((s) => [s.key, s]));
  const next =
    steps.find(
      (s) => s.count === 0 && s.needs.every((n) => (byKey.get(n)?.count ?? 0) > 0),
    ) ?? null;
  return { steps, next };
}

const getAppMenu = defineTool({
  name: "get_app_menu",
  title: "App menu map",
  description:
    "Returns the back-office side menu this user may see (resolved Indonesian labels and urls), with hasHelp when Bantuan has an entry. Use when the user asks where a page is. Does not invent menu names.",
  gate: { kind: "anyValidToken" },
  inputShape: {},
  handler: async (_input, ctx) => buildMenuGroups(ctx),
});

const searchAppHelp = defineTool({
  name: "search_app_help",
  title: "Search Bantuan",
  description:
    "Searches existing Bantuan entries (or looks up one page path). Returns resolved text from id.json / daftar Bantuan only — never invents help. Prefer this for 'how do I…' questions.",
  gate: { kind: "anyValidToken" },
  inputShape: {
    query: z.string().trim().min(1).max(200).optional().describe("Free-text question in Indonesian."),
    path: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("Back-office or PWA path, e.g. /backoffice/stores/abc."),
    limit: z.number().int().min(1).max(5).default(3).describe("Max entries for a query search (1–5)."),
  },
  handler: async (input, ctx) => {
    if (!input.query && !input.path) {
      throw new ViraInputError("Provide query and/or path");
    }

    const mapEntry = (e: EntriBantuan) => {
      const { text, truncated } = truncateText(entryText(e));
      return {
        title: resolveTeks(e.judul),
        group: resolveBagian(e.bagian),
        area: untukHp(e) ? ("hp" as const) : ("kantor" as const),
        url: bisaDibuka(e.rute) ? recordUrl(ctx.baseUrl, e.rute) : null,
        text,
        truncated,
      };
    };

    if (input.path) {
      const found = cariEntri(input.path, DAFTAR_BANTUAN);
      if (!found || !mayOpenHelp(ctx.actor.permissions, found.rute)) {
        return { entries: [], total: 0, hint: NO_HELP_HINT };
      }
      const entry = mapEntry(found);
      return { entries: [entry], total: 1 };
    }

    const words = queryWords(input.query!);
    if (words.length === 0) {
      return { entries: [], total: 0, hint: NO_HELP_HINT };
    }

    const scored = DAFTAR_BANTUAN.filter((e) => mayOpenHelp(ctx.actor.permissions, e.rute))
      .map((e) => {
        const title = resolveTeks(e.judul);
        const body = entryText(e);
        return { e, score: scoreEntry(title, body, words, e.rute) };
      })
      .filter((x) => x.score > 0)
      // Tie-break: prefer shallower list routes over /new or detail paths.
      .sort((a, b) => b.score - a.score || a.e.rute.split("/").length - b.e.rute.split("/").length || a.e.rute.length - b.e.rute.length);

    const total = scored.length;
    const entries = scored.slice(0, input.limit).map((x) => mapEntry(x.e));
    if (entries.length === 0) return { entries: [], total: 0, hint: NO_HELP_HINT };
    return { entries, total };
  },
});

const getSetupProgress = defineTool({
  name: "get_setup_progress",
  title: "Setup progress",
  description:
    "Counts master-data rows a new company should fill (supplier types → suppliers → UOM → categories → items → stores), in dependency order, only for entities this user may view. next is the first empty step whose needs are already filled.",
  gate: { kind: "anyValidToken" },
  inputShape: {},
  handler: async (_input, ctx) => buildSetupProgress(ctx),
});

export const tools: ViraTool[] = [getAppMenu, searchAppHelp, getSetupProgress];

/** Filters come from the same menu.ts and rbac.ts the UI uses. */
export const parityCases: ParityCase[] = [];

/** Exported for unit tests. */
export const __test = {
  resolveTeks,
  resolveNav,
  queryWords,
  scoreEntry,
  SETUP_STEPS,
  NO_HELP_HINT,
  TEXT_MAX,
};
