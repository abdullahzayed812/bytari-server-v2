import type { ClinicClientKind } from './clinic-client.constants.js';
import type { ClinicRecordEntryMode, ClinicRecordSection } from './clinic-record.constants.js';
import type { SectionData } from './clinic-record.data.js';

export interface ClinicRecordRow {
  id: string;
  organization_id: string;
  clinic_client_id: string;
  section: string;
  entry_mode: string;
  title: string;
  details: string | null;
  record_date: string;
  record_time: string | null;
  reminder_date: string | null;
  status: string | null;
  head_count: number | null;
  animal_record_id: string | null;
  animal_label: string | null;
  data: unknown;
  shared: boolean;
  shared_at: Date | null;
  attachment_key: string | null;
  attachment_name: string | null;
  attachment_mime: string | null;
  attachment_size: number | null;
  created_by_user_id: string | null;
  created_by_name: string;
  updated_by_user_id: string | null;
  client_request_id: string | null;
  version: number;
  deleted_at: Date | null;
  deleted_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ClinicRecord {
  id: string;
  organizationId: string;
  clinicClientId: string;
  section: ClinicRecordSection;
  entryMode: ClinicRecordEntryMode;
  title: string;
  details: string | null;
  date: string;
  time: string | null;
  reminderDate: string | null;
  status: string | null;
  headCount: number | null;
  animalRecordId: string | null;
  animalLabel: string | null;
  data: SectionData;
  shared: boolean;
  sharedAt: Date | null;
  attachment: { key: string; name: string | null; mime: string; size: number } | null;
  createdByUserId: string | null;
  createdByName: string;
  updatedByUserId: string | null;
  clientRequestId: string | null;
  version: number;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toClinicRecord(row: ClinicRecordRow): ClinicRecord {
  const data =
    row.data && typeof row.data === 'object' && !Array.isArray(row.data)
      ? (row.data as SectionData)
      : {};
  return {
    id: row.id,
    organizationId: row.organization_id,
    clinicClientId: row.clinic_client_id,
    section: row.section as ClinicRecordSection,
    entryMode: row.entry_mode as ClinicRecordEntryMode,
    title: row.title,
    details: row.details,
    date: row.record_date,
    time: row.record_time,
    reminderDate: row.reminder_date,
    status: row.status,
    headCount: row.head_count,
    animalRecordId: row.animal_record_id,
    animalLabel: row.animal_label,
    data,
    shared: row.shared,
    sharedAt: row.shared_at,
    attachment:
      row.attachment_key && row.attachment_mime && row.attachment_size
        ? {
            key: row.attachment_key,
            name: row.attachment_name,
            mime: row.attachment_mime,
            size: row.attachment_size,
          }
        : null,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
    updatedByUserId: row.updated_by_user_id,
    clientRequestId: row.client_request_id,
    version: row.version,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Attachment metadata as sent to an app: never the storage key, never a URL (fetched per request). */
export interface RecordAttachmentDTO {
  name: string | null;
  mimeType: string;
  size: number;
}

/** Clinic-side record. */
export interface ClinicRecordDTO {
  id: string;
  clientId: string;
  section: ClinicRecordSection;
  entryMode: ClinicRecordEntryMode;
  title: string;
  details: string | null;
  date: string;
  time: string | null;
  reminderDate: string | null;
  status: string | null;
  headCount: number | null;
  animal: { recordId: string | null; label: string | null } | null;
  data: SectionData;
  shared: boolean;
  attachment: RecordAttachmentDTO | null;
  createdBy: { userId: string | null; name: string };
  createdAt: string;
  updatedAt: string;
  edited: boolean;
  version: number;
}

/**
 * Client-side (breeder / field owner viewer) record: read-only, no user ids,
 * no version. An unfinished lab result is withheld (`resultWithheld`).
 */
export interface ViewerRecordDTO {
  id: string;
  section: ClinicRecordSection;
  entryMode: ClinicRecordEntryMode;
  title: string;
  details: string | null;
  date: string;
  time: string | null;
  reminderDate: string | null;
  status: string | null;
  headCount: number | null;
  animalLabel: string | null;
  data: SectionData;
  attachment: RecordAttachmentDTO | null;
  createdByName: string;
  createdAt: string;
  resultWithheld: boolean;
}

/** The design's section summary ("v27-stats"), computed over every visible record. */
export interface SectionStats {
  total: number;
  shared: number;
  withAttachment: number;
  headCount: number;
  /** vacc: next dose on or after today. */
  upcomingDoses: number;
  /** treat: not finished. */
  active: number;
  /** appoint / remind: not finished and dated today or later. */
  upcoming: number;
  /** appoint / remind: COMPLETED / DONE. */
  completed: number;
  /** lab: PENDING. */
  pending: number;
  /** notes: IMPORTANT / URGENT. */
  important: number;
}

/** One row of the clinic-wide "التحاليل" page (breeders + fields). */
export interface ClinicLabRowDTO {
  id: string;
  client: { id: string; kind: ClinicClientKind; name: string; archived: boolean };
  title: string;
  date: string;
  status: string | null;
  animalLabel: string | null;
  hasAttachment: boolean;
}

/** One row of the clinic's "التنبيهات الطبية" (appointments / reminders due within 7 days). */
export interface ClinicDueRowDTO {
  id: string;
  section: 'appoint' | 'remind';
  client: { id: string; kind: ClinicClientKind; name: string };
  title: string;
  date: string;
  time: string | null;
  status: string | null;
}

/** Client viewer: unread (new shared since last open) + due within 7 days, per section. */
export interface ViewerSectionCounter {
  section: ClinicRecordSection;
  unread: number;
  due: number;
  /** Records the viewer can see in the section (shown under the org-card tile). */
  total: number;
}

export interface ClinicRecordWriteInput {
  title?: string;
  details?: string | null;
  date?: string;
  time?: string | null;
  reminderDate?: string | null;
  status?: string | null;
  headCount?: number | null;
  animalRecordId?: string | null;
  animalLabel?: string | null;
  data?: Record<string, unknown>;
  shared?: boolean;
  /** `undefined` = keep, `null` = remove, a key = (re)place. */
  attachment?: { storageKey: string; name?: string | null } | null;
}

export interface ClinicRecordCreateInput extends ClinicRecordWriteInput {
  section: ClinicRecordSection;
  entryMode: ClinicRecordEntryMode;
  title: string;
  date: string;
  clientRequestId?: string;
}

export interface ClinicRecordUpdateInput extends ClinicRecordWriteInput {
  expectedVersion: number;
}
