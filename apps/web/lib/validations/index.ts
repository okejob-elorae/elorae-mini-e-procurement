import { z } from 'zod';
import { paymentTermsDaysField } from "@/lib/purchase-orders/payment-terms";

export type ValidationTranslate = (key: string) => string;

const defaultT: ValidationTranslate = (k) => k;

/** Empty / NaN number inputs (e.g. valueAsNumber on blank fields) → 0 */
function numberDefaultZero() {
  return z.preprocess((val) => {
    if (val === '' || val === null || val === undefined) return 0;
    if (typeof val === 'number' && Number.isNaN(val)) return 0;
    return val;
  }, z.number().min(0));
}

/** Server actions serialize Date → ISO string in production; accept both. */
function optionalDateField() {
  return z.preprocess((val) => {
    if (val === '' || val === null || val === undefined) return null;
    if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
    if (typeof val === 'string') {
      const d = new Date(val);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    return val;
  }, z.date().nullable().optional());
}

export function createItemSchema(t: ValidationTranslate = defaultT) {
  return z.object({
    sku: z.string().optional(),
    nameId: z.string().min(1, t('itemNameIdRequired')),
    nameEn: z.string().min(1, t('itemNameEnRequired')),
    type: z.enum(['FABRIC', 'ACCESSORIES', 'FINISHED_GOOD']),
    uomId: z.string().min(1, t('selectUom')),
    categoryId: z.string().optional(),
    description: z.string().optional(),
    variants: z.array(z.record(z.string(), z.string())).optional(),
    reorderPoint: numberDefaultZero(),
    overReceiveThreshold: numberDefaultZero(),
    overReceiveTolerancePercent: z
      .number()
      .min(0)
      .max(100)
      .nullable()
      .optional(),
    sellingPrice: z.number().min(0).optional(),
    targetMarginPercent: z.number().min(0).optional(),
    additionalCost: z.number().min(0).optional(),
    pantoneTcx: z.string().nullable().optional(),
  });
}

export const itemSchema = createItemSchema();

export const consumptionRuleSchema = z.object({
  materialId: z.string().uuid(),
  qtyRequired: z.number().positive(),
  wastePercent: z.number().min(0).max(100).default(0),
  notes: z.string().optional(),
  /** Variant scope (#437): null = every colour / every size. */
  colorId: z.string().nullable().optional(),
  size: z.string().nullable().optional(),
  /** CMT custody: the step whose OK output unlocks issuing this accessory / proves it was used. */
  unlockAfterServiceTypeId: z.string().nullable().optional(),
  consumedByServiceTypeId: z.string().nullable().optional(),
});

export function createPoItemSchema(t: ValidationTranslate = defaultT) {
  return z.object({
    itemId: z.string().min(1, t('selectItem')),
    /** Per-variant SKU from Item.variants; omit/null when item has no variants */
    variantSku: z
      .union([z.string().min(1), z.literal('')])
      .optional()
      .transform((v) => (v === '' || v == null ? undefined : v)),
    qty: z.number().positive(t('qtyPositive')),
    price: z.number().nonnegative(t('priceNonNegative')),
    ppnIncluded: z.boolean().default(true),
    uomId: z.string().min(1, t('selectUom')),
    notes: z.string().optional(),
  });
}

export const poItemSchema = createPoItemSchema();

export function createPoSchema(t: ValidationTranslate = defaultT) {
  const poItem = createPoItemSchema(t);
  return z.object({
    supplierId: z.string().min(1, t('selectSupplier')),
    etaDate: optionalDateField(),
    paymentDueDate: optionalDateField(),
    paymentTermsDays: paymentTermsDaysField.optional(),
    notes: z.string().optional(),
    terms: z.string().optional(),
    /**
     * Tahap produksi (Plan Kerja) yang dilayani PO ini. `undefined` = tidak
     * disentuh (edit mempertahankan tautan lama), `null` = dilepas.
     */
    planStageId: z.string().min(1).nullable().optional(),
    /** Header PPN (#594). Omit → derive from uniform lines; mixed without mode refused. */
    ppnMode: z.enum(["INCLUSIVE", "EXCLUSIVE", "NONE"]).nullable().optional(),
    items: z.array(poItem).min(1, t('minOneItem')),
  });
}

export const poSchema = createPoSchema();
