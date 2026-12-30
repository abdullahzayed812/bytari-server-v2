import { z } from 'zod';
import { paginationQuerySchema } from '../../../shared/http/pagination.js';
import { dateOnlySchema } from '../../../shared/validation/date-only.js';
import {
  DOSE_BASES,
  DOSE_CONC_UNITS,
  DOSE_ROUTES,
  DOSE_SPECIES,
  DOSE_UNITS,
  dosePositive,
  MAX_DOSE_RULES,
} from '../domain/dose.js';
import {
  ITEM_TYPES,
  MAX_PRICE,
  MAX_QUANTITY,
  MAX_RECEIPT_LINES,
  MAX_VOID_REASON,
} from '../domain/sales.constants.js';

export const orgParamsSchema = z.object({ organizationId: z.string().uuid() });
export const itemParamsSchema = orgParamsSchema.extend({ itemId: z.string().uuid() });
export const batchParamsSchema = itemParamsSchema.extend({ batchId: z.string().uuid() });
export const receiptParamsSchema = orgParamsSchema.extend({ receiptId: z.string().uuid() });
export const clientParamsSchema = orgParamsSchema.extend({ clientId: z.string().uuid() });
export const viewerParamsSchema = z.object({ relationId: z.string().uuid() });

/**
 * Whole Iraqi dinars ≥ 0 (a price may be 0 — a free item / service), as an
 * integer string (Arabic-Indic digits and separators tolerated) or a
 * safe-integer number. Fractions are rejected, never rounded.
 */
