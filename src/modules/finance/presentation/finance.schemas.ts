import { z } from 'zod';
import { JOURNAL_KINDS } from '../domain/finance.constants.js';
import { paginationQuerySchema } from '../../../shared/http/pagination.js';
import { dateOnlySchema } from '../../../shared/validation/date-only.js';
import { MAX_QUANTITY } from '../../sales/domain/sales.constants.js';
import { orgParamsSchema, priceSchema } from '../../sales/presentation/sales.schemas.js';
import { EXPENSE_CATEGORIES, MAX_PURCHASE_LINES } from '../domain/finance.constants.js';

export { orgParamsSchema };
export const supplierParamsSchema = orgParamsSchema.extend({ supplierId: z.string().uuid() });
export const purchaseParamsSchema = orgParamsSchema.extend({ purchaseId: z.string().uuid() });
export const expenseParamsSchema = orgParamsSchema.extend({ expenseId: z.string().uuid() });

const optText = (max: number): z.ZodType<string | null | undefined, z.ZodTypeDef, unknown> =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : v === undefined ? undefined : null));

const quantity = z.coerce.number().int().min(1).max(MAX_QUANTITY);
/** A positive whole-IQD amount (payments, expenses). */
const amount = priceSchema.refine((v) => v > 0n, { message: 'Expected an amount above 0' });

const booleanQuery = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

// --- suppliers ---------------------------------------------------------------------

export const createSupplierBodySchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    phone: optText(40),
    notes: optText(1000),
  })
  .strict();
export type CreateSupplierBody = z.infer<typeof createSupplierBodySchema>;

export const updateSupplierBodySchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    phone: optText(40),
    notes: optText(1000),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Nothing to update',
  });
export type UpdateSupplierBody = z.infer<typeof updateSupplierBodySchema>;

export const suppliersQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  archived: booleanQuery,
  withDebt: booleanQuery,
});
export type SuppliersQuery = z.infer<typeof suppliersQuerySchema>;

export const supplierPaymentBodySchema = z
  .object({
    requestId: z.string().uuid(),
    amount,
    paymentDate: dateOnlySchema(),
    note: optText(500),
  })
  .strict();
export type SupplierPaymentBody = z.infer<typeof supplierPaymentBodySchema>;

// --- purchases ---------------------------------------------------------------------

export const createPurchaseBodySchema = z
  .object({
    requestId: z.string().uuid(),
    supplierId: z.string().uuid(),
    purchaseDate: dateOnlySchema(),
    supplierInvoiceNo: optText(64),
    lines: z
      .array(
        z
          .object({
            itemId: z.string().uuid(),
            quantity,
            unitCost: priceSchema,
            batchNo: optText(64),
            expiryDate: dateOnlySchema().nullable().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_PURCHASE_LINES),
    paidAmount: priceSchema,
    dueDate: dateOnlySchema().nullable().optional(),
    note: optText(500),
  })
  .strict();
export type CreatePurchaseBody = z.infer<typeof createPurchaseBodySchema>;

export const purchasesQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  supplierId: z.string().uuid().optional(),
  from: dateOnlySchema().optional(),
  to: dateOnlySchema().optional(),
});
export type PurchasesQuery = z.infer<typeof purchasesQuerySchema>;

export const createPurchaseReturnBodySchema = z
  .object({
    requestId: z.string().uuid(),
    returnDate: dateOnlySchema(),
    reason: z.string().trim().min(1).max(300),
    lines: z
      .array(z.object({ lineId: z.string().uuid(), quantity }).strict())
      .min(1)
      .max(MAX_PURCHASE_LINES)
      .refine((ls) => new Set(ls.map((l) => l.lineId)).size === ls.length, {
        message: 'Each line may appear once',
      }),
  })
  .strict();
export type CreatePurchaseReturnBody = z.infer<typeof createPurchaseReturnBodySchema>;

export const purchaseReturnsQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
});
export type PurchaseReturnsQuery = z.infer<typeof purchaseReturnsQuerySchema>;

// --- expenses ---------------------------------------------------------------------

export const createExpenseBodySchema = z
  .object({
    requestId: z.string().uuid(),
    expenseDate: dateOnlySchema(),
    category: z.enum(EXPENSE_CATEGORIES),
    description: z.string().trim().min(1).max(200),
    amount,
    note: optText(500),
  })
  .strict();
export type CreateExpenseBody = z.infer<typeof createExpenseBodySchema>;

export const expensesQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  category: z.enum(EXPENSE_CATEGORIES).optional(),
  from: dateOnlySchema().optional(),
  to: dateOnlySchema().optional(),
});
export type ExpensesQuery = z.infer<typeof expensesQuerySchema>;

// --- reports ---------------------------------------------------------------------

export const reportQuerySchema = z
  .object({
    from: dateOnlySchema().optional(),
    to: dateOnlySchema().optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: 'from must not be after to',
    path: ['to'],
  });
export type ReportQuery = z.infer<typeof reportQuerySchema>;

/** "السجلات" — optionally one kind only. */
export const journalQuerySchema = paginationQuerySchema.extend({
  kind: z.enum(JOURNAL_KINDS).optional(),
});
export type JournalQuery = z.infer<typeof journalQuerySchema>;

/** "تحديد كمقروء" (`keys`) / "تحديد الكل كمقروء" (no `keys`). */
export const markAlertsReadBodySchema = z
  .object({ keys: z.array(z.string().trim().min(1).max(80)).min(1).max(200).optional() })
  .strict();
export type MarkAlertsReadBody = z.infer<typeof markAlertsReadBodySchema>;
