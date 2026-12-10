import { z } from 'zod';
import { paginationQuerySchema } from '../../../shared/http/pagination.js';
import { dateOnlySchema } from '../../../shared/validation/date-only.js';
import { CLINIC_CLIENT_KINDS } from '../domain/clinic-client.constants.js';
import {
  CLINIC_RECORD_ENTRY_MODES,
  CLINIC_RECORD_SECTIONS,
  LAB_STATUSES,
} from '../domain/clinic-record.constants.js';

const orgParam = z.object({ organizationId: z.string().uuid() });
export const recordClientParamsSchema = orgParam.extend({ clientId: z.string().uuid() });
export const recordParamsSchema = recordClientParamsSchema.extend({
  recordId: z.string().uuid(),
});
export const recordOrgParamsSchema = orgParam;
export const viewerRelationParamsSchema = z.object({ relationId: z.string().uuid() });
export const viewerRecordParamsSchema = viewerRelationParamsSchema.extend({
  recordId: z.string().uuid(),
});

const section = z.enum(CLINIC_RECORD_SECTIONS);

export const listRecordsQuerySchema = paginationQuerySchema.extend({ section });
export type ListRecordsQuery = z.infer<typeof listRecordsQuerySchema>;

export const viewerSectionBodySchema = z.object({ section }).strict();
export type ViewerSectionBody = z.infer<typeof viewerSectionBodySchema>;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();

const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM')
  .nullable()
  .optional();

const attachment = z
  .object({
    storageKey: z.string().trim().min(1).max(512),
    name: z.string().trim().max(200).nullable().optional(),
  })
  .strict()
  .nullable()
  .optional();

const writeFields = {
  title: z.string().trim().min(1).max(160),
  details: optionalText(4000),
  date: dateOnlySchema(),
  time,
  reminderDate: dateOnlySchema().nullable().optional(),
  status: z.string().trim().max(16).nullable().optional(),
  headCount: z.number().int().min(1).max(10_000_000).nullable().optional(),
  animalRecordId: z.string().uuid().nullable().optional(),
  animalLabel: optionalText(160),
  /** Section fields — validated per section by the service (design `sectionDesigns`). */
  data: z.record(z.unknown()).optional(),
  attachment,
};

export const createRecordBodySchema = z
  .object({
    section,
    entryMode: z.enum(CLINIC_RECORD_ENTRY_MODES).default('FULL'),
    /** Client-generated id: a retried submission returns the record it created. */
    clientRequestId: z.string().uuid().optional(),
    /** The design's "مشاركة السجل مع المربي" checkbox — always explicit. */
    shared: z.boolean(),
    ...writeFields,
  })
  .strict();
export type CreateRecordBody = z.infer<typeof createRecordBodySchema>;

export const updateRecordBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    shared: z.boolean().optional(),
    title: writeFields.title.optional(),
    details: writeFields.details,
    date: dateOnlySchema().optional(),
    time: writeFields.time,
    reminderDate: writeFields.reminderDate,
    status: writeFields.status,
    headCount: writeFields.headCount,
    animalRecordId: writeFields.animalRecordId,
    animalLabel: writeFields.animalLabel,
    data: writeFields.data,
    attachment: writeFields.attachment,
  })
  .strict();
export type UpdateRecordBody = z.infer<typeof updateRecordBodySchema>;

export const recordStatusBodySchema = z
  .object({ status: z.string().trim().min(1).max(16), expectedVersion: z.number().int().min(1) })
  .strict();
export type RecordStatusBody = z.infer<typeof recordStatusBodySchema>;

export const deleteRecordQuerySchema = z.object({
  expectedVersion: z.coerce.number().int().min(1).optional(),
});
export type DeleteRecordQuery = z.infer<typeof deleteRecordQuerySchema>;

export const recordUploadUrlBodySchema = z
  .object({
    section,
    filename: z.string().trim().min(1).max(200),
    mimeType: z.string().trim().min(1).max(100),
    size: z.number().int().positive(),
  })
  .strict();
export type RecordUploadUrlBody = z.infer<typeof recordUploadUrlBodySchema>;

export const labsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(LAB_STATUSES).optional(),
  kind: z.enum(CLINIC_CLIENT_KINDS).optional(),
  search: z.string().trim().max(120).optional(),
  archived: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
export type LabsQuery = z.infer<typeof labsQuerySchema>;
