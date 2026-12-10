import { z } from 'zod';
import { dateOnlySchema } from '../../../shared/validation/date-only.js';
import type { ClinicRecordSection } from './clinic-record.constants.js';

/**
 * The section-specific fields of a record (`clinic_client_records.data`),
 * exactly the design's `sectionDesigns` fields that are not columns. Choice
 * fields are stored as stable codes; the mobile i18n holds the design labels.
 * Applied to the MERGED data on every create / update, so a stored record can
 * never hold a field its section does not define.
 */
const text = (max = 120) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();
const num = (min: number, max: number, int = false) =>
  (int ? z.number().int() : z.number()).min(min).max(max).nullable().optional();

export const ANIMAL_GROUPS = ['INDIVIDUAL', 'HERD'] as const;
export const ANIMAL_SPECIES = [
  'SHEEP',
  'CATTLE',
  'GOATS',
  'POULTRY',
  'BIRDS',
  'CATS',
  'DOGS',
  'HORSES',
  'FISH',
  'OTHER',
] as const;
export const ANIMAL_SEXES = ['UNKNOWN', 'MALE', 'FEMALE', 'MIXED'] as const;
export const APPOINT_PLACES = ['CLINIC', 'FIELD_VISIT', 'OTHER'] as const;
export const REMIND_CATEGORIES = ['VACCINE', 'TREATMENT', 'APPOINTMENT', 'DEBT', 'OTHER'] as const;
export const FILE_CATEGORIES = ['IMAGE', 'REPORT', 'PRESCRIPTION', 'DOCUMENT', 'OTHER'] as const;
export const NOTE_PRIORITIES = ['NORMAL', 'IMPORTANT', 'URGENT'] as const;

export const SECTION_DATA_SCHEMAS = {
  vacc: z.object({ dose: text(), route: text(), batch: text(80) }).strict(),
  treat: z
    .object({
      diagnosis: text(200),
      dose: text(),
      route: text(),
      frequency: text(),
      duration: text(),
    })
    .strict(),
  animals: z
    .object({
      group: z.enum(ANIMAL_GROUPS).nullable().optional(),
      species: z.enum(ANIMAL_SPECIES).nullable().optional(),
      tagId: text(80),
      breed: text(),
      sex: z.enum(ANIMAL_SEXES).nullable().optional(),
      age: text(60),
      weight: num(0, 100000),
    })
    .strict(),
  exam: z
    .object({
      temperature: num(0, 60),
      weight: num(0, 100000),
      pulse: num(0, 1000, true),
      resp: num(0, 1000, true),
      symptoms: text(4000),
      diagnosis: text(200),
    })
    .strict(),
  lab: z
    .object({
      sample: text(),
      lab: text(),
      result: text(500),
      unit: text(40),
      reference: text(120),
      resultDate: dateOnlySchema().nullable().optional(),
    })
    .strict(),
  appoint: z
    .object({ doctor: text(), place: z.enum(APPOINT_PLACES).nullable().optional() })
    .strict(),
  remind: z.object({ category: z.enum(REMIND_CATEGORIES).nullable().optional() }).strict(),
  rx: z.object({ doctor: text(), medications: text(4000), withdrawal: text(200) }).strict(),
  files: z.object({ category: z.enum(FILE_CATEGORIES).nullable().optional() }).strict(),
  notes: z.object({ priority: z.enum(NOTE_PRIORITIES).nullable().optional() }).strict(),
} satisfies Record<ClinicRecordSection, z.ZodTypeAny>;

export type SectionData = Record<string, string | number | null>;

/** Validate + normalize: drops empty values so the stored object stays minimal. */
export function parseSectionData(
  section: ClinicRecordSection,
  input: unknown,
): { ok: true; data: SectionData } | { ok: false; issues: z.ZodIssue[] } {
  const res = SECTION_DATA_SCHEMAS[section].safeParse(input ?? {});
  if (!res.success) return { ok: false, issues: res.error.issues };
  const out: SectionData = {};
  for (const [k, v] of Object.entries(res.data as Record<string, unknown>)) {
    if (v !== null && v !== undefined) out[k] = v as string | number;
  }
  return { ok: true, data: out };
}
