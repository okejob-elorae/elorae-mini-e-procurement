import { prisma } from '@elorae/db';
import { getETAStatus } from '@/lib/eta-alerts';
import { overduePOWhere } from '@/lib/purchase-orders/overdue';
import type { POStatus } from '@elorae/db';
import { serializePODetail, serializePOListRow } from '@/lib/purchase-orders/serialize';
import {
  hasStandingPaymentJournalWhileUnpaid,
  poIdsWithStandingPaymentJournalWhileUnpaid,
} from '@/lib/purchasing/supplier-payment-journal';
import { paymentJournalPendingWhilePaid } from "@/lib/purchasing/post-supplier-payment-journal-safely";
import { kreditReturPerPo, returUntukPo } from '@/lib/purchase-orders/kredit-retur-queries';
import { hitungUtangPo, type RincianUtangPo } from '@/lib/purchase-orders/utang';
import { syaratCariPo } from '@/lib/purchase-orders/cari-po';

export type ListPOsFilters = {
  status?: POStatus;
  statusIn?: POStatus[];
  supplierId?: string;
  fromDate?: Date;
  toDate?: Date;
  overdue?: boolean;
  paymentDueFrom?: Date;
  paymentDueTo?: Date;
  paid?: boolean;
  /** Kata kunci: nomor PO, nama atau kode pemasok — disaring di server (`syaratCariPo`). */
  cari?: string;
};

export type ListPOsOpts = { page: number; pageSize: number };

/**
 * Per-row facts a list caller can ask for that are NOT columns on
 * `PurchaseOrder` and cost their own queries, so no page pays for one it does
 * not render.
 */
export type ListPOsExtras = {
  /**
   * Adds `paymentJournalStandingWhileUnpaid` to every returned row. Asked for by
   * the surfaces that offer a paid toggle — the supplier-payments register — so
   * they can withhold the mark on exactly the POs the PO detail page withholds it
   * on. Costs a fixed three queries for the whole page (see
   * `poIdsWithStandingPaymentJournalWhileUnpaid`), never three per row, and the
   * id count reaches that detector as predicate width — which is why this is
   * opt-in for a PAGINATED caller rather than always-on for the unpaginated ones.
   */
  withStandingPaymentJournal?: boolean;
};

/**
 * A serialized list row, plus the opt-in flag. Optional because a caller that
 * did not ask for it must not be handed `false` — that would read as "this PO is
 * fine to mark paid" on a page that never checked.
 */
type POListRow = ReturnType<typeof serializePOListRow> & {
  paymentJournalStandingWhileUnpaid?: boolean;
  /** Σ kredit retur pemasok yang selesai untuk PO ini. */
  kreditRetur?: number;
  /** Utang ke pemasok: total − tidak akan datang (PO ditutup) − kredit retur. */
  utang?: RincianUtangPo;
};

/**
 * Selalu ditambahkan: satu `groupBy` untuk seluruh halaman. Tampilan saja —
 * jurnal pembayaran pemasok tetap membaca GL, bukan angka ini.
 */
async function withUtang(rows: POListRow[]): Promise<POListRow[]> {
  if (rows.length === 0) return rows;
  const kredit = await kreditReturPerPo(rows.map((r) => r.id));
  return rows.map((row) => {
    const kreditRetur = kredit.get(row.id) ?? 0;
    return {
      ...row,
      kreditRetur,
      utang: hitungUtangPo(
        {
          status: row.status,
          grandTotal: row.grandTotal,
          ppnRatePercent: row.ppnRatePercent,
          closedAt: row.closedAt,
          items: row.items,
        },
        kreditRetur
      ),
    };
  });
}

/**
 * Stamps the standing-payment flag onto rows when it was asked for. Scoped to the
 * rows that are actually UNPAID: a paid PO can never be in this state, so the
 * detector is never asked about one.
 */
async function withStandingPaymentFlag(
  rows: POListRow[],
  extras?: ListPOsExtras
): Promise<POListRow[]> {
  if (!extras?.withStandingPaymentJournal) return rows;

  const unpaidIds = rows.filter((row) => row.paidAt == null).map((row) => row.id);
  const flagged = await poIdsWithStandingPaymentJournalWhileUnpaid(unpaidIds);

  return rows.map((row) => ({
    ...row,
    paymentJournalStandingWhileUnpaid: flagged.has(row.id),
  }));
}

