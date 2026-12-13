import { z } from 'zod';
import { paginationQuerySchema } from '../../../shared/http/pagination.js';
import { dateOnlySchema } from '../../../shared/validation/date-only.js';
import { ENTRY_TYPES, MAX_ENTRY_AMOUNT } from '../domain/client-account.constants.js';
import { parseAmount } from '../domain/money.js';

export const orgParamsSchema = z.object({ organizationId: z.string().uuid() });
export const accountParamsSchema = orgParamsSchema.extend({ clientId: z.string().uuid() });
export const entryParamsSchema = accountParamsSchema.extend({ entryId: z.string().uuid() });
export const viewerParamsSchema = z.object({ relationId: z.string().uuid() });

/**
 * Whole Iraqi dinars, positive, ≤ {@link MAX_ENTRY_AMOUNT}: an integer string
 * ("125000", Arabic-Indic digits and separators tolerated) or a safe-integer
 * JSON number. Fractions are rejected — never rounded.
 */
const booleanQuery = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

export const amountSchema = z.union([z.string(), z.number()]).transform((raw, ctx) => {
  const v = parseAmount(raw);
  if (v === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Expected a whole amount between 1 and ${MAX_ENTRY_AMOUNT.toString()} IQD`,
    });
    return z.NEVER;
  }
  return v;
});

const description = z.string().trim().min(1).max(200);
const internalNote = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .optional()
  .transform((v) => (v ? v : null));

export const chargeBodySchema = z
  .object({
    amount: amountSchema,
    entryDate: dateOnlySchema(),
    /** "موعد التسديد" — optional; on / after `entryDate` (checked by the service). */
    dueDate: dateOnlySchema().nullable().optional(),
    description,
    internalNote,
    requestId: z.string().uuid(),
  })
  .strict();
export type ChargeBody = z.infer<typeof chargeBodySchema>;

export const paymentBodySchema = z
  .object({
    amount: amountSchema,
    entryDate: dateOnlySchema(),
    description: description.nullable().optional(),
    internalNote,
    requestId: z.string().uuid(),
  })
  .strict();
export type PaymentBody = z.infer<typeof paymentBodySchema>;

/** Discount / write-off: lowers the debt without money. `reason` is required (staff-only). */
export const adjustmentBodySchema = z
  .object({
    amount: amountSchema,
    entryDate: dateOnlySchema(),
    description: description.nullable().optional(),
    reason: z.string().trim().min(1).max(500),
    requestId: z.string().uuid(),
  })
  .strict();
export type AdjustmentBody = z.infer<typeof adjustmentBodySchema>;

export const reverseBodySchema = z
  .object({ reason: z.string().trim().min(1).max(500), requestId: z.string().uuid() })
  .strict();
export type ReverseBody = z.infer<typeof reverseBodySchema>;

export const entriesQuerySchema = paginationQuerySchema.extend({
  type: z.enum(ENTRY_TYPES).optional(),
  from: dateOnlySchema().optional(),
  to: dateOnlySchema().optional(),
  search: z.string().trim().max(120).optional(),
  /** Only charges past their due date and still unpaid. */
  overdue: booleanQuery,
});
export type EntriesQuery = z.infer<typeof entriesQuerySchema>;

export const statementQuerySchema = z.object({
  from: dateOnlySchema().optional(),
  to: dateOnlySchema().optional(),
});
export type StatementQuery = z.infer<typeof statementQuerySchema>;

export const debtorsQuerySchema = paginationQuerySchema.extend({
  search: z.string().trim().max(120).optional(),
  /** Only clients with something past its due date. */
  overdue: booleanQuery,
});
export type DebtorsQuery = z.infer<typeof debtorsQuerySchema>;

export const viewerPaymentsQuerySchema = paginationQuerySchema;
export type ViewerPaymentsQuery = z.infer<typeof viewerPaymentsQuerySchema>;
