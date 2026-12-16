import type {
  ClinicClientArchiveReason,
  ClinicClientKind,
  ClinicClientLinkStatus,
  OfficeCustomerType,
} from './clinic-client.constants.js';
import type { SectionSetting } from './clinic-client.sections.js';

export interface ClinicClientRow {
  id: string;
  organization_id: string;
  kind: string;
  display_name: string;
  phone: string | null;
  address: string | null;
  animal_types: string | null;
  customer_type?: string | null;
  clinic_note: string | null;
  photo_key: string | null;
  linked_user_id: string | null;
  farm_organization_id: string | null;
  link_status: string;
  link_requested_at: Date | null;
  link_responded_at: Date | null;
  left_at: Date | null;
  archived_at: Date | null;
  archived_by_user_id: string | null;
  archive_reason: string | null;
  sections: unknown;
  first_linked_at: Date | null;
  shared_history_from: Date | null;
  field_manage_allowed?: boolean;
  field_manage_allowed_at?: Date | null;
  created_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ClinicClient {
  id: string;
  organizationId: string;
  kind: ClinicClientKind;
  displayName: string;
  phone: string | null;
  address: string | null;
  animalTypes: string | null;
  /** CUSTOMER only — the design's "نوع المستخدم". */
  customerType: OfficeCustomerType | null;
  clinicNote: string | null;
  photoKey: string | null;
  linkedUserId: string | null;
  farmOrganizationId: string | null;
  linkStatus: ClinicClientLinkStatus;
  linkRequestedAt: Date | null;
  linkRespondedAt: Date | null;
  leftAt: Date | null;
  archivedAt: Date | null;
  archiveReason: ClinicClientArchiveReason | null;
  /** Stored override, un-normalized (`null` = clinic default). */
  sections: unknown;
  /** First accepted link ever (a later acceptance is a re-link). */
  firstLinkedAt: Date | null;
  /**
   * Re-link cutoff: the client viewer only shows records shared at or after
   * this instant (`null` = everything shared during the first link).
   */
  sharedHistoryFrom: Date | null;
  /** FIELD only — the farm owner lets this clinic's vets manage the field ("إدارة الحقل"). */
  fieldManageAllowed: boolean;
  fieldManageAllowedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toClinicClient(row: ClinicClientRow): ClinicClient {
  return {
    id: row.id,
    organizationId: row.organization_id,
    kind: row.kind as ClinicClientKind,
    displayName: row.display_name,
    phone: row.phone,
    address: row.address,
    animalTypes: row.animal_types,
    customerType: (row.customer_type ?? null) as OfficeCustomerType | null,
    clinicNote: row.clinic_note,
    photoKey: row.photo_key,
    linkedUserId: row.linked_user_id,
    farmOrganizationId: row.farm_organization_id,
    linkStatus: row.link_status as ClinicClientLinkStatus,
    linkRequestedAt: row.link_requested_at,
    linkRespondedAt: row.link_responded_at,
    leftAt: row.left_at,
    archivedAt: row.archived_at,
    archiveReason: row.archive_reason as ClinicClientArchiveReason | null,
    sections: row.sections,
    firstLinkedAt: row.first_linked_at ?? null,
    sharedHistoryFrom: row.shared_history_from ?? null,
    fieldManageAllowed: row.field_manage_allowed === true,
    fieldManageAllowedAt: row.field_manage_allowed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Live farm projection for a FIELD (read from the farm, never copied). */
export interface LinkedFarmRef {
  id: string;
  name: string;
  publicCode: string;
  species: string | null;
  address: string | null;
  phone: string | null;
  ownerUserId: string;
  imageKey: string | null;
}

/** Live account projection for a linked / pending BREEDER. */
export interface LinkedUserRef {
  id: string;
  name: string;
  /** The user's public ID — only once the link is accepted (the design's "ID: …" badge). */
  publicCode: string | null;
}

/** Clinic-side DTO (holds the internal clinic note — never sent to a client). */
export interface ClinicClientDTO {
  id: string;
  kind: ClinicClientKind;
  displayName: string;
  phone: string | null;
  address: string | null;
  animalTypes: string | null;
  customerType: OfficeCustomerType | null;
  clinicNote: string | null;
  photoUrl: string | null;
  linkStatus: ClinicClientLinkStatus;
  linkedUser: LinkedUserRef | null;
  contactUserId: string | null;
  farm: {
    id: string;
    name: string;
    publicCode: string;
    species: string | null;
  } | null;
  /**
   * FIELD only: the farm owner currently allows this clinic to manage the
   * field (LINKED, not archived) — "إدارة الحقل" joins the vet to the farm.
   */
  fieldManageAllowed: boolean;
  archivedAt: string | null;
  archiveReason: ClinicClientArchiveReason | null;
  /** Effective layout (override or clinic default), normalized. */
  sections: SectionSetting[];
  sectionsCustomized: boolean;
  createdAt: string;
}

/**
 * Client-side ("عياداتي" / "عيادات الحقل") DTO — the clinic as the client sees
 * it. Only shared, unlocked sections; no clinic note, no other client data.
 */
export interface ClientRelationDTO {
  relationId: string;
  kind: ClinicClientKind;
  linkStatus: ClinicClientLinkStatus;
  /** The organization (a clinic, or an office for CUSTOMER relations). */
  clinic: {
    id: string;
    name: string;
    type: string;
    address: string | null;
    phone: string | null;
    logoUrl: string | null;
  };
  /** FIELD only — which of the caller's farms this relationship is about. */
  farm: { id: string; name: string; publicCode: string } | null;
  /** FIELD only — the owner's "allow this clinic to manage the field" switch. */
  fieldManageAllowed: boolean;
  sections: SectionSetting[];
  requestedAt: string | null;
  leftAt: string | null;
  /** Ended by the clinic (archived) or by the client (left) — read-only "previous clinic". */
  previous: boolean;
}

export interface ClinicClientListFilter {
  kind: ClinicClientKind;
  archived: boolean;
  search?: string;
  page: number;
  pageSize: number;
}

export interface CreateBreederInput {
  displayName: string;
  phone: string;
  address: string;
  animalTypes: string;
  clinicNote?: string | null;
}

/** V47 "إضافة زبون بدون حساب": name + type required, phone / address optional. */
export interface CreateCustomerInput {
  displayName: string;
  customerType: OfficeCustomerType;
  phone?: string | null;
  address?: string | null;
  clinicNote?: string | null;
  /** The office confirmed a second person shares a phone already on file. */
  allowDuplicatePhone?: boolean;
}

export type UpdateClinicClientInput = Partial<CreateBreederInput> & {
  customerType?: OfficeCustomerType;
};