export function buildPOsWhere(filters?: ListPOsFilters) {
  const where: Record<string, unknown> = {};

  /* `status` keeps its truthiness check: the filter type is a POStatus, so only "" or undefined skip it. */
  if (filters?.status && filters?.statusIn !== undefined) {
    where.AND = [{ status: filters.status }, { status: { in: filters.statusIn } }];
  } else if (filters?.status) {
    where.status = filters.status;
  } else if (filters?.statusIn !== undefined) {
    where.status = { in: filters.statusIn };
  }
  if (filters?.supplierId) {
    where.supplierId = filters.supplierId;
  }
  if (filters?.fromDate || filters?.toDate) {
    where.createdAt = {};
    if (filters.fromDate) {
      (where.createdAt as Record<string, Date>).gte = filters.fromDate;
    }
    if (filters.toDate) {
      (where.createdAt as Record<string, Date>).lte = filters.toDate;
    }
  }
  if (filters?.paymentDueFrom || filters?.paymentDueTo) {
    where.paymentDueDate = {};
    if (filters.paymentDueFrom) {
      (where.paymentDueDate as Record<string, Date>).gte = filters.paymentDueFrom;
    }
    if (filters.paymentDueTo) {
      (where.paymentDueDate as Record<string, Date>).lte = filters.paymentDueTo;
    }
  }
  if (filters?.paid === true) {
    where.paidAt = { not: null };
  }
  if (filters?.paid === false) {
    where.paidAt = null;
  }
  if (filters?.overdue) {
    /*
     * The same rule as `overduePOWhere`, the one the dashboard and the menu badge count with, so
     * `?status=overdue` lists exactly the POs they report: ETA before the start of today WIB (an
     * ETA of today is not late yet), and only SUBMITTED or PARTIAL — a DRAFT promised nothing.
     */
    const terlambat = overduePOWhere();
    where.etaDate = terlambat.etaDate;
    /* ANDed in, never assigned to `where.status`, so an explicit status or statusIn still applies. */
    const openStatus = { status: terlambat.status };
    where.AND = Array.isArray(where.AND) ? [...where.AND, openStatus] : [openStatus];
  }
  const cari = syaratCariPo(filters?.cari);
  if (cari) {
    // AND, bukan OR di akar: tidak boleh menimpa saringan lain yang kelak memakai OR.
    where.AND = Array.isArray(where.AND) ? [...where.AND, cari] : [cari];
  }

  return where;
}

const poListInclude = {
  supplier: {
    select: {
      name: true,
      code: true,
    },
  },
  items: {
    include: {
      item: {
        select: {
          sku: true,
          nameId: true,
        },
      },
    },
  },
  _count: {
    select: {
      // Receipts the owner rejected are not counted: they do not block cancelling the PO.
      grns: { where: { ownerDeclinedAt: null } },
    },
  },
} as const;

/** Serialized PO rows safe for RSC → client props and server action responses. */
export async function listPOs(
  filters?: ListPOsFilters,
  opts?: ListPOsOpts,
  extras?: ListPOsExtras
) {
  const where = buildPOsWhere(filters);

  if (opts?.page != null && opts?.pageSize != null && opts.pageSize > 0) {
    const [pos, totalCount] = await Promise.all([
      prisma.purchaseOrder.findMany({
        where,
        skip: (opts.page - 1) * opts.pageSize,
        take: opts.pageSize,
        include: poListInclude,
        orderBy: { createdAt: 'desc' },
      }),
      prisma.purchaseOrder.count({ where }),
    ]);
    const items = await withStandingPaymentFlag(
      await withUtang(pos.map((po) => serializePOListRow(po))),
      extras
    );
    return { items, totalCount };
  }

  const pos = await prisma.purchaseOrder.findMany({
    where,
    include: poListInclude,
    orderBy: { createdAt: 'desc' },
  });

  return withStandingPaymentFlag(
    await withUtang(pos.map((po) => serializePOListRow(po))),
    extras
  );
}

