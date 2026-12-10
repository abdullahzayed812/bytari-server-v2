import type { ClinicClientSectionKey } from './clinic-client.constants.js';

/**
 * Clinic Dashboard V36 Part 2: the record-bearing sections of a breeder or
 * field profile, as in the design's `sectionDesigns`. `contact`, `debt` and
 * the finance sections are not record logs here: contact is Part 1's direct
 * contact sheet, and the finance sections are Part 3.
 */
export const CLINIC_RECORD_SECTIONS = [
  'vacc',
  'treat',
  'animals',
  'exam',
  'lab',
  'appoint',
  'remind',
  'rx',
  'files',
  'notes',
] as const satisfies readonly ClinicClientSectionKey[];
export type ClinicRecordSection = (typeof CLINIC_RECORD_SECTIONS)[number];

export const CLINIC_RECORD_ENTRY_MODES = ['FULL', 'QUICK'] as const;
export type ClinicRecordEntryMode = (typeof CLINIC_RECORD_ENTRY_MODES)[number];

/** Status vocabularies per section (design labels in the mobile i18n). */
export const TREAT_STATUSES = ['ONGOING', 'COMPLETED', 'STOPPED'] as const;
export const LAB_STATUSES = ['PENDING', 'NORMAL', 'ABNORMAL', 'NEEDS_REVIEW'] as const;
export const APPOINT_STATUSES = ['SCHEDULED', 'COMPLETED', 'CANCELLED'] as const;
export const REMIND_STATUSES = ['PENDING', 'DONE', 'CANCELLED'] as const;

export const SECTION_STATUSES: Partial<Record<ClinicRecordSection, readonly string[]>> = {
  treat: TREAT_STATUSES,
  lab: LAB_STATUSES,
  appoint: APPOINT_STATUSES,
  remind: REMIND_STATUSES,
};

/** A full entry with no explicit status starts at the first one (the design's default option). */
export const DEFAULT_STATUS: Partial<Record<ClinicRecordSection, string>> = {
  treat: 'ONGOING',
  lab: 'PENDING',
  appoint: 'SCHEDULED',
  remind: 'PENDING',
};

/** Statuses the design counts as finished ("مكتمل / ملغى / تم / متوقف"). */
export const FINISHED_STATUSES = ['COMPLETED', 'CANCELLED', 'DONE', 'STOPPED'] as const;

/** Lab statuses whose result is not final: a shared record shows the test, not the values. */
export const LAB_UNFINISHED_STATUSES = ['PENDING', 'NEEDS_REVIEW'] as const;

/** Only appointments and reminders get the design's quick "تم / إلغاء" status buttons. */
export const STATUS_ACTION_SECTIONS: ReadonlySet<ClinicRecordSection> = new Set([
  'appoint',
  'remind',
]);

/** Sections with the design's "الحيوان / القطيع" field (optional herd link). */
export const ANIMAL_LINK_SECTIONS: ReadonlySet<ClinicRecordSection> = new Set([
  'vacc',
  'treat',
  'exam',
  'lab',
  'appoint',
  'rx',
]);

/** Sections whose design has a head count (`count`). */
export const HEAD_COUNT_SECTIONS: ReadonlySet<ClinicRecordSection> = new Set(['vacc', 'animals']);

/** Sections whose design has a time field. */
export const TIME_SECTIONS: ReadonlySet<ClinicRecordSection> = new Set(['appoint', 'remind']);

/** Sections whose design has a reminder / follow-up / next-dose date. */
export const REMINDER_SECTIONS: ReadonlySet<ClinicRecordSection> = new Set([
  'vacc',
  'treat',
  'exam',
  'notes',
]);

/** Sections whose full form carries a file (files: required). */
export const FILE_SECTIONS: ReadonlySet<ClinicRecordSection> = new Set(['lab', 'files']);

/** Never shared with the client, whatever the record's flag says. */
export const PRIVATE_RECORD_SECTIONS: ReadonlySet<ClinicRecordSection> = new Set(['notes']);

/** Lab fields that make up the result (need `clinic.medical.lab.result`). */
export const LAB_RESULT_DATA_KEYS = ['result', 'unit', 'reference', 'resultDate'] as const;

export const CLINIC_RECORD_ATTACHMENT_MIME = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
] as const;
export const CLINIC_RECORD_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

/** Upcoming window of the clinic's medical alerts and the client's "due" counters (design: 7 days). */
export const DUE_SOON_DAYS = 7;

export const ClinicMedicalPermission = {
  READ: 'clinic.medical.read',
  CREATE: 'clinic.medical.create',
  UPDATE: 'clinic.medical.update',
  DELETE: 'clinic.medical.delete',
  TREATMENT: 'clinic.medical.treatment.manage',
  VACCINATION: 'clinic.medical.vaccination.manage',
  LAB_REQUEST: 'clinic.medical.lab.request',
  LAB_RESULT: 'clinic.medical.lab.result',
  NOTES: 'clinic.medical.notes.read',
} as const;
export type ClinicMedicalPermissionKey =
  (typeof ClinicMedicalPermission)[keyof typeof ClinicMedicalPermission];

/** The extra permission a section's writes need on top of create / update / delete. */
export const SECTION_WRITE_PERMISSION: Partial<
  Record<ClinicRecordSection, ClinicMedicalPermissionKey>
> = {
  treat: ClinicMedicalPermission.TREATMENT,
  rx: ClinicMedicalPermission.TREATMENT,
  vacc: ClinicMedicalPermission.VACCINATION,
  remind: ClinicMedicalPermission.VACCINATION,
  lab: ClinicMedicalPermission.LAB_REQUEST,
  notes: ClinicMedicalPermission.NOTES,
};

export const ClinicRecordAuditAction = {
  CREATED: 'CLINIC_RECORD_CREATED',
  UPDATED: 'CLINIC_RECORD_UPDATED',
  STATUS_CHANGED: 'CLINIC_RECORD_STATUS_CHANGED',
  DELETED: 'CLINIC_RECORD_DELETED',
} as const;
export const ClinicRecordAuditEntity = { CLINIC_RECORD: 'CLINIC_CLIENT_RECORD' } as const;

export const ClinicRecordEvent = {
  /** A record became visible to the linked client (new shared record or now shared). */
  SHARED: 'clinic.client.record.shared',
} as const;
