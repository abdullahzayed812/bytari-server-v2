/**
 * Phase 15 — centralized notification-type catalogue. Handlers, policies and
 * validation reference these; no string literals scattered elsewhere. The set
 * is extensible — a future phase adds entries + a policy branch without
 * touching persistence.
 */
export const NOTIFICATION_TYPES = [
  // account
  'ACCOUNT_STATUS_CHANGED',
  /** A pet owner finished registration (email verified) — welcome + optional video. */
  'PET_OWNER_REGISTRATION_COMPLETED',
  // veterinarian approval workflow
  'VETERINARIAN_APPLICATION_SUBMITTED',
  'VETERINARIAN_APPROVED',
  'VETERINARIAN_REJECTED',
  // organizations
  'ORGANIZATION_SUBMITTED',
  'ORGANIZATION_APPROVED',
  'ORGANIZATION_REJECTED',
  'ORGANIZATION_SUSPENDED',
  'ORGANIZATION_ACTIVATED',
  'ORGANIZATION_DEACTIVATED',
  'ORGANIZATION_MEMBER_ADDED',
  'ORGANIZATION_MEMBER_REMOVED',
  'ORGANIZATION_ROLE_CHANGED',
  'ORGANIZATION_SUPERVISOR_ASSIGNED',
  // organization subscription (FARM / VETERINARY_OFFICE / CLINIC)
  'SUBSCRIPTION_UPDATED',
  'SUBSCRIPTION_EXPIRING',
  'SUBSCRIPTION_EXPIRED',
  'SUBSCRIPTION_RENEWAL_REQUESTED',
  'SUBSCRIPTION_RENEWAL_APPROVED',
  'SUBSCRIPTION_RENEWAL_REJECTED',
  // farms
  'FARM_MEMBER_JOINED',
  'FARM_APPOINTMENT_CREATED',
  'FARM_APPOINTMENT_ASSIGNED',
  'FARM_APPOINTMENT_DUE',
  // poultry market traders
  'TRADER_APPLICATION_SUBMITTED',
  'TRADER_APPROVED',
  'TRADER_REJECTED',
  'TRADER_SUSPENDED',
  'TRADER_REACTIVATED',
  // system supervisors
  'SYSTEM_SUPERVISOR_ASSIGNED',
  // chat
  'CHAT_MESSAGE_RECEIVED',
  // consultations
  'CONSULTATION_CREATED',
  'CONSULTATION_MESSAGE_RECEIVED',
  'CONSULTATION_CLOSED',
  'CONSULTATION_REOPENED',
  // inquiries
  'INQUIRY_CREATED',
  'INQUIRY_MESSAGE_RECEIVED',
  'INQUIRY_CLOSED',
  'INQUIRY_REOPENED',
  // support messages ("تواصل معنا")
  'SUPPORT_CREATED',
  'SUPPORT_MESSAGE_RECEIVED',
  'SUPPORT_CLOSED',
  // Veterinary Services marketplace
  'VET_SERVICE_LISTING_SUBMITTED',
  'VET_SERVICE_LISTING_APPROVED',
  'VET_SERVICE_LISTING_REJECTED',
  'VET_SERVICE_REQUEST_SUBMITTED',
  'VET_SERVICE_REQUEST_APPROVED',
  'VET_SERVICE_REQUEST_REJECTED',
  'VET_SERVICE_OFFER_RECEIVED',
  'VET_SERVICE_OFFER_ACCEPTED',
  'VET_SERVICE_OFFER_REJECTED',
  'VET_SERVICE_LISTING_REQUEST_RECEIVED',
  'VET_SERVICE_LISTING_REQUEST_ACCEPTED',
  'VET_SERVICE_LISTING_REQUEST_REJECTED',
  'VET_SERVICE_DEAL_COMPLETED',
  // Veterinarian Courses & Seminars
  'VET_COURSE_SUBMITTED',
  'VET_COURSE_APPROVED',
  'VET_COURSE_REJECTED',
  'VET_COURSE_REGISTRATION_CONFIRMED',
  'VET_COURSE_REGISTRATION_RECEIVED',
  'VET_COURSE_REGISTRATION_APPROVED',
  'VET_COURSE_REGISTRATION_REJECTED',
  'VET_COURSE_CAPACITY_REACHED',
  'VET_COURSE_CANCELLED',
  // Veterinary Jobs
  'VET_JOB_OFFER_SUBMITTED',
  'VET_JOB_OFFER_APPROVED',
  'VET_JOB_OFFER_REJECTED',
  'VET_JOB_SEEKER_PROFILE_SUBMITTED',
  'VET_JOB_SEEKER_PROFILE_APPROVED',
  'VET_JOB_SEEKER_PROFILE_REJECTED',
  'VET_JOB_APPLICATION_RECEIVED',
  'VET_JOB_APPLICATION_ACCEPTED',
  'VET_JOB_APPLICATION_REJECTED',
  // platform stores (Pet Owner store / Veterinarian store) orders
  'STORE_ORDER_PLACED',
  'STORE_ORDER_STATUS_CHANGED',
  // Clinic / Veterinary Office stores: the customer's "order received"
  // confirmation, and a status change the seller side must know about.
  // (STORE_ORDER_PLACED / STORE_ORDER_STATUS_CHANGED are reused with
  // `data.store = 'ORGANIZATION'`.)
  'STORE_ORDER_SUBMITTED',
  'STORE_ORDER_UPDATED',
  // Veterinary Syndicates / Unions
  'SYNDICATE_ANNOUNCEMENT_PUBLISHED',
  'SYNDICATE_SUBMISSION_CREATED',
  'SYNDICATE_SUBMISSION_RESPONDED',
  'SYNDICATE_MEMBER_REGISTERED',
  // content (catalogue entry only — no automatic broadcast; used by admin sends)
  'CONTENT_PUBLISHED',
  // animal lifecycle publications (lost / adoption / mating) — moderation
  'PUBLICATION_SUBMITTED',
  'PUBLICATION_APPROVED',
  'PUBLICATION_REJECTED',
  // animal lifecycle publications — viewer interactions
  'PUBLICATION_ADOPTION_REQUESTED',
  'PUBLICATION_MATING_REQUESTED',
  'PUBLICATION_SIGHTING_REPORTED',
  // animal ownership transfer requests
  'TRANSFER_REQUEST_RECEIVED',
  'TRANSFER_REQUEST_ACCEPTED',
  'TRANSFER_REQUEST_REJECTED',
  // clinic appointments (Pet Owner ↔ Clinic booking)
  'CLINIC_APPOINTMENT_REQUESTED',
  'CLINIC_APPOINTMENT_CONFIRMED',
  'CLINIC_APPOINTMENT_REJECTED',
  'CLINIC_APPOINTMENT_RESCHEDULE_PROPOSED',
  'CLINIC_APPOINTMENT_CANCELLED',
  'CLINIC_APPOINTMENT_COMPLETED',
  // clinic-created appointment + "send reminder" (legacy clinic dashboard)
  'CLINIC_APPOINTMENT_CREATED',
  'CLINIC_APPOINTMENT_REMINDER',
  // clinic veterinary care → the pet owner (legacy owner notifications)
  'VACCINATION_ADDED',
  'VACCINATION_DUE',
  'REMINDER_ADDED',
  'REMINDER_DUE',
  // Retired: medical records are clinic-private, the owner is no longer told
  // about them. Kept so historical notification rows stay valid.
  'MEDICAL_RECORD_ADDED',
  // Clinic Dashboard V36 — breeders / fields relationships
  /** A clinic linked the account (breeder) or the farm owner's field — immediate, no acceptance. */
  'CLINIC_LINK_REQUESTED',
  /** → the clinic owner: the breeder / farm owner accepted, refused or left. */
  'CLINIC_LINK_ACCEPTED',
  'CLINIC_LINK_DECLINED',
  'CLINIC_CLIENT_LEFT',
  /** → the linked breeder / field owner: the clinic shared a record (no medical content in the push). */
  'CLINIC_RECORD_SHARED',
  /** → the clinic owner: the farm owner allowed / withdrew "إدارة الحقل" for the clinic. */
  'CLINIC_FIELD_MANAGE_CHANGED',
  /** → the clinic owner: someone commented on one of the clinic's posts (ids only). */
  'ORGANIZATION_POST_COMMENTED',
  'ORGANIZATION_POST_COMMENT_REPLIED',
  // Veterinary Office Dashboard V47 — customers ("الزبائن")
  /** An office linked the account to its customer file — immediate, no acceptance. */
  'OFFICE_LINK_REQUESTED',
  /** → the office owner: the customer accepted, refused or left. */
  'OFFICE_LINK_ACCEPTED',
  'OFFICE_LINK_DECLINED',
  'OFFICE_CUSTOMER_LEFT',
  /** → the linked client: a debt / payment / correction was posted (ids only, no amounts). */
  'CLIENT_ACCOUNT_UPDATED',
  /** → the linked client: a debt reached its "موعد التسديد" still unpaid (ids only). */
  'CLIENT_ACCOUNT_DUE',
  /** → the organization's account staff: a client's debt is due today (ids only). */
  'CLIENT_ACCOUNT_DUE_ORG',
  // admin
  'ADMIN_ANNOUNCEMENT',
  // organization → its followers (Veterinary Office Dashboard "إرسال رسالة للمتابعين")
  'ORGANIZATION_BROADCAST',
  // a followed Veterinary Office added a new product
  'VETERINARY_OFFICE_PRODUCT_ADDED',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * Pet Details sections → the clinic pet-care notification types that mean
 * "something new here". The owner's per-section "new" badge is the count of
 * THEIR unread notifications of these types for the pet; opening a section
 * marks only that section's notifications read. Only the OWNER-VISIBLE kinds
 * (vaccinations, reminders) have a section.
 */
export const PET_CARE_SECTIONS = {
  vaccinations: ['VACCINATION_ADDED', 'VACCINATION_DUE'],
  reminders: ['REMINDER_ADDED', 'REMINDER_DUE'],
} as const satisfies Record<string, readonly NotificationType[]>;
export type PetCareSection = keyof typeof PET_CARE_SECTIONS;
export const PET_CARE_SECTION_KEYS = Object.keys(PET_CARE_SECTIONS) as [
  PetCareSection,
  ...PetCareSection[],
];

/** "طلباتي واستفساراتي" tabs — the syndicate submission kinds whose replies are badged. */
export const SYNDICATE_REPLY_KINDS = ['INQUIRY', 'REQUEST'] as const;
export type SyndicateReplyKind = (typeof SYNDICATE_REPLY_KINDS)[number];

export const DEVICE_PLATFORMS = ['ios', 'android', 'web'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

export const TITLE_MAX = 200;
export const BODY_MAX = 2000;

/** Admin broadcast recipient-selection kinds. */
export const ADMIN_TARGET_KINDS = ['USER', 'ROLE', 'ALL'] as const;
export type AdminTargetKind = (typeof ADMIN_TARGET_KINDS)[number];

/**
 * Hard cap on a single admin ROLE/ALL broadcast. Beyond this the request is
 * refused (`BROADCAST_TOO_LARGE`) — a durable queued job is the documented
 * future path (§20.4 / ARCHITECTURE §22).
 */
export const MAX_BROADCAST_RECIPIENTS = 5000;

/** FCM data payloads are string→string; keep them tiny (ids + type only). */
export const PUSH_DATA_MAX_KEYS = 12;

/** Global permission for admin broadcast. */
export const NOTIFICATION_ADMIN_SEND = 'notification.admin.send';

/**
 * Acceptance notifications that can carry an admin-managed video link
 * ("فيديو تعريفي"). The policy stamps `data.videoLinkKey`; the URL itself is
 * resolved on READ (`data.videoUrl`), so adding / changing / removing a link
 * in the admin panel applies to already-delivered notifications too.
 */
export const NOTIFICATION_VIDEO_LINK_KEYS = [
  'PET_OWNER_REGISTERED',
  'VETERINARIAN_APPROVED',
  'CLINIC_APPROVED',
  'VETERINARY_OFFICE_APPROVED',
  'POULTRY_FARM_APPROVED',
  'SHEEP_FARM_APPROVED',
  'CATTLE_FARM_APPROVED',
] as const;
export type NotificationVideoLinkKey = (typeof NOTIFICATION_VIDEO_LINK_KEYS)[number];

/**
 * Sentence shown with the video link (client copy, exact Arabic). Like the URL
 * it is NOT stored in the row: it is returned as `data.videoMessage` whenever a
 * link resolves on read, and appended to the push body only when a link exists
 * at dispatch time. Mirrored in mobile i18n `notifications.video.message`.
 */
export const NOTIFICATION_VIDEO_MESSAGE_AR = 'لقد أعددنا فيديو توضيحي لك، يمكنك الاطلاع عليه.';

/** The video-link key for an approved organization (farm species as in `termsKeyFor`). */
export function organizationApprovedVideoLinkKey(
  organizationType: string,
  farmSpecies: string | null,
): NotificationVideoLinkKey | null {
  if (organizationType === 'CLINIC') return 'CLINIC_APPROVED';
  if (organizationType === 'VETERINARY_OFFICE') return 'VETERINARY_OFFICE_APPROVED';
  if (organizationType === 'FARM') {
    if (farmSpecies === 'SHEEP') return 'SHEEP_FARM_APPROVED';
    if (farmSpecies === 'CATTLE') return 'CATTLE_FARM_APPROVED';
    return 'POULTRY_FARM_APPROVED';
  }
  return null;
}

export function isNotificationType(v: string): v is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(v);
}
