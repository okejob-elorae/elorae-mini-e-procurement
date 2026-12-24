# Elorae ERP

An ERP for textile and garment manufacturing, covering three domains: **procurement and production** (suppliers, purchase orders, goods receipt, inventory, work orders, vendor returns, supplier payments), **field sales** (field-sales orders putus/konsi, canvassing van sales, SPG store sales, store stocktakes, konsi sell-through reports, field returns — with a PWA for the people in the field), and **finance** (AR ledger, payment recording, collections, store settlement, general ledger and faktur pajak). Plus settings: UOM, tax, document numbering, RBAC.

## Features

- **Authentication** — NextAuth.js v5 (credentials, Prisma adapter, JWT sessions). Optional `AUTH_SECRET` (falls back to `NEXTAUTH_SECRET`).
- **Authorization** — Dynamic RBAC from the database (`RoleDefinition`, `Permission`, `RolePermission`). Route-to-permission checks in `proxy.ts` (edge gate) via `lib/rbac.ts`.
- **Supplier management** — CRUD, supplier **types** (e.g. fabric, accessories), AES-256 encrypted bank details, PIN-gated viewing with audit logging. Payment terms in days (0–365, blank = none) on the supplier form, detail and list — a default that new purchase orders inherit (see below), also kept on suppliers created offline, and held to the same 0–365 rule on an offline supplier update. `PUT /api/suppliers/[id]` sets them through the same supplier update validation.
- **Procurement & inventory** — Purchase orders, GRN, stock movements, adjustments, stock card, rejected goods; items and categories — the Master Produk list defaults to the variant list: each product's variants sit under a collapsible product row carrying that product's total stock, with the variant's own stock on each row, paged by product and searchable by variant SKU and barcode, and keeps the per-product view (with BOM and delete) behind a toggle; the item form keeps gaps in a product's Warna × Ukuran grid (an Include checkbox per combination, so a product that does not come in every combination saves back unchanged); UOM. Plus a Master Produk Excel import (`/backoffice/items/import`) that creates fabrics, accessories and finished goods from a template with live master data dropdowns — every error shown before anything is written, then one item at a time, so a failed item does not undo the others — Jubelio creation opt-in, and a per-item "Create in Jubelio" button for ERP items that never reached Jubelio, enabled once the item's category is mapped to a Jubelio category. The GRN form also has a fabric roll Excel import: it fills the form's fabric lines from an Elorae template (one row per roll: SKU, variant, length, optional roll number and note), shows every error before applying anything, and posts nothing until **Create GRN**. It does not read a supplier's own packing-list layout, convert units, or cover non-fabric lines, and receiving more than ordered is only a warning, and the GRN may need owner approval when it exceeds the item's over-receive tolerance, as before.
- **PO payment terms & derived due date** — A purchase order snapshots its supplier's payment terms at creation (pre-filled on the PO form when the supplier is picked, editable per PO); editing the supplier later never changes an existing PO. While a PO has terms its payment due date is derived and read-only: the WIB day of its first goods receipt that was not owner-declined, plus the terms — empty until goods arrive, unmoved by later receipts, and recalculated if that receipt is declined. The PO detail shows the date with the GRN it counts from, and purchasing can correct the terms from there on any PO that is neither cancelled nor paid, closed ones included (PIN past draft, logged in the PO's status history). A PO with blank terms keeps a hand-entered due date, which can be cleared again. A daily payment reminder at 08:30 WIB sends a bell notification to everyone holding `purchase_orders:edit` as an unpaid PO approaches, reaches and passes its payment due date (derived or hand-entered; draft and cancelled POs excluded, closed ones included), at day thresholds configured under **Settings → Purchasing** (default 7 and 1 days before, the due day, and 7 days after); a PO gets at most one reminder per run, for the highest threshold it has newly crossed (a lower threshold it skipped past never fires later), and moving a PO's due date re-arms its reminders for the new date. Does **not** cover: retracting a reminder once the PO is paid or its due date moves (the bell rows stay); a reminder addressed to one person, such as the PO's creator — it goes to every `purchase_orders:edit` holder; a backfill of existing POs or suppliers (they start with blank terms); a due date per GRN (a PO keeps one due date and one paid mark); GRNs raised without a PO. The `PO_OVERDUE` notification from the 09:00 `check-overdue` job is a separate feature about a PO's delivery ETA, not its payment.
- **Production** — Work orders, material issues, FG receipts, reconciliation, related flows (e.g. nota register). The work order form (create and edit) shows, beside each per-size ratio row, that variant's **main-warehouse** finished-good stock as available (on hand minus reserved) and on hand; available turns red at zero or below. Main warehouse only — store and van stock are not counted — and the ratio rows exist only for a finished good with 2+ variants. The figures load once when the finished good is picked and are not refreshed while ratios are typed; a failed load shows "Stock unavailable" and leaves the ratio inputs usable. The work order detail page has an **Export Excel** action (hidden on cancelled orders) that downloads one workbook: a colour × size matrix that sums to the planned quantity, an SKU list, and the work order's own material plan with issued and returned quantity. A generic work order (no colour/size breakdown) exports only its header lines and the material plan — no matrix and no SKU sheet. It uses Elorae's default layout, not a vendor-specific format, exports one work order at a time, and reads materials from the work order's own snapshot rather than the current BOM.
- **Returns & payables** — Vendor returns, supplier payments.
- **Marketplace returns** — Returns that apps/api ingests from Jubelio land as `PENDING` at `/backoffice/returns` (`sales_returns:view`), where a `sales_returns:decide` holder accepts or rejects each line. A new `PENDING` return rings the bell of every `sales_returns:decide` holder within about 5 minutes, once, linking to the return. Only returns created after the bell sweep first ran are announced — that first run records the starting point and announces nothing. A notification is not retracted or marked read once the return is decided, and it never carries the buyer's name.
- **Field sales** — Field-sales orders on PUTUS (sold outright, stock leaves at delivery, raises a `Receivable`) or KONSI (consignment, stock reserved at approve and transferred to a per-store `StoreStock` ledger when each delivery shipment completes, no receivable until the store's sell-through is invoiced) terms; canvassing van sales and van reconciliation; SPG in-store sales (each SPG account works at one store, assigned on the backoffice account form); store stocktakes; konsi sell-through reports (what a KONSI store sold per counting period, from its closing full count, with POS-vs-count gaps held for resolution; approving a report invoices the period — receivable, faktur, revenue/COGS/shrinkage/surplus journals and a printable nota tagihan — or, for a store's first report only, records it as a no-invoice baseline; the store's latest approved report can be voided — receivable voided, faktur cancelled, journals reversed on the void date — and a corrected one created from the same count); a monthly count schedule for active KONSI stores with a sell-through method (a daily sweep opens a DRAFT count for the month, at most once per store and month, and alerts when it is overdue; the count is full only if every line is counted, approving a full count creates the store's report automatically, and an approved partial count creates none); per-store assortment and konsi suggestions; an admin push that sends stock to a KONSI store from its detail page as an approved konsi order, delivered like any other. All of it is per-variant. The PWA (`/pwa/*`) is the field surface — orders, van, SPG, stores, collections, notifications — and works offline.
- **SPG commission** — A flat whole-rupiah amount per piece for each item category ("jenis"), set at Settings → SPG Commission (`/backoffice/settings/spg-commission`, `spg_commission:manage`): a rate is effective from a WIB month until a later rate for the same category takes over, and can be set only for the current month or later, so editing a rate never changes a past month; an inactive category's rates are read-only but still apply. The monthly recap (`/backoffice/spg-commission`, `spg_sales:view`) shows one row per SPG — stores, confirmed pieces, earned, reversed and net — with a per-category breakdown and a warning naming the pieces that earned nothing for want of a category or a rate, and exports the month as CSV (the per-SPG summary, UTF-8 with a BOM so Excel reads non-ASCII names, and any name opening with `=`, `+`, `-`, `@`, a tab or a carriage return prefixed with `'` so it opens as text, never as a formula) or XLSX (that summary plus one row per commission event: report, SPG, category, earned or reversed). Only SPG POS sales confirmed by an approved konsi sell-through report earn: each report line confirms the smaller of its billed and POS-sold quantities, split across the SPGs who sold it in proportion to their POS quantity; the report earns in the WIB month it was approved, at that month's rate, and voiding it books the exact negative in the WIB month of the void, so an SPG's month can go negative and a later void never rewrites a closed month. Baseline reports and sales at PUTUS stores earn nothing. Commission amounts are never stored — the recap is recomputed from the reports on every read, which is also why an item's category is read live (see `docs/FOLLOWUPS.md`); the per-SPG split weights are snapshotted at approval, so a ledger row landing later cannot shift a closed month's split (reports approved before the snapshot existed are still split live). Does **not** cover: paying commission or payroll (payroll runs outside Elorae from the export), approving or locking a month's recap, cash reconciliation (the store's cashier takes the money; an SPG POS entry records only who sold what), or POS returns, which do not exist — voiding a sell-through report is the only reversal.
- **Field returns** — Returns raised from the field (with nota photo and transport) or by an admin, listed in a register searchable by store or document number and filterable by status (including all-but-cancelled) and credit state, each row stamped with its WIB raise date and time; warehouse receiving with a per-line sellable/rejected split, mismatch resolution naming who bears the variance, then approval that restores stock. Approval never blocks on price: a retur whose every line is priced approves VALUED and its value is frozen; one approved with a line nobody could price stays at valuation PENDING, and its still-unpriced lines can be priced from the detail page until the last one values the retur — a line that already holds a value stays final. Zero is a valid count on every line, including all-zero. A line must name the stock bucket the units sit in: a variant whose own stock row exists (or, on an item with no pooled stock row, any declared variant), or the sizeless key on a simple item or one whose stock is pooled — so a pooled-stock item is returned sizeless (the PWA picker reads its own price-free catalog, discontinued items included, and offers exactly that set). A received count can be corrected until approval, with a required reason; a retur can be cancelled only before it is received, and moves no stock when it is. The raising salesman is notified when the warehouse count disagrees. An approved retur cannot be reversed.
- **AR ledger & payment recording** — Piutang ledger (`/backoffice/finance/piutang`) with one `Receivable` per field-sales (putus) nota tagihan or konsi sell-through report invoiced above zero, and a six-bucket aging view (current through 120+ days); payment recording (`/backoffice/finance/payments`) with multi-receivable allocation, proof upload, and void with a reversing GL entry (refused for a component of an approved store settlement) — the ledger carries six `PaymentMethod` values (cash, transfer, retur-offset, program-deduction, admin-fee, rounding-adjustment), of which manual recording deliberately offers only cash and transfer, the other four being posted by the retur-offset sheet, by store settlement approval and by the receivable page's write-off notice; four auto-journals (delivery revenue/COGS, payment receipt/void) posted best-effort with a manual retry — a payment receipt credits AR only for allocations whose invoice's own revenue journal stands, so a payment against backfilled receivables posts no receipt at all (by design, noted on the payment's page) or a partial one marked `sebagian` in its description, a payment against an invoice whose revenue journal is still pending waits for it, and a void reverses exactly the receipt that posted — plus the konsi sell-through revenue/COGS/shrinkage/surplus journals and their void reversals, retried from the report's own page. Credit limit per store with an approve-time live check and a reason-logged override — a putus order is checked on the store's exposure plus its own total, a konsi order (a salesman's or an admin push) on the exposure alone, since consigned goods are owed only once a sell-through report invoices them. Daily overdue sweep raising an admin notification per receivable at its highest newly-crossed threshold. Retur-offset payment settles a receivable with an approved retur's frozen value, released back if the payment is voided. A sub-rupiah residue (an outstanding strictly between 0 and Rp 1, which the exact-zero `PAID` rule otherwise leaves at `PARTIAL`) is written off from the receivable's detail page as a rounding-adjustment payment for exactly that residue, journaled `DR ROUNDING_EXPENSE / CR AR` and voidable like any payment; it is refused while a collection submission or store settlement is pending against the receivable. Does **not** cover: giro/cek payment or its clearing state, a write-off of anything a rupiah or more, such as bad debt (the `WRITTEN_OFF` status exists in the schema and every writer respects it as terminal, but no writer *sets* it — it is reachable only by hand SQL; the rounding adjustment closes a residue as a payment, not through this status), a bulk write-off across receivables, unapplied credit / on-account balances, a credit note or date correction for a konsi sell-through invoice (a wrong one is voided whole and recreated; a konsi transfer is still a stock move, not a sale — konsi AR starts only at sell-through invoicing), or historical GL backfill (pre-existing deliveries got a `Receivable` row but no revenue/COGS journal).
- **Collections** — `Receivable.collectorId` assignment (single or per store in bulk, with a PWA push telling the collector what was newly assigned), a PWA submission queue (a receivable reassigned away shows a "no longer assigned to you" card rather than a 404) where a collector files a `PENDING` claim (which moves no money and is deliberately ignored by credit exposure), and a backoffice verification queue at `/backoffice/finance/collections` (in the Finance nav); money moves only at verify, through the same `recordPayment` writer.
- **Store settlement (pelunasan)** — A salesman files a settlement at the counter from the PWA (`/pwa/pelunasan/[storeId]`, reached from the Amplop Digital store card): the invoices being settled — putus notas tagihan, or at a konsi store its invoiced sell-through reports, which settle the same way — the deductions the store negotiated (retur credit, trade-program allowance, a percentage admin fee charged on the netted base), and the cash actually handed over. Finance works the queue at `/backoffice/finance/pelunasan`, where a per-settlement checklist re-runs every writer guard read-only before Approve is enabled; approval posts one payment per non-zero component against the settlement's own invoices oldest-due-first, decrements AR through `recordPayment`, and posts a receipt journal per payment, and once those journals are posted tells the salesman it was approved (a best-effort PWA push), while reject closes the document with a reason and pushes a notification to the salesman — refused (`COMPONENTS_POSTED`) once any component payment of a half-run approval is posted, so finance resumes the approval or voids those components first. A component payment of an APPROVED settlement cannot be voided on its own (`SETTLEMENT_COMPONENT`, naming the settlement). Filing runs on `settlements:submit`, approving on `collections:manage`. The paper receipt is the **BKM** (Bukti Kas Masuk, whose number IS the settlement's `docNo`): an HTML builder printed from two entry points — the salesman's PWA view at `/pwa/bkm/[settlementId]`, reached from the filing success screen, and a Print BKM button on the finance approval detail. Both are load-bearing, because `pwaAccessGuard` redirects any wildcard holder off `/pwa` and an ADMIN therefore can never open the PWA one. Does **not** cover: a PWA list or history surface for settlements — the BKM is reachable only from the success screen that just filed it or by knowing its URL, so a closed tab loses the id and a salesman cannot navigate back to a BKM he filed yesterday; editing or resubmitting a rejected settlement; taking an approved settlement back apart (there is no unapprove, and its components cannot be voided one by one); or a store handing over more than expected — an over-tender is refused at approval and no override can clear it, because there is no unapplied-credit concept in the AR ledger.
- **General ledger & faktur pajak** — Chart of accounts, account mapping, journals, cash-flow sections and finance reports; marketplace settlements, whose journal posts only once the GL cutover is set and every settlement line is matched to a sales order whose revenue journal stands (only a zero-value order whose settlement line also carries no income or fees is exempt; an order the sales sweep does not journal yet, because it has not shipped, blocks) — a settlement straddling the cutover never posts and needs a manual journal. Faktur pajak tracking (`/backoffice/finance/faktur-pajak`) with NPWP/PPN snapshotted at creation (never a live lookup), a "Sent to Store" state, and a terminal "Cancelled" state set when its konsi sell-through report is voided.
- **General ledger & faktur pajak** — Chart of accounts, account mapping, journals, cash-flow sections and finance reports; marketplace settlements. Faktur pajak tracking (`/backoffice/finance/faktur-pajak`) with NPWP/PPN snapshotted at creation (never a live lookup), a "Sent to Store" state, and a terminal "Cancelled" state set when its konsi sell-through report is voided.
- **Operations** — Audit trail, HPP report, dashboard.
- **Internationalization** — `next-intl` with messages under `lib/i18n/messages/`.
- **Offline-first** — Dexie (IndexedDB), pending-operation queue, sync via `POST /api/sync` when online.
- **PWA** — **Serwist** (`@serwist/next`, source `app/pwa/sw.ts`) generates the service worker, and it only exists in a **production build** — a 404 on `sw.js` in dev is expected. Never commit a generated `public/**/sw.js` or `workbox-*.js`; it poisons the precache manifest and kills SW install. The same worker shows FCM pushes for the PWA (`push`/`notificationclick`); a PWA user turns push on from Kabar (`/pwa/kabar`, the `PushHp` card; `/pwa/notifications` only redirects there), and the token is minted against the `/pwa/` registration; a push with no phone screen opens Kabar. `next.config.ts` still also wraps the config in the older `next-pwa` plugin; Serwist is the outer wrapper and the one that produces the shipped SW.
- **Print / export** — HTML builders under `lib/print/` for PO, stock card, inventory reports, the field-sales notas, the settlement BKM and related documents. Two families live in that one directory and they are **not** interchangeable: almost every builder returns a complete `<!DOCTYPE html>` document carrying `print-theme.ts`'s stylesheet and must be handed to an iframe (`printHtmlInIframe` for print-only, `<iframe srcDoc>` for a preview), while `spg-sale-nota-html.ts` and `van-sale-nota-html.ts` alone return bare class-scoped fragments safe to inject into the page. See the print-document landmines in `docs/landmines/print-documents.md`. Analytical *reports* are a separate pattern again — `app/print/**` + `components/print/PrintLayout.tsx` + `print.css`.

## Tech stack

| Area | Choice |
|------|--------|
| Framework | **Next.js 16** (App Router, Turbopack in dev) |
| UI | **React 19**, **Tailwind CSS v4**, **shadcn/ui** (Radix), **lucide-react** |
| Language | **TypeScript 5** |
| Data | **Prisma 7** + **@prisma/adapter-mariadb** (MariaDB 11.4, self-hosted on the Hostinger VPS; previously TiDB Cloud Serverless, migrated off 2026-06-28) |
| Auth | **NextAuth.js v5** (`next-auth` beta), **@auth/prisma-adapter** |
| Forms / API shape | **React Hook Form**, **Zod** |
| Client data | **TanStack Query**, **TanStack Table**, **Zustand** |
| Offline | **Dexie** |
| Files | **Cloudflare R2** (S3-compatible via **@aws-sdk/client-s3**) |
| Push (optional) | **Firebase** client + **firebase-admin** (FCM) |
| Crypto | **bcryptjs**, **crypto-js** |

## Prerequisites

- **Node.js** `>=22`, **pnpm** `>=11` (declared in root `package.json` `engines`) — this app is a workspace in a pnpm + Turborepo monorepo, not a standalone install.
- **MariaDB 11.4** (self-hosted, VPS docker-compose stack) — MySQL-compatible, so MySQL/MariaDB also work for local dev. Previously TiDB Cloud Serverless; migrated off 2026-06-28 after the free tier exhausted its monthly quota.

## Getting started

Run these from the **repo root** (`elorae/`), not from inside `apps/web/` — pnpm workspace commands are filtered by package name. See the root `README.md` for the full local-dev walkthrough (db, Redis, prod-mode boot); this is the condensed web-only path.

1. Clone and install:

```bash
git clone <repository-url>
cd elorae
pnpm install
```

2. Environment — copy the template and edit values:

```bash
cp apps/web/.env.example apps/web/.env
```

`apps/web/.env` holds the shared `DATABASE_URL` (`apps/api` cascades it from here). It points at the **local 3308 MariaDB test bed**, not prod — see root `README.md` §Local-dev DB access and `docs/local-db-testbed.md`. There is no root `.env.example`.

3. Database — schema, migrations, and seeds live in `packages/db`, not here:

```bash
pnpm --filter @elorae/db generate
pnpm --filter @elorae/db migrate:deploy
pnpm --filter @elorae/db seed
```

Never run `prisma migrate dev` against the shared VPS MariaDB — it creates throwaway migrations and can reset state. `migrate:deploy` is the only sanctioned command outside a local test bed (see `docs/local-db-testbed.md`).

4. Dev server:

```bash
pnpm --filter @elorae/web dev
```

Open [http://localhost:3000](http://localhost:3000). Unauthenticated users are sent to `/login`; the main app lives under **`/backoffice`**.

## Scripts

`apps/web/package.json`:

| Script | Purpose |
|--------|---------|
| `dev` | Next.js dev server |
| `build` | Production build (`next build --webpack`; no migrate) |
| `vercel-build` | `@elorae/db generate` → `@elorae/db build` → `next build --webpack` — legacy name from when Vercel was the deploy target; no longer used for deploys (see Deployment below) |
| `start` | Run production server |
| `lint` | ESLint |
| `type-check` | `tsc --noEmit` |
| `test` | `vitest run` |
| `check` | `type-check` + `lint` |
| `reconcile:umkm` | UMKM opening-stock reconciliation script |
| `sample:umkm-sku` | UMKM SKU-bridge sampling script |

`packages/db/package.json` (run with `pnpm --filter @elorae/db <script>`):

| Script | Purpose |
|--------|---------|
| `generate` | `prisma generate` → `tsc` |
| `migrate` | `prisma migrate dev` — dev-only; never against the shared VPS DB |
| `migrate:deploy` | `prisma migrate deploy` — idempotent, safe in prod |
| `studio` | Prisma Studio |
| `seed` | Run `prisma/seed.ts` |
| `seed:production-login` | Seed a production-style login user (see `docs/local-db-testbed.md`) |
| `seed:packer-login` | Additive packer RBAC + `packer@elorae.com` login (prod-safe; no truncate) |
| `test:connection` | DB connection test helper |

Testing: run the specs you changed with `pnpm -F @elorae/web exec vitest run <pattern> [<pattern>...]`. The specs run against the shared `:3308` test bed, so locally stay scoped; the full suite runs in CI (the `db-specs` job in `.github/workflows/ci.yml`). Do not use `pnpm -F @elorae/web test -- <pattern>`: vitest drops what follows the `--` and runs the whole suite.

## Default login (after `pnpm --filter @elorae/db seed`)

| User | Password | Notes |
|------|----------|--------|
| admin@elorae.com | admin123 | PIN 123456 (sensitive actions) |
| purchaser@elorae.com | purchaser123 | PIN set in seed output |
| warehouse@elorae.com | warehouse123 | |
| production@elorae.com | production123 | |
| packer@elorae.com | packer123 | PIN 123456; lands on `/packer` |

Use only in development; change or remove these users in production. For prod packer RBAC + account, prefer `pnpm -F @elorae/db seed:packer-login` (or hand-run `packages/db/prisma/seed-packer-role-permissions.sql` for RBAC only).

## Environment variables

See **`apps/web/.env.example`** for the full list (there is no root `.env.example`). Commonly required:

- **`DATABASE_URL`** — MySQL-compatible URL, MariaDB 11.4 in prod (see Prerequisites above).
- **`NEXTAUTH_URL`** — App URL (production: `https://elorae.cloud`).
- **`NEXTAUTH_SECRET`** — Session secret (32+ random characters).
- **`ENCRYPTION_KEY`** — Exactly **32 characters** for AES-256 (supplier bank data).
- **`INTERNAL_API_SECRET`** — Shared secret for signing web→api requests (see `docs/BOUNDARY.md` §5); must match `apps/api/.env`.
- **`R2_*`** — Optional; file uploads to Cloudflare R2.
- **Firebase** — Optional; PWA push (`NEXT_PUBLIC_*` + `FIREBASE_ADMIN_*`).
- **`CRON_SECRET`** — Protects the cron routes (`/api/cron/check-overdue`, `/api/cron/reconciliation`) when hit manually; automated firing is in-process node-cron (see Scheduled jobs below), not an external caller.

## Project structure (high level)

```
app/
  api/                 # Route handlers (auth, sync, suppliers, items, cron, …)
  backoffice/          # Main ERP UI (dashboard, items, suppliers, POs, inventory, production, field sales, finance, …)
  pwa/                 # Field surface (orders, van, SPG, stores, collections, notifications) — offline-capable
  login/               # Sign-in
components/            # UI, forms, domain components (GRN, tables, …)
lib/
  auth.ts              # NextAuth configuration
  rbac.ts              # Permissions and route mapping
  internal-api.ts      # HMAC-signed internal requests to apps/api
  cron/                # node-cron job definitions (jobs.ts) + handlers
  offline/             # Dexie schema + sync client
  i18n/                # next-intl messages
  print/               # Printable HTML builders
  validations/         # Zod schemas
app/actions/           # Server Actions (mutations, orchestration)
proxy.ts               # Edge request gate: auth redirect + JWT permission checks
instrumentation.ts     # Registers node-cron jobs on server boot
types/                 # Shared TypeScript types
```

Prisma schema, migrations, and seeds live in **`packages/db/prisma/`** (shared package), not under `apps/web`. `apps/web` imports the generated client via `@elorae/db`.

Business logic is split between **`app/actions/*`** (server actions) and **`app/api/**/route.ts`** (HTTP APIs, including offline sync).

## Database domains (Prisma)

Users and sessions; roles and permissions; suppliers and supplier types; items, categories, UOM; purchase orders and lines; GRN; inventory valuations and stock movements; adjustments; work orders, material issues, FG receipts; vendor returns; stores, store stock and assortment; field-sales orders, deliveries, konsi transfers, konsi sell-through reports and field returns; van and SPG sales, SPG commission rates, van stock and reconciliation; receivables, payments and allocations, collection submissions; chart of accounts, journals and tax invoices; document numbering; audit logs; notifications; and related enums — see **`packages/db/prisma/schema.prisma`**.

## Role model (legacy enum + dynamic RBAC)

Users have a legacy **`Role`** enum (`ADMIN`, `PURCHASER`, `WAREHOUSE`, `PRODUCTION`, `USER`). Effective page and API access is driven by **permission codes** loaded from the database into the JWT and enforced in **`proxy.ts`**. For day-to-day behavior, treat the seeded roles and **Settings → RBAC** as the source of truth.

## Scheduled jobs

No Vercel Cron — `apps/web` runs in-process **node-cron** (`lib/cron/jobs.ts`, registered from `instrumentation.ts` on server boot):

- Daily `check-overdue` at 09:00 **Asia/Jakarta** (`0 9 * * *`) — PO ETA / work orders / accessories CMT. Zero AR involvement.
- Daily AR overdue threshold alerts at 08:00 **Asia/Jakarta** (`0 8 * * *`) — a deliberately separate job from `check-overdue`, an hour earlier so the two sweeps do not contend and the alert is waiting before the collections day starts.
- Daily konsi monthly count sweep at 07:00 **Asia/Jakarta** (`0 7 * * *`) — opens a DRAFT count, at most once per store and month, at every active KONSI store with a sell-through method that is due (full only if every line is counted; an approved partial count creates no report) and raises the overdue alert; its own job, an hour ahead of the AR sweep, so the count is open before the SPG's shift starts.
- Daily PO payment reminders at 08:30 **Asia/Jakarta** (`30 8 * * *`) — a `PO_PAYMENT_DUE` bell notification for each unpaid PO that newly crosses a configured threshold around its payment due date, at most 200 per run, upcoming and due-today reminders first, then overdue, earliest due first within each; its own job, between the AR sweep and `check-overdue`, and unrelated to the latter's PO ETA alerts.
- Every 6 hours, Jubelio stock reconciliation (`0 */6 * * *`).
- Every 5 minutes, sales revenue + COGS journal posting for shipped orders (`*/5 * * * *`).
- Every 5 minutes, the sales return bell (`*/5 * * * *`) — a `SALES_RETURN_RECEIVED` bell notification for each new `PENDING` marketplace return, once per return, at most 20 per run, oldest first; its own job, sharing only the cadence with the journal posting. It logs a line only when it announced, deferred, failed or set its starting point; it also warns on every run while the stored starting point is unreadable, and announces nothing until someone fixes it.
- Hourly at :20, the van journal sweep (`20 * * * *`) — posts the GL journal of any van load, sale or reconcile left without one, but only at or above a floor derived from the earliest van document auto-posting reached (never below the auto-post ship date), unflagged documents ahead of flagged retries, and never for a document created in the last 15 minutes.
- Every 30 minutes, the fulfilment push divergence sweep (`*/30 * * * *`) — alerts admins (`FULFILLMENT_PUSH_STUCK`) when a PICKED/PACKED order's pick or pack push to Jubelio never landed, at most 20 new alerts per run.
- Every minute, the marketplace settlement rematch sweep (`* * * * *`) — rematches a settlement once its stamped Jubelio resync batch has finished, and skips a reconciled one.

Only `check-overdue` and the reconciliation job have a matching `/api/cron/*` route (`check-overdue`, `reconciliation`) kept as a manual trigger for smoke testing, guarded by `CRON_SECRET` when set — those routes are not what fires the jobs in normal operation. The AR overdue sweep, the PO payment reminder sweep, the konsi count sweep, the sales-journal poster, the van journal sweep, the fulfilment push divergence sweep, the sales return bell sweep and the settlement rematch sweep have **no** manual-trigger route; the scheduler is the only thing that runs them.

## Deployment

Deployed to the **Hostinger VPS** via Docker Compose (`elorae.cloud`), alongside `apps/api` + MariaDB + Redis + Caddy. Vercel was decommissioned 2026-06-18 — there is no `vercel.json` in the repo. Deploys are automatic: a push to `master` has GitHub Actions build the image, push it to `ghcr.io/okejob-elorae/elorae-web`, and the VPS *pull* it — `docker-compose.prod.yml` declares `image:` only, so the VPS never builds. See root **`README.md`** §Production deploy — Hostinger VPS for first-time setup and the manual/rollback commands.

## Security notes

- Passwords hashed with bcrypt; supplier bank fields encrypted at rest.
- PIN for selected sensitive actions; audit logging for data access.
- HTTPS and cookie security in production (Caddy auto-SSL on the VPS); `trustHost` enabled in auth config for reverse-proxy deployment (see `lib/auth.ts`).

## Offline behavior

Queued mutations (e.g. suppliers, POs, GRN) sync to the server when connectivity returns; the UI exposes online/offline status. Details live in **`lib/offline/`** and **`app/api/sync/route.ts`**.

## License

MIT
