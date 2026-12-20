import { z } from 'zod';
import { paginationQuerySchema } from '../../../shared/http/pagination.js';
import { linkUrlSchema } from '../../../shared/validation/link-url.js';
import {
  BODY_MAX,
  DEVICE_PLATFORMS,
  NOTIFICATION_TYPES,
  NOTIFICATION_VIDEO_LINK_KEYS,
  PET_CARE_SECTION_KEYS,
  PUSH_DATA_MAX_KEYS,
  SYNDICATE_REPLY_KINDS,
  TITLE_MAX,
} from '../domain/notification.constants.js';

export const notificationIdParamSchema = z.object({ notificationId: z.string().uuid() });
export const deviceIdParamSchema = z.object({ deviceId: z.string().uuid() });

export const listNotificationsQuerySchema = paginationQuerySchema.extend({
  read: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  type: z.enum(NOTIFICATION_TYPES).optional(),
  relationId: z.string().uuid().optional(),
});

/** `POST /notifications/read-all` — optionally only one client relationship's alerts. */
export const markAllReadBodySchema = z
  .object({ relationId: z.string().uuid().optional() })
  .strict()
  .default({});
export type MarkAllReadBody = z.infer<typeof markAllReadBodySchema>;

/** `userId` is NEVER accepted — device ownership is always `req.auth`. */
export const registerDeviceBodySchema = z
  .object({
    token: z.string().trim().min(10).max(4096),
    platform: z.enum(DEVICE_PLATFORMS),
    deviceId: z.string().trim().min(1).max(200).nullable().optional(),
    appVersion: z.string().trim().min(1).max(50).nullable().optional(),
  })
  .strict();

export const updatePreferencesBodySchema = z.object({ pushEnabled: z.boolean() }).strict();

const stringData = z
  .record(z.string().max(200))
  .refine((d) => Object.keys(d).length <= PUSH_DATA_MAX_KEYS, {
    message: `data may have at most ${PUSH_DATA_MAX_KEYS} keys`,
  });

export const adminNotificationBodySchema = z
  .object({
    target: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('USER'), userId: z.string().uuid() }).strict(),
      z
        .object({ kind: z.literal('ROLE'), roleKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/) })
        .strict(),
      z.object({ kind: z.literal('ALL') }).strict(),
    ]),
    type: z.enum(NOTIFICATION_TYPES),
    title: z.string().trim().min(1).max(TITLE_MAX),
    body: z.string().trim().min(1).max(BODY_MAX),
    data: stringData.optional(),
    imageStorageKey: z.string().trim().min(1).max(1000).nullable().optional(),
    linkUrl: linkUrlSchema.nullable().optional(),
  })
  .strict();

export const adminBroadcastImageUploadUrlBodySchema = z
  .object({
    filename: z.string().trim().min(1).max(255),
    mimeType: z.string().trim().min(1).max(100),
    size: z.number().int().positive(),
  })
  .strict();
export type AdminBroadcastImageUploadUrlBody = z.infer<
  typeof adminBroadcastImageUploadUrlBodySchema
>;

export const petAnimalIdParamSchema = z.object({ animalId: z.string().uuid() }).strict();
export const petSectionSeenBodySchema = z
  .object({ section: z.enum(PET_CARE_SECTION_KEYS) })
  .strict();
export type PetSectionSeenBody = z.infer<typeof petSectionSeenBodySchema>;

export const syndicateRepliesSeenBodySchema = z
  .object({ kind: z.enum(SYNDICATE_REPLY_KINDS) })
  .strict();
export type SyndicateRepliesSeenBody = z.infer<typeof syndicateRepliesSeenBodySchema>;

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;
export type RegisterDeviceBody = z.infer<typeof registerDeviceBodySchema>;
export type UpdatePreferencesBody = z.infer<typeof updatePreferencesBodySchema>;
export type AdminNotificationBody = z.infer<typeof adminNotificationBodySchema>;

export const videoLinkKeyParamSchema = z
  .object({ key: z.enum(NOTIFICATION_VIDEO_LINK_KEYS) })
  .strict();

export const setVideoLinkBodySchema = z.object({ url: linkUrlSchema }).strict();

export type VideoLinkKeyParam = z.infer<typeof videoLinkKeyParamSchema>;
export type SetVideoLinkBody = z.infer<typeof setVideoLinkBodySchema>;
