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
const HIDDEN_HELP_HINT =
  "Halaman yang paling cocok dengan pertanyaan ini ada, tapi pengguna ini tidak punya akses. Katakan bahwa ia tidak punya akses ke halaman itu dan perlu minta ke admin. Jangan bilang halaman itu tidak ada.";
const HIDDEN_MENU_HINT =
  "Sebagian menu tidak ditampilkan karena izin Anda. Jika menu yang dicari tidak ada, minta akses ke admin.";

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

/** Longest nav href that is `path` or a parent of it; undefined when no nav entry covers it. */
function navEntryFor(path: string): { permission?: string | readonly string[] } | undefined {
  let best: { href: string; permission?: string | readonly string[] } | undefined;
  for (const item of navItems) {
    for (const e of [item, ...(item.children ?? [])]) {
      const covers = path === e.href || path.startsWith(`${e.href}/`);
      if (covers && (!best || e.href.length > best.href.length)) best = e;
    }
  }
  return best;
}

/**
 * ROUTE_PERMISSIONS first, then the side-menu entry that covers the route.
 * A route neither one maps is self-gated by its page, so it fails closed.
 */
function mayOpenHelp(permissions: string[], rute: string): boolean {
  const path = concretePath(rute);
  const required = getRequiredPermission(path);
  if (required !== null) return hasPermission(permissions, required);
  const nav = navEntryFor(path);
  return nav !== undefined && bolehAnak(permissions, nav.permission);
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

/** Whole-word match so "nambah" does not hit inside "menambah". */
function hasForm(haystack: string, form: string): boolean {
  if (!form) return false;
  const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(haystack);
}

/** How many query words (or a synonym) appear as whole words in the title. */
function titleWordHits(title: string, words: string[]): number {
  let n = 0;
  for (const w of words) {
    if (expandWord(w).some((form) => hasForm(title, form))) n += 1;
  }
  return n;
}

function scoreEntry(title: string, body: string, words: string[], rute: string): number {
  let score = 0;
  for (const w of words) {
    // One hit per query word (synonym forms are alternatives, not additive).
    if (expandWord(w).some((form) => hasForm(title, form))) score += 3;
    if (expandWord(w).some((form) => hasForm(body, form))) score += 1;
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
  let anyHidden = false;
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

    if (item.children?.length && childSrc.length < item.children.length) anyHidden = true;
    if (!item.children?.length && !bolehAnak(perms, item.permission)) anyHidden = true;

    if (childSrc.length === 0) {
      if (item.children?.length || item.permission) anyHidden = true;
      continue;
    }
    if (item.children?.length) {
      // Same gate as BackofficeShell.terizinkan for groups with children.
      if (item.permission && hasPermission(perms, item.permission)) {
        // ok
      } else if (!childSrc.some((c) => c.permission !== undefined && bolehAnak(perms, c.permission))) {
        anyHidden = true;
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

  if (anyHidden) {
    return { groups, hiddenItems: true as const, hint: HIDDEN_MENU_HINT };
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
  /** When true, next skips this step even if count is 0. */
  optional?: boolean;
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
    // Only ACTIVE suppliers can be used on a PO; pending ones are reported separately.
    count: () => prisma.supplier.count({ where: { status: "ACTIVE" } }),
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
  // Nothing in this list requires categories (Item.categoryId is optional).
  {
    key: "itemCategories",
    labelKey: "navigation.navItemsCategory",
    href: "/backoffice/items/categories",
    view: PERMISSIONS.ITEMS_VIEW,
    needs: [],
    optional: true,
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
  // Counts for every step (including hidden) so needs can be checked honestly.
  const allCounts = new Map<string, number>();
  for (const s of SETUP_STEPS) allCounts.set(s.key, await s.count());

  const steps = [];
  for (const s of SETUP_STEPS) {
    if (!hasPermission(perms, s.view)) continue;
    const count = allCounts.get(s.key) ?? 0;
    const step: {
      key: string;
      label: string;
      count: number;
      url: string;
      needs: string[];
      optional?: boolean;
      pendingApproval?: number;
    } = {
      key: s.key,
      label: resolveIdKey(s.labelKey),
      count,
      url: recordUrl(ctx.baseUrl, s.href),
      needs: s.needs,
    };
    if (s.optional) step.optional = true;
    if (s.pendingApproval) step.pendingApproval = await s.pendingApproval();
    steps.push(step);
  }

  const needFilled = (needKey: string): boolean => {
    const dep = SETUP_STEPS.find((d) => d.key === needKey);
    if (!dep) return false;
    // A need the actor cannot view counts as unfilled.
    if (!hasPermission(perms, dep.view)) return false;
    return (allCounts.get(needKey) ?? 0) > 0;
  };

  const next =
    steps.find(
      (s) => !s.optional && s.count === 0 && s.needs.every((n) => needFilled(n)),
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
      if (!found) return { entries: [], total: 0, hint: NO_HELP_HINT };
      if (!mayOpenHelp(ctx.actor.permissions, found.rute)) {
        return { entries: [], total: 0, hiddenMatch: true as const, hint: HIDDEN_HELP_HINT };
      }
      return { entries: [mapEntry(found)], total: 1 };
    }

    const words = queryWords(input.query!);
    if (words.length === 0) {
      return { entries: [], total: 0, hint: NO_HELP_HINT };
    }

    const scored = DAFTAR_BANTUAN.map((e) => {
      const title = resolveTeks(e.judul);
      const body = entryText(e);
      return { e, title, score: scoreEntry(title, body, words, e.rute) };
    })
      .filter((x) => x.score > 0)
      // Tie-break: prefer shallower list routes over /new or detail paths.
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.e.rute.split("/").length - b.e.rute.split("/").length ||
          a.e.rute.length - b.e.rute.length,
      );

    const open = scored.filter((x) => mayOpenHelp(ctx.actor.permissions, x.e.rute));
    const hidden = scored.filter((x) => !mayOpenHelp(ctx.actor.permissions, x.e.rute));
    const returned = open.slice(0, input.limit);
    const entries = returned.map((x) => mapEntry(x.e));
    // Flag when the best hidden title has more query-word hits than the best returned open title.
    const bestOpenTitleHits =
      returned.length === 0 ? -1 : Math.max(...returned.map((x) => titleWordHits(x.title, words)));
    const bestHiddenTitleHits =
      hidden.length === 0 ? -1 : Math.max(...hidden.map((h) => titleWordHits(h.title, words)));
    const hiddenMatch = bestHiddenTitleHits > bestOpenTitleHits;

    if (entries.length === 0) {
      if (hiddenMatch) {
        return { entries: [], total: 0, hiddenMatch: true as const, hint: HIDDEN_HELP_HINT };
      }
      return { entries: [], total: 0, hint: NO_HELP_HINT };
    }
    if (hiddenMatch) {
      return { entries, total: open.length, hiddenMatch: true as const, hint: HIDDEN_HELP_HINT };
    }
    return { entries, total: open.length };
  },
});

const getSetupProgress = defineTool({
  name: "get_setup_progress",
  title: "Setup progress",
  description:
    "Counts master-data rows a new company should fill (supplier types → suppliers → UOM → categories → items → stores), in dependency order, only for entities this user may view. next is the first non-optional empty step whose needs are filled (a need the user cannot view counts as unfilled).",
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
  mayOpenHelp,
  SETUP_STEPS,
  NO_HELP_HINT,
  HIDDEN_HELP_HINT,
  HIDDEN_MENU_HINT,
  TEXT_MAX,
};