export const priceSchema = z.union([z.string(), z.number()]).transform((raw, ctx) => {
  let text: string;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) text = '';
    else text = String(raw);
  } else {
    text = raw
      .trim()
      .replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
      .replace(/[,\s٬]/g, '');
  }
  if (!/^\d{1,13}$/.test(text) || BigInt(text) > MAX_PRICE) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Expected a whole amount between 0 and ${MAX_PRICE.toString()} IQD`,
    });
    return z.NEVER;
  }
  return BigInt(text);
});

const quantity = z.coerce.number().int().min(1).max(MAX_QUANTITY);
const stockQuantity = z.coerce.number().int().min(0).max(MAX_QUANTITY);
const optText = (max: number): z.ZodType<string | null | undefined, z.ZodTypeDef, unknown> =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : v === undefined ? undefined : null));

const draftText = (max: number): z.ZodDefault<z.ZodString> =>
  z.string().trim().max(max).default('');
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- the inferred zod type keeps the literal union
const orEmpty = <T extends readonly [string, ...string[]]>(values: T) =>
  z.union([z.enum(values), z.literal('')]).default('');

/** One regimen; drafts may be incomplete — `reviewed` is re-derived on save. */
export const doseRuleSchema = z
  .object({
    species: orEmpty(DOSE_SPECIES),
    route: orEmpty(DOSE_ROUTES),
    indication: draftText(200),
    dose: draftText(20),
    unit: orEmpty(DOSE_UNITS),
    basis: orEmpty(DOSE_BASES),
    frequency: draftText(10),
    days: draftText(10),
    source: draftText(300),
    warnings: draftText(1000),
    withdrawMeat: draftText(100),
    withdrawMilk: draftText(100),
    withdrawEgg: draftText(100),
    reviewed: z.boolean().default(false),
  })
  .strict();

/** The item's dose profile, replaced as a whole. */
export const doseProfileSchema = z
  .object({
    concentration: z
      .string()
      .trim()
      .max(20)
      .nullable()
      .optional()
      .transform((v) => (v ? v : null))
      .refine((v) => v === null || dosePositive(v), 'Expected a positive number'),
    concUnit: z.enum(DOSE_CONC_UNITS).nullable().optional().default(null),
    rules: z.array(doseRuleSchema).max(MAX_DOSE_RULES).default([]),
  })
  .strict();
export type DoseProfileBody = z.infer<typeof doseProfileSchema>;

const itemFields = {
  name: z.string().trim().min(1).max(160),
  /** The design's required "نوع المادة" — refused when missing. */
  itemType: z.enum(ITEM_TYPES),
  unit: z.string().trim().min(1).max(40),
  barcode: optText(64),
  salePrice: priceSchema,
  purchasePrice: priceSchema.nullable().optional(),
  lowStockThreshold: z.coerce.number().int().min(0).max(MAX_QUANTITY).nullable().optional(),
  activeIngredient: optText(160),
  company: optText(160),
  concentration: optText(80),
  packageSize: optText(80),
  notes: optText(1000),
  imageKey: z.string().min(1).max(500).nullable().optional(),
  dose: doseProfileSchema.optional(),
};

const batchFields = {
  batchNo: optText(64),
  expiryDate: dateOnlySchema().nullable().optional(),
};

export const createItemBodySchema = z
  .object({
    ...itemFields,
    batch: z
      .object({ ...batchFields, quantity: stockQuantity })
      .strict()
      .default({ quantity: 0 }),
    clientRequestId: z.string().uuid().nullable().optional(),
  })
  .strict();
export type CreateItemBody = z.infer<typeof createItemBodySchema>;

export const updateItemBodySchema = z
  .object({
    name: itemFields.name.optional(),
    itemType: itemFields.itemType.optional(),
    unit: itemFields.unit.optional(),
    barcode: itemFields.barcode,
    salePrice: priceSchema.optional(),
    purchasePrice: itemFields.purchasePrice,
    lowStockThreshold: itemFields.lowStockThreshold,
    activeIngredient: itemFields.activeIngredient,
    company: itemFields.company,
    concentration: itemFields.concentration,
    packageSize: itemFields.packageSize,
    notes: itemFields.notes,
    imageKey: itemFields.imageKey,
    dose: itemFields.dose,
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();
export type UpdateItemBody = z.infer<typeof updateItemBodySchema>;

export const addBatchBodySchema = z.object({ ...batchFields, quantity: stockQuantity }).strict();
export type AddBatchBody = z.infer<typeof addBatchBodySchema>;

export const correctStockBodySchema = z
  .object({ quantity: stockQuantity, reason: z.string().trim().min(1).max(300) })
  .strict();
export type CorrectStockBody = z.infer<typeof correctStockBodySchema>;

export const imageUploadBodySchema = z
  .object({
    filename: z.string().trim().min(1).max(200),
    mimeType: z.string().trim().min(1).max(100),
    size: z.number().int().positive(),
  })
  .strict();
export type ImageUploadBody = z.infer<typeof imageUploadBodySchema>;

export const itemsQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  status: z.enum(['active', 'archived', 'alerts']).default('active'),
  itemType: z.enum(ITEM_TYPES).optional(),
});
export type ItemsQuery = z.infer<typeof itemsQuerySchema>;

export const sellableQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  // Paged so the sale picker can scroll through every sellable item (page 1
  // with the default size is what older clients, which send no page, get).
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(30),
});
export type SellableQuery = z.infer<typeof sellableQuerySchema>;

const stockLine = z
  .object({
    manual: z.literal(false).optional(),
    itemId: z.string().uuid(),
    batchId: z.string().uuid(),
    quantity,
    /** Defaults to the item's sale price; the seller may change it. */
    unitPrice: priceSchema.optional(),
  })
  .strict();
const manualLine = z
  .object({
    manual: z.literal(true),
    name: z.string().trim().min(1).max(160),
    unit: optText(40),
    quantity,
    unitPrice: priceSchema,
  })
  .strict();

const receiptFields = {
  requestId: z.string().uuid(),
  clientId: z.string().uuid().nullable(),
  /** "بدون اسم" with a typed name — only without `clientId` (no account here). */
  customerName: optText(160),
  saleDate: dateOnlySchema(),
  lines: z
    .array(z.union([manualLine, stockLine]))
    .min(1)
    .max(MAX_RECEIPT_LINES),
  paidAmount: priceSchema,
  dueDate: dateOnlySchema().nullable().optional(),
  note: optText(500),
};
const nameOnlyWithoutClient = {
  check: (b: { clientId: string | null; customerName?: string | null }) =>
    !(b.clientId && b.customerName),
  message: { message: 'customerName is only for a sale without a client', path: ['customerName'] },
};

export const createReceiptBodySchema = z
  .object(receiptFields)
  .strict()
  .refine(nameOnlyWithoutClient.check, nameOnlyWithoutClient.message);
export type CreateReceiptBody = z.infer<typeof createReceiptBodySchema>;

/** `POST …/receipts/:receiptId/reissue` — "تعديل الوصل": the corrected receipt + why. */
export const reissueReceiptBodySchema = z
  .object({ ...receiptFields, reason: z.string().trim().min(1).max(MAX_VOID_REASON) })
  .strict()
  .refine(nameOnlyWithoutClient.check, nameOnlyWithoutClient.message);
export type ReissueReceiptBody = z.infer<typeof reissueReceiptBodySchema>;

/** `POST …/receipts/:receiptId/void` — "حذف الوصل". */
export const voidReceiptBodySchema = z
  .object({ reason: z.string().trim().min(1).max(MAX_VOID_REASON) })
  .strict();
export type VoidReceiptBody = z.infer<typeof voidReceiptBodySchema>;

const booleanQuery = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

export const receiptsQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  clientId: z.string().uuid().optional(),
  withDebt: booleanQuery,
  from: dateOnlySchema().optional(),
  to: dateOnlySchema().optional(),
});
export type ReceiptsQuery = z.infer<typeof receiptsQuerySchema>;

/** `GET /me/client-sales/:relationId/items` — the client's materials, by sale date. */
export const viewerItemsQuerySchema = paginationQuerySchema
  .extend({
    from: dateOnlySchema().optional(),
    to: dateOnlySchema().optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: '`from` must not be after `to`',
    path: ['from'],
  });
export type ViewerItemsQuery = z.infer<typeof viewerItemsQuerySchema>;

export const createReturnBodySchema = z
  .object({
    requestId: z.string().uuid(),
    returnDate: dateOnlySchema(),
    reason: z.string().trim().min(1).max(300),
    lines: z
      .array(
        z
          .object({
            lineId: z.string().uuid(),
            quantity: z.coerce.number().int().min(0).max(MAX_QUANTITY),
            restock: z.boolean().default(false),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_RECEIPT_LINES),
  })
  .strict();
export type CreateReturnBody = z.infer<typeof createReturnBodySchema>;

export const returnsQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
});
export type ReturnsQuery = z.infer<typeof returnsQuerySchema>;

export const pageQuerySchema = paginationQuerySchema;
export type PageQuery = z.infer<typeof pageQuerySchema>;
