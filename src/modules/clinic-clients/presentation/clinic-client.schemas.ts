import { z } from 'zod';
import { paginationQuerySchema } from '../../../shared/http/pagination.js';
import {
  CLINIC_CLIENT_KINDS,
  CLINIC_CLIENT_SECTION_KEYS,
  CLIENT_KINDS,
  OFFICE_CUSTOMER_TYPES,
  SECTION_SETTINGS_SCOPES,
} from '../domain/clinic-client.constants.js';

export const organizationIdParamSchema = z.object({ organizationId: z.string().uuid() });
export const clientParamsSchema = organizationIdParamSchema.extend({
  clientId: z.string().uuid(),
});
export const relationIdParamSchema = z.object({ relationId: z.string().uuid() });

const booleanQuery = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

export const listClientsQuerySchema = paginationQuerySchema.extend({
  kind: z.enum(CLINIC_CLIENT_KINDS),
  archived: booleanQuery,
  search: z.string().trim().max(120).optional(),
});
export type ListClientsQuery = z.infer<typeof listClientsQuerySchema>;

const name = z.string().trim().min(1).max(120);
const phone = z.string().trim().min(5).max(32);
const address = z.string().trim().min(1).max(200);
const animalTypes = z.string().trim().min(1).max(120);
const clinicNote = z.string().trim().max(500).nullable();

export const createBreederBodySchema = z
  .object({ displayName: name, phone, address, animalTypes, clinicNote: clinicNote.optional() })
  .strict();
export type CreateBreederBody = z.infer<typeof createBreederBodySchema>;

export const updateClientBodySchema = z
  .object({
    displayName: name.optional(),
    phone: phone.optional(),
    address: address.optional(),
    animalTypes: animalTypes.optional(),
    clinicNote: clinicNote.optional(),
  })
  .strict();
export type UpdateClientBody = z.infer<typeof updateClientBodySchema>;

export const accountLookupBodySchema = z
  .object({ query: z.string().trim().min(3).max(254) })
  .strict();
export type AccountLookupBody = z.infer<typeof accountLookupBodySchema>;

export const farmLookupBodySchema = z
  .object({ farmCode: z.string().trim().min(4).max(32) })
  .strict();
export type FarmLookupBody = z.infer<typeof farmLookupBodySchema>;

export const breederLinkBodySchema = z
  .object({ userId: z.string().uuid(), clientId: z.string().uuid().optional() })
  .strict();
export type BreederLinkBody = z.infer<typeof breederLinkBodySchema>;

/** Office "إضافة زبون" from an app account: the same link, plus the customer type. */
export const customerLinkBodySchema = z
  .object({
    userId: z.string().uuid(),
    clientId: z.string().uuid().optional(),
    customerType: z.enum(OFFICE_CUSTOMER_TYPES).optional(),
  })
  .strict();
export type CustomerLinkBody = z.infer<typeof customerLinkBodySchema>;

export const fieldLinkBodySchema = z
  .object({ farmCode: z.string().trim().min(4).max(32), clinicNote: clinicNote.optional() })
  .strict();
export type FieldLinkBody = z.infer<typeof fieldLinkBodySchema>;

const sectionSchema = z
  .object({
    key: z.enum(CLINIC_CLIENT_SECTION_KEYS),
    active: z.boolean(),
    quick: z.boolean(),
    shared: z.boolean(),
  })
  .strict();

/**
 * A clinic customizes its breeder / field layouts only; an office its customer
 * layout only (on its own routes) — so the two configurations never touch.
 */
const CLINIC_SECTION_KINDS = ['BREEDER', 'FIELD'] as const;

export const sectionsQuerySchema = z.object({ kind: z.enum(CLINIC_SECTION_KINDS) });
export type SectionsQuery = { kind: (typeof CLINIC_CLIENT_KINDS)[number] };

export const saveSectionsBodySchema = z
  .object({
    kind: z.enum(CLINIC_SECTION_KINDS),
    clientId: z.string().uuid().optional(),
    scope: z.enum(SECTION_SETTINGS_SCOPES),
    sections: z.array(sectionSchema).max(CLINIC_CLIENT_SECTION_KEYS.length),
  })
  .strict();
export type SaveSectionsBody = Omit<z.infer<typeof saveSectionsBodySchema>, 'kind'> & {
  kind: (typeof CLINIC_CLIENT_KINDS)[number];
};

/**
 * `/office-customers/sections` — the office's customer layout ("تخصيص
 * الأيقونات"). The kind is fixed to CUSTOMER by the route, never the body.
 */
export const saveCustomerSectionsBodySchema = z
  .object({
    clientId: z.string().uuid().optional(),
    scope: z.enum(SECTION_SETTINGS_SCOPES),
    sections: z.array(sectionSchema).max(CLINIC_CLIENT_SECTION_KEYS.length),
  })
  .strict()
  .transform((b) => ({ ...b, kind: 'CUSTOMER' as const }));

const filename = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (v) => !v.includes('/') && !v.includes('\\'),
    'filename must not contain path separators',
  );

export const photoUploadUrlBodySchema = z
  .object({
    filename,
    mimeType: z.string().trim().min(1).max(255),
    size: z.number().int().positive(),
  })
  .strict();
export type PhotoUploadUrlBody = z.infer<typeof photoUploadUrlBodySchema>;

export const setPhotoBodySchema = z
  .object({
    storageKey: z.string().trim().min(1).max(1024).nullable(),
    mimeType: z.string().trim().min(1).max(255).optional(),
  })
  .strict();
export type SetPhotoBody = z.infer<typeof setPhotoBodySchema>;

export const myRelationsQuerySchema = z.object({
  kind: z.enum(CLIENT_KINDS),
  farmId: z.string().uuid().optional(),
});
export type MyRelationsQuery = z.infer<typeof myRelationsQuerySchema>;

export const respondBodySchema = z.object({ accept: z.boolean() }).strict();
export type RespondBody = z.infer<typeof respondBodySchema>;

/** The farm owner's "allow this clinic to manage the field" switch. */
export const fieldManageBodySchema = z.object({ allowed: z.boolean() }).strict();
export type FieldManageBody = z.infer<typeof fieldManageBodySchema>;

// --- Veterinary Office Dashboard V47 — customers ("الزبائن") -----------------

export const listCustomersQuerySchema = paginationQuerySchema.extend({
  archived: booleanQuery,
  search: z.string().trim().max(120).optional(),
});
export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;

/** Optional trimmed text; empty → null. */
const optionalText = (max: number): z.ZodType<string | null, z.ZodTypeDef, unknown> =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

export const createCustomerBodySchema = z
  .object({
    displayName: name,
    customerType: z.enum(OFFICE_CUSTOMER_TYPES),
    phone: optionalText(32),
    address: optionalText(200),
    clinicNote: clinicNote.optional(),
    allowDuplicatePhone: z.boolean().optional(),
  })
  .strict();
export type CreateCustomerBody = z.infer<typeof createCustomerBodySchema>;

export const updateCustomerBodySchema = z
  .object({
    displayName: name.optional(),
    customerType: z.enum(OFFICE_CUSTOMER_TYPES).optional(),
    phone: z.string().trim().max(32).nullable().optional(),
    address: z.string().trim().max(200).nullable().optional(),
    clinicNote: clinicNote.optional(),
  })
  .strict();
export type UpdateCustomerBody = z.infer<typeof updateCustomerBodySchema>;
