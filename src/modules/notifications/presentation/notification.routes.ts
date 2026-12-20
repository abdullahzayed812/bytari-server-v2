import { Router } from 'express';
import { asyncHandler } from '../../../shared/http/async-handler.js';
import { validate } from '../../../shared/http/validate.js';
import type { Container } from '../../../container.js';
import { NOTIFICATION_ADMIN_SEND } from '../domain/notification.constants.js';
import { NotificationController } from './notification.controller.js';
import { NotificationVideoLinkController } from './notification-video-link.controller.js';
import {
  adminNotificationBodySchema,
  adminBroadcastImageUploadUrlBodySchema,
  deviceIdParamSchema,
  listNotificationsQuerySchema,
  markAllReadBodySchema,
  notificationIdParamSchema,
  petAnimalIdParamSchema,
  petSectionSeenBodySchema,
  syndicateRepliesSeenBodySchema,
  registerDeviceBodySchema,
  setVideoLinkBodySchema,
  updatePreferencesBodySchema,
  videoLinkKeyParamSchema,
} from './notification.schemas.js';

/**
 * `/notifications*` — every route is authentication + ownership only. A user
 * reads / marks-read only THEIR OWN notifications (repository queries are
 * `recipient_user_id`-scoped → an unknown id is a 404, never another user's
 * row) and manages only their own device tokens.
 */
export function createNotificationRouter(c: Container): Router {
  const ctrl = new NotificationController(c.notificationService);
  const r = Router();
  r.use(c.authenticate);

  // devices (before `/:notificationId` so `/devices` is not swallowed)
  r.post(
    '/devices',
    validate({ body: registerDeviceBodySchema }),
    asyncHandler(ctrl.registerDevice),
  );
  r.get('/devices', asyncHandler(ctrl.listDevices));
  r.delete(
    '/devices/:deviceId',
    validate({ params: deviceIdParamSchema }),
    asyncHandler(ctrl.removeDevice),
  );

  // preferences
  r.get('/preferences', asyncHandler(ctrl.getPreferences));
  r.patch(
    '/preferences',
    validate({ body: updatePreferencesBodySchema }),
    asyncHandler(ctrl.updatePreferences),
  );

  // notifications
  r.get('/', validate({ query: listNotificationsQuerySchema }), asyncHandler(ctrl.list));
  r.get('/unread-count', asyncHandler(ctrl.unreadCount));
  r.post('/read-all', validate({ body: markAllReadBodySchema }), asyncHandler(ctrl.markAllRead));
  // Pet Details per-section "new" badges (the caller's own notifications only)
  r.get(
    '/pets/:animalId/unseen',
    validate({ params: petAnimalIdParamSchema }),
    asyncHandler(ctrl.petUnseen),
  );
  r.post(
    '/pets/:animalId/seen',
    validate({ params: petAnimalIdParamSchema, body: petSectionSeenBodySchema }),
    asyncHandler(ctrl.markPetSectionSeen),
  );
  // "طلباتي واستفساراتي" badge — unread syndicate replies to the caller's own submissions
  r.get('/syndicate-replies/unseen', asyncHandler(ctrl.syndicateRepliesUnseen));
  r.post(
    '/syndicate-replies/seen',
    validate({ body: syndicateRepliesSeenBodySchema }),
    asyncHandler(ctrl.markSyndicateRepliesSeen),
  );
  r.get(
    '/:notificationId',
    validate({ params: notificationIdParamSchema }),
    asyncHandler(ctrl.get),
  );
  r.post(
    '/:notificationId/read',
    validate({ params: notificationIdParamSchema }),
    asyncHandler(ctrl.markRead),
  );

  return r;
}

/** `POST /admin/notifications` — administrative broadcast (explicit permission). */
export function createAdminNotificationRouter(c: Container): Router {
  const ctrl = new NotificationController(c.notificationService);
  const { authorize } = c.authorization;
  const r = Router();
  r.use(c.authenticate);
  r.post(
    '/',
    authorize(NOTIFICATION_ADMIN_SEND),
    validate({ body: adminNotificationBodySchema }),
    asyncHandler(ctrl.adminSend),
  );
  r.post(
    '/image-upload-url',
    authorize(NOTIFICATION_ADMIN_SEND),
    validate({ body: adminBroadcastImageUploadUrlBodySchema }),
    asyncHandler(ctrl.adminImageUploadUrl),
  );

  // Video links shown on acceptance notifications (same admin permission).
  const videos = new NotificationVideoLinkController(c.notificationVideoLinkService);
  r.get('/video-links', authorize(NOTIFICATION_ADMIN_SEND), asyncHandler(videos.list));
  r.put(
    '/video-links/:key',
    authorize(NOTIFICATION_ADMIN_SEND),
    validate({ params: videoLinkKeyParamSchema, body: setVideoLinkBodySchema }),
    asyncHandler(videos.set),
  );
  r.delete(
    '/video-links/:key',
    authorize(NOTIFICATION_ADMIN_SEND),
    validate({ params: videoLinkKeyParamSchema }),
    asyncHandler(videos.remove),
  );
  return r;
}
