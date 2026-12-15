import { randomUUID } from 'node:crypto';
import path from 'node:path';

/**
 * Storage key conventions. Keys are `/`-delimited, lowercase, no leading slash.
 * Grouping by domain keeps lifecycle rules (e.g. retention on medical
 * attachments) easy to target later.
 */
export const StoragePrefix = {
  contentFiles: 'content',
  books: 'content/books',
  magazines: 'content/magazines',
  articles: 'content/articles',
  tipCovers: 'content/tips',
  animalImages: 'animals',
  userUploads: 'users',
  userAvatars: 'users/avatars',
  organizationFiles: 'organizations',
  medicalAttachments: 'medical-records',
  /**
   * Breeder / field medical record files — private, always
   * `clinic-client-records/<organizationId>/<clientId>/…`, served only via
   * short-lived signed URLs after a scope check.
   */
  clinicClientRecords: 'clinic-client-records',
  veterinarianDocuments: 'veterinarians/documents',
  advertisements: 'advertisements',
  /** Admin-managed images of the home-page section cards. Public. */
  homeSectionImages: 'home-sections',
  consultationAttachments: 'consultations/attachments',
  inquiryAttachments: 'inquiries/attachments',
  /** "تواصل معنا" (admin ↔ user) message photos — private, served via signed URLs only. */
  supportAttachments: 'support/attachments',
  poultryOfferImages: 'market/poultry-offers',
  eggOfferImages: 'market/egg-offers',
  hatcheryOfferImages: 'market/hatchery-offers',
  petOwnerStoreProducts: 'pet-owner-store/products',
  petOwnerStoreCategories: 'pet-owner-store/categories',
  veterinarianStoreProducts: 'veterinarian-store/products',
  veterinarianStoreCategories: 'veterinarian-store/categories',
  vetServiceImages: 'vet-services',
  vetJobAttachments: 'vet-jobs',
  vetCourseImages: 'vet-courses',
  syndicateLogos: 'syndicates/logos',
  syndicateAnnouncementImages: 'syndicates/announcements',
  syndicateSubmissionAttachments: 'syndicates/submissions',
  veterinaryStoreProductImages: 'veterinary-store/products',
  veterinaryOfficeProductImages: 'veterinary-office/products',
  organizationBroadcastImages: 'organizations/broadcasts',
  /** Clinic posts media — `organization-posts/<organizationId>/…`, served via signed URLs. */
  organizationPosts: 'organization-posts',
  /** Admin broadcast photos — key kept in `notifications.data.imageKey`, resolved per read. */
  adminBroadcastImages: 'notifications/broadcasts',
  organizationLicenseDocuments: 'organizations/license-documents',
  /** Private chat media — always `chat/attachments/<conversationId>/…`, served only via signed URLs. */
  chatAttachments: 'chat/attachments',
  misc: 'misc',
} as const;

/**
 * Normalise a key: `\` → `/`, collapse empty segments, and drop `.` / `..`
 * segments so a key can never traverse outside its intended prefix.
 */
export function sanitizeKey(key: string): string {
  const normalized = key
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    .join('/');
  if (!normalized) throw new Error('Storage key cannot be empty');
  return normalized;
}

/**
 * Build a collision-resistant key: `<prefix>/<yyyy>/<mm>/<uuid><ext>`.
 * `originalName` is used only to preserve a sensible file extension.
 */
export function buildObjectKey(prefix: string, originalName?: string): string {
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const ext = originalName ? path.extname(originalName).toLowerCase().slice(0, 12) : '';
  return sanitizeKey(`${prefix}/${yyyy}/${mm}/${randomUUID()}${ext}`);
}