export async function getPOById(id: string) {
  const po = await prisma.purchaseOrder.findUnique({
    where: { id },
    include: {
      supplier: true,
      // Tahap produksi PO ini ("Buat PO" dari ruang kerja tahap).
      planStage: { select: { id: true, name: true, planCategory: { select: { code: true, name: true } } } },
      items: {
        orderBy: [{ lineNo: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        include: {
          item: {
            select: {
              id: true,
              sku: true,
              nameId: true,
              nameEn: true,
              type: true,
              variants: true,
              kgPerRoll: true,
              uom: true,
            },
          },
        },
      },
      grns: true,
      statusHistory: {
        include: {
          changedBy: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      },
    },
  });
  if (!po) return null;

  /*
   * Read here rather than in a parallel fetch from the detail page: the page
   * takes its whole payload from this one query, and a second round trip for a
   * warning banner would let the banner disagree with the paid badge beside it.
   * Only asked for an unpaid PO — the detector answers false for a paid one
   * anyway, this just skips two queries for the common case.
   */
  const paymentJournalStandingWhileUnpaid =
    po.paidAt == null ? await hasStandingPaymentJournalWhileUnpaid(id) : false;
  /* The mirror image, for a paid PO: only asked when `paidAt` is set, for the same reason. */
  const paymentJournalPending = po.paidAt != null ? await paymentJournalPendingWhilePaid(id) : null;
  const [returPemasok, penutup] = await Promise.all([
    returUntukPo(id),
    po.closedById
      ? prisma.user.findUnique({ where: { id: po.closedById }, select: { name: true, email: true } })
      : Promise.resolve(null),
  ]);

  return serializePODetail({
    ...po,
    paymentJournalStandingWhileUnpaid,
    paymentJournalPending,
    returPemasok,
    closedByName: penutup ? penutup.name || penutup.email || null : null,
    items: po.items.map((line) => ({
      ...line,
      item: line.item
        ? {
            ...line.item,
            uom: line.item.uom
              ? {
                  id: line.item.uom.id,
                  code: line.item.uom.code,
                  nameId: line.item.uom.nameId,
                  nameEn: line.item.uom.nameEn,
                }
              : null,
          }
        : null,
    })),
  });
}

export async function getOverduePOs() {
  const pos = await prisma.purchaseOrder.findMany({
    where: overduePOWhere(),
    include: {
      supplier: {
        select: {
          name: true,
          code: true,
        },
      },
      items: {
        select: {
          qty: true,
          receivedQty: true,
        },
      },
    },
    orderBy: { etaDate: 'asc' },
  });

  return pos.map((po) => {
    const etaStatus = getETAStatus(po.etaDate, po.status);
    const totalQty = po.items.reduce((sum, item) => sum + Number(item.qty), 0);
    const receivedQty = po.items.reduce((sum, item) => sum + Number(item.receivedQty), 0);
    const pendingQty = totalQty - receivedQty;

    return {
      id: po.id,
      docNumber: po.docNumber,
      etaDate: po.etaDate,
      status: po.status,
      grandTotal: Number(po.grandTotal),
      supplier: po.supplier,
      daysOverdue: Math.abs(etaStatus.daysUntil),
      pendingQty,
      etaAlert: etaStatus,
    };
  });
}

/**
 * Count-only variants for the sidebar badges. `getOverduePOs` above pulls the
 * supplier and every line item because the dashboard table renders them; a
 * badge needs one integer, and paying that price on every navigation would be
 * a real cost for a decoration.
 */
/**
 * PO yang sudah lewat tanggal tiba dan barangnya belum lengkap.
 *
 * `DRAFT` DIKECUALIKAN. Draft belum pernah dikirim ke pemasok mana pun, jadi ia
 * tidak bisa terlambat — tidak ada yang berjanji apa pun. Sebelum ini sebuah
 * draft yang tanggal perkiraannya kebetulan sudah lewat ikut terhitung, dan itu
 * muncul sebagai lencana merah di menu samping yang tidak menunjuk pekerjaan
 * apa pun. Lencana yang salah sekali membuat orang berhenti mempercayai
 * seluruh lencana.
 */
export async function getOverduePOCount(): Promise<number> {
  return prisma.purchaseOrder.count({ where: overduePOWhere() });
}

/** POs waiting for approval: DRAFT (an approver submitting one sends it to the supplier). */
export async function getDraftPOCount(): Promise<number> {
  return prisma.purchaseOrder.count({ where: { status: 'DRAFT' } });
}
