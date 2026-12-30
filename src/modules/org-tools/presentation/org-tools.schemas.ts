import { z } from 'zod';
import { paginationQuerySchema } from '../../../shared/http/pagination.js';
import { dateOnlySchema } from '../../../shared/validation/date-only.js';
import { DOSE_MODES, dosePositive } from '../../sales/domain/dose.js';
import { RECEIPT_CURRENCIES } from '../../sales/domain/sales.constants.js';
import { RECEIPT_TEMPLATES } from '../domain/org-tools.constants.js';

export const orgParamsSchema = z.object({ organizationId: z.string().uuid() });
export const customerParamsSchema = orgParamsSchema.extend({ clientId: z.string().uuid() });
export const entryParamsSchema = customerParamsSchema.extend({ entryId: z.string().uuid() });

/** A positive number as text (Arabic-Indic digits accepted), or absent. */
const amount = z
  .union([z.string().trim().max(20), z.number()])
  .nullable()
  .optional()
  .transform((v) => (v === null || v === undefined || v === '' ? null : String(v)))
  .refine((v) => v === null || dosePositive(v), 'Expected a positive number');

// --- dose calculator ----------------------------------------------------------------

export const saveDoseBodySchema = z
  .object({
    itemId: z.string().uuid(),
    batchId: z.string().uuid().nullable().optional(),
    mode: z.enum(DOSE_MODES),
    ruleIndex: z.number().int().min(0).max(19),
    inputs: z.object({ count: amount, weight: amount, water: amount, feed: amount }).strict(),
    clientRequestId: z.string().uuid().nullable().optional(),
  })
  .strict();
export type SaveDoseBody = z.infer<typeof saveDoseBodySchema>;

export const pageQuerySchema = paginationQuerySchema;
export type PageQuery = z.infer<typeof pageQuerySchema>;

// --- receipt settings -----------------------------------------------------------------

const hex = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Expected a #rrggbb colour');

export const receiptSettingsBodySchema = z
  .object({
    template: z.enum(RECEIPT_TEMPLATES),
    lineColor: hex,
    secondaryColor: hex,
    softColor: hex,
    bgColor: hex,
    /** "عملة الوصل"; omitted = keep the current one. */
    currency: z.enum(RECEIPT_CURRENCIES).optional(),
    /** Omitted = keep the current logo; null = back to the organization logo. */
    logoKey: z.string().min(1).max(500).nullable().optional(),
  })
  .strict();
export type ReceiptSettingsBody = z.infer<typeof receiptSettingsBodySchema>;

export const logoUploadBodySchema = z
  .object({
    filename: z.string().trim().min(1).max(200),
    mimeType: z.string().trim().min(1).max(100),
    size: z.number().int().positive(),
  })
  .strict();
export type LogoUploadBody = z.infer<typeof logoUploadBodySchema>;

// --- activity log -----------------------------------------------------------------------

export const activityQuerySchema = paginationQuerySchema.extend({
  actorUserId: z.string().uuid().optional(),
});
export type ActivityQuery = z.infer<typeof activityQuerySchema>;

// --- office customer dates / notes -----------------------------------------------------

const time = z
  .string()
  .trim()
  .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Expected HH:MM')
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null));

const entryFields = {
  title: z.string().trim().min(1).max(200),
  details: z.string().trim().max(2000).nullable().optional(),
  date: dateOnlySchema(),
  time,
  reminderDate: dateOnlySchema().nullable().optional(),
};

export const entriesQuerySchema = z.object({ kind: z.enum(['DATE', 'NOTE']) });
export type EntriesQuery = z.infer<typeof entriesQuerySchema>;

export const createEntryBodySchema = z
  .object({ kind: z.enum(['DATE', 'NOTE']), quick: z.boolean().default(false), ...entryFields })
  .strict();
export type CreateEntryBody = z.infer<typeof createEntryBodySchema>;

export const updateEntryBodySchema = z.object(entryFields).strict();
export type UpdateEntryBody = z.infer<typeof updateEntryBodySchema>;
