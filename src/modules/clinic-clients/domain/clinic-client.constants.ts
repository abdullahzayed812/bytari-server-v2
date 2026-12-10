/**
 * Clinic Dashboard V36 — breeders ("المربون") and fields ("الحقول").
 *
 * TypeScript sets here + Zod schemas + the Postgres CHECK constraints in
 * `20261210010000_clinic_clients` encode the same closed sets.
 */
export const CLINIC_CLIENT_KINDS = ['BREEDER', 'FIELD'] as const;
export type ClinicClientKind = (typeof CLINIC_CLIENT_KINDS)[number];

/**
 * - UNLINKED  — a manual breeder with no app account (BREEDER only).
 * - PENDING   — the clinic asked an account / a farm owner to link; not yet accepted.
 * - LINKED    — accepted: the client sees the shared sections in their viewer.
 * - DECLINED  — the farm owner refused (FIELD; a refused BREEDER goes back to UNLINKED).
 * - LEFT      — the client left the clinic; history stays, re-linking needs a new acceptance.
 */
export const CLINIC_CLIENT_LINK_STATUSES = [
  'UNLINKED',
  'PENDING',
  'LINKED',
  'DECLINED',
  'LEFT',
] as const;
export type ClinicClientLinkStatus = (typeof CLINIC_CLIENT_LINK_STATUSES)[number];

/** CLINIC = archived by the clinic (restorable); CLIENT_LEFT / LINK_DECLINED = by the other side. */
export const CLINIC_CLIENT_ARCHIVE_REASONS = ['CLINIC', 'CLIENT_LEFT', 'LINK_DECLINED'] as const;
export type ClinicClientArchiveReason = (typeof CLINIC_CLIENT_ARCHIVE_REASONS)[number];

/**
 * The section catalogue of a breeder / field profile, in the design's default
 * order. `owner_*` sections exist only in the client's viewer (always active,
 * never a clinic shortcut); `finpay` / `finbill` are clinic actions.
 */
export const CLINIC_CLIENT_SECTION_KEYS = [
  'contact',
  'vacc',
  'treat',
  'debt',
  'animals',
  'exam',
  'lab',
  'appoint',
  'remind',
  'rx',
  'files',
  'notes',
  'finitems',
  'finreceipts',
  'finpay',
  'finstatement',
  'finbill',
  'owner_payments',
  'owner_info',
  'owner_catalog',
  'owner_alerts',
  'owner_orders',
] as const;
export type ClinicClientSectionKey = (typeof CLINIC_CLIENT_SECTION_KEYS)[number];

/** Viewer-only sections (the client's own view of the clinic). */
export const OWNER_ONLY_SECTIONS: ReadonlySet<ClinicClientSectionKey> = new Set([
  'owner_payments',
  'owner_info',
  'owner_catalog',
  'owner_alerts',
  'owner_orders',
]);

/**
 * Never shared, whatever the settings say (server-enforced on save AND read):
 * a free breeder never sees the medical sections ("للعيادة فقط"); internal
 * notes and the clinic's payment / receipt actions stay with the clinic for both.
 */
export const LOCKED_SECTIONS: Record<ClinicClientKind, ReadonlySet<ClinicClientSectionKey>> = {
  BREEDER: new Set([
    'animals',
    'vacc',
    'treat',
    'exam',
    'lab',
    'rx',
    'files',
    'notes',
    'finpay',
    'finbill',
  ]),
  FIELD: new Set(['notes', 'finpay', 'finbill']),
};

/** At most 4 shortcuts on the collapsed card. */
export const MAX_QUICK_SECTIONS = 4;

/** Scope of a section-settings save (design: "هذا المربي / الجميع / مستقبلاً"). */
export const SECTION_SETTINGS_SCOPES = ['one', 'all', 'future', 'allfuture'] as const;
export type SectionSettingsScope = (typeof SECTION_SETTINGS_SCOPES)[number];

export const ClinicClientAuditAction = {
  CLINIC_CLIENT_CREATED: 'CLINIC_CLIENT_CREATED',
  CLINIC_CLIENT_UPDATED: 'CLINIC_CLIENT_UPDATED',
  CLINIC_CLIENT_LINK_REQUESTED: 'CLINIC_CLIENT_LINK_REQUESTED',
  CLINIC_CLIENT_LINK_CANCELLED: 'CLINIC_CLIENT_LINK_CANCELLED',
  CLINIC_CLIENT_LINK_ACCEPTED: 'CLINIC_CLIENT_LINK_ACCEPTED',
  CLINIC_CLIENT_LINK_DECLINED: 'CLINIC_CLIENT_LINK_DECLINED',
  CLINIC_CLIENT_LEFT: 'CLINIC_CLIENT_LEFT',
  CLINIC_CLIENT_ARCHIVED: 'CLINIC_CLIENT_ARCHIVED',
  CLINIC_CLIENT_RESTORED: 'CLINIC_CLIENT_RESTORED',
  CLINIC_CLIENT_SECTIONS_UPDATED: 'CLINIC_CLIENT_SECTIONS_UPDATED',
} as const;

export const ClinicClientAuditEntity = { CLINIC_CLIENT: 'CLINIC_CLIENT' } as const;

/** Domain events, published after commit. */
export const ClinicClientEvent = {
  LINK_REQUESTED: 'clinic.client.link.requested',
  LINK_ACCEPTED: 'clinic.client.link.accepted',
  LINK_DECLINED: 'clinic.client.link.declined',
  LEFT: 'clinic.client.left',
} as const;
