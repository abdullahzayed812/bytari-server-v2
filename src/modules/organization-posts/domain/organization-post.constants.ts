/**
 * Clinic Dashboard V36 "إدارة المنشورات" — clinic posts (text, images, videos
 * and files) published on the public clinic profile.
 */
export const OrganizationPostPermission = { MANAGE: 'organization.post.manage' } as const;

/** Only clinics have posts (V36); the V47 office design has none. */
export const POST_ORGANIZATION_TYPES = ['CLINIC'] as const;

export const POST_STATUSES = ['DRAFT', 'PUBLISHED'] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

/** The management list's tabs: الكل / المنشورة / المسودات / المثبتة. */
export const POST_FILTERS = ['ALL', 'PUBLISHED', 'DRAFT', 'PINNED'] as const;
export type PostFilter = (typeof POST_FILTERS)[number];

export const POST_TITLE_MAX = 140;
export const POST_BODY_MAX = 10_000;
/** V36: "حتى 8 ملفات". */
export const POST_MEDIA_MAX = 8;

export const POST_MEDIA_KINDS = ['IMAGE', 'VIDEO', 'FILE'] as const;
export type PostMediaKind = (typeof POST_MEDIA_KINDS)[number];

/** MIME allow-list per kind — checked on the declared type at presign and on the stored (sniffed) type at save. */
export const POST_MEDIA_MIME: Record<PostMediaKind, readonly string[]> = {
  IMAGE: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  VIDEO: ['video/mp4', 'video/quicktime', 'video/3gpp', 'video/webm'],
  FILE: [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
  ],
};

/** V36: "50 ميغابايت للملف" (images stay at the chat ceiling). */
export const POST_MEDIA_MAX_BYTES: Record<PostMediaKind, number> = {
  IMAGE: 10 * 1024 * 1024,
  VIDEO: 50 * 1024 * 1024,
  FILE: 20 * 1024 * 1024,
};

/** A comment's text cap (DB CHECK `chk_org_post_comments_body`). */
export const POST_COMMENT_MAX = 1000;

export const POST_MEDIA_UPLOAD_TTL_SECONDS = 600;
export const POST_MEDIA_URL_TTL_SECONDS = 3600;

export const OrganizationPostAuditAction = {
  POST_CREATED: 'ORGANIZATION_POST_CREATED',
  POST_UPDATED: 'ORGANIZATION_POST_UPDATED',
  POST_PUBLISHED: 'ORGANIZATION_POST_PUBLISHED',
  POST_PINNED: 'ORGANIZATION_POST_PINNED',
  POST_UNPINNED: 'ORGANIZATION_POST_UNPINNED',
  POST_DELETED: 'ORGANIZATION_POST_DELETED',
  /** A comment removed — by the clinic (moderation) or by its own author. */
  COMMENT_DELETED: 'ORGANIZATION_POST_COMMENT_DELETED',
  /** The clinic replied to a comment under its own name (the actor is kept here). */
  COMMENT_REPLIED: 'ORGANIZATION_POST_COMMENT_REPLIED',
} as const;

export const OrganizationPostAuditEntity = { POST: 'ORGANIZATION_POST' } as const;

export const OrganizationPostEvent = {
  PUBLISHED: 'organization.post.published',
  /** Someone commented on a clinic post — the clinic owner is told (ids only). */
  COMMENTED: 'organization.post.commented',
  /** The clinic replied to a comment — the comment's author is told (ids only). */
  COMMENT_REPLIED: 'organization.post.comment.replied',
} as const;
