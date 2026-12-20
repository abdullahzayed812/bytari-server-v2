import type { Knex } from 'knex';
import type { Logger } from 'pino';
import { BadRequestError, NotFoundError } from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import type { EventBus } from '../../../shared/events/index.js';
import type { PushNotificationService } from '../../../infra/push/index.js';
import { StoragePrefix, type ObjectStorage } from '../../../infra/storage/index.js';
import {
  assertBroadcastImage,
  presignBroadcastImage,
  resolveNotificationImage,
  type BroadcastImagePresign,
} from '../../../shared/storage/broadcast-media.js';
import { AuditAction, AuditEntityType, type AuditContext } from '../../audit/audit.types.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { UserService } from '../../users/user.service.js';
import {
  MAX_BROADCAST_RECIPIENTS,
  PET_CARE_SECTIONS,
  type PetCareSection,
  type SyndicateReplyKind,
  type AdminTargetKind,
  type NotificationType,
} from '../domain/notification.constants.js';
import {
  toDeviceTokenDTO,
  toNotificationDTO,
  type DeviceTokenDTO,
  type ListNotificationsFilter,
  type Notification,
  type NotificationDTO,
  type NotificationSpec,
} from '../domain/notification.types.js';
import type {
  DeviceTokenRepository,
  RegisterDeviceInput,
} from '../infrastructure/device-token.repository.js';
import type { NotificationRepository } from '../infrastructure/notification.repository.js';
import type { NotificationVideoLinkService } from './notification-video-link.service.js';
import { NotificationSourceResolver } from '../infrastructure/notification-source.resolver.js';
import type {
  NotificationPreferences,
  PreferenceRepository,
} from '../infrastructure/preference.repository.js';

export interface NotificationActor {
  actorUserId: string;
  context?: AuditContext;
}

export interface AdminNotificationInput {
  target: { kind: 'USER'; userId: string } | { kind: 'ROLE'; roleKey: string } | { kind: 'ALL' };
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, string>;
  /** Optional photo (uploaded first via `requestBroadcastImageUploadUrl`). */
  imageStorageKey?: string | null;
  /** Optional http(s) link shown as a button on the notification details. */
  linkUrl?: string | null;
}

const PUSH_FANOUT_BATCH = 200;

/**
 * Default back-off between push attempts after a TRANSIENT provider failure
 * (the provider threw — network / 5xx / quota). Bounded: at most
 * `1 + delays.length` attempts, then logged and dropped (in-app row kept).
 * Per-token permanent failures never throw — the provider reports them as
 * invalid and they are revoked, never retried.
 */
export const DEFAULT_PUSH_RETRY_DELAYS_MS: readonly number[] = [1_000, 5_000];

export interface NotificationServiceOptions {
  pushRetryDelaysMs?: readonly number[];
  /** Resolves broadcast image keys (`data.imageKey`) to fresh URLs on read. */
  storage?: ObjectStorage;
  /** Resolves `data.videoLinkKey` to the admin's current video URL on read. */
  videoLinks?: Pick<NotificationVideoLinkService, 'attachVideoUrl' | 'pushBody'>;
}

const sleep = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();

function tokenSuffix(token: string): string {
  return token.length > 6 ? `…${token.slice(-6)}` : '…';
}

/**
 * Owns in-app notification persistence + the three delivery channels
 * (DB row = source of truth; FCM push; realtime `notification.created`).
 * A push or realtime failure NEVER removes / rolls back a notification row.
 *
 * Firebase is reached only through the injected {@link PushNotificationService}
 * — this class imports no `firebase-admin`.
 */
export class NotificationService {
  private readonly log: Logger;
  private readonly pushRetryDelaysMs: readonly number[];
  private readonly sources: NotificationSourceResolver;
  private readonly storage: ObjectStorage | undefined;
  private readonly videoLinks:
    Pick<NotificationVideoLinkService, 'attachVideoUrl' | 'pushBody'> | undefined;

  constructor(
    private readonly db: Knex,
    private readonly notifications: NotificationRepository,
    private readonly devices: DeviceTokenRepository,
    private readonly preferences: PreferenceRepository,
    private readonly push: PushNotificationService,
    private readonly users: UserService,
    private readonly audit: AuditService,
    private readonly events: EventBus,
    logger: Logger,
    options: NotificationServiceOptions = {},
  ) {
    this.log = logger.child({ component: 'notification-service' });
    this.sources = new NotificationSourceResolver(db);
    this.pushRetryDelaysMs = options.pushRetryDelaysMs ?? DEFAULT_PUSH_RETRY_DELAYS_MS;
    this.storage = options.storage;
    this.videoLinks = options.videoLinks;
  }

  // --- event-driven delivery (called by the handler) --------------------

  async deliverSpecs(specs: NotificationSpec[]): Promise<void> {
    for (const spec of specs) {
      try {
        await this.deliverOne(spec);
      } catch (err) {
        this.log.error(
          { err, type: spec.type, recipient: spec.recipientUserId },
          'notification delivery failed for one recipient',
        );
      }
    }
  }

  private async deliverOne(spec: NotificationSpec): Promise<void> {
    const created = await this.db.transaction((tx) =>
      this.notifications.create(
        {
          recipientUserId: spec.recipientUserId,
          type: spec.type,
          title: spec.title,
          body: spec.body,
          data: spec.data,
          actorUserId: spec.actorUserId ?? null,
          entityType: spec.entityType ?? null,
          entityId: spec.entityId ?? null,
          sourceEventKey: spec.sourceEventKey ?? null,
        },
        tx,
      ),
    );
    const logCtx = {
      notificationId: created?.id,
      type: spec.type,
      recipientUserId: spec.recipientUserId,
      sourceEventKey: spec.sourceEventKey ?? null,
    };
    if (!created) {
      this.log.debug(logCtx, 'duplicate source event — notification already delivered');
      return;
    }
    this.log.info(logCtx, 'notification created');

    // realtime — best effort, after commit
    this.events.publish('notification.created', {
      notificationId: created.id,
      recipientUserId: created.recipientUserId,
      type: created.type,
    });

    // FCM — best effort, gated by the user's preference
    if (!spec.push) return;
    try {
      if (!(await this.preferences.pushEnabled(spec.recipientUserId))) {
        this.log.debug(logCtx, 'push skipped — disabled by user preference');
        return;
      }
    } catch (err) {
      this.log.warn({ ...logCtx, err }, 'push preference lookup failed — in-app kept');
      return;
    }
    // `notificationId` lets a push tap mark this exact row read. Detached so a
    // retry back-off for one recipient never delays the rest of a fan-out;
    // `sendPushWithRetry` never rejects.
    // The storage key never leaves the server — the app opens the row by id.
    // `entityType` / `entityId` let a push tap route like the inbox card does
    // (many types keep their target id only in those columns).
    const { imageKey: _imageKey, ...pushData } = spec.data;
    // A notification with an admin video link gets the "we prepared a video"
    // sentence appended when a link is set at dispatch time.
    let pushSpec = spec;
    if (this.videoLinks && spec.data.videoLinkKey) {
      try {
        pushSpec = { ...spec, body: await this.videoLinks.pushBody(spec.data, spec.body) };
      } catch (err) {
        this.log.warn({ ...logCtx, err }, 'video link lookup failed — plain push body');
      }
    }
    void this.sendPushWithRetry(logCtx, pushSpec, {
      ...(spec.entityType ? { entityType: spec.entityType } : {}),
      ...(spec.entityId ? { entityId: spec.entityId } : {}),
      ...pushData,
      notificationId: created.id,
    });
  }

  private async sendPushWithRetry(
    logCtx: Record<string, unknown>,
    spec: NotificationSpec,
    data: Record<string, string>,
  ): Promise<void> {
    const maxAttempts = 1 + this.pushRetryDelaysMs.length;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const result = await this.push.sendToUser(
          spec.recipientUserId,
          { title: spec.title, body: spec.body },
          data,
        );
        this.log.info(
          {
            ...logCtx,
            provider: result.provider,
            attempt,
            successCount: result.successCount,
            failureCount: result.failureCount,
            revokedTokens: result.invalidTokens.length,
          },
          'push dispatched',
        );
        return;
      } catch (err) {
        const retrying = attempt < maxAttempts;
        this.log.warn(
          {
            ...logCtx,
            provider: this.push.providerName,
            attempt,
            retrying,
            errorCategory: 'transient',
            errorMessage: err instanceof Error ? err.message : 'unknown',
          },
          retrying ? 'push attempt failed — retrying' : 'push delivery failed — in-app kept',
        );
        if (!retrying) return;
        await sleep(this.pushRetryDelaysMs[attempt - 1] ?? 0);
      }
    }
  }

  // --- user reads ----------------------------------------------------

  async list(
    userId: string,
    filter: ListNotificationsFilter,
  ): Promise<{ items: NotificationDTO[]; total: number }> {
    const { items, total } = await this.notifications.listForUser(userId, filter);
    return { items: await this.withSources(items), total };
  }

  /** DTOs with their resolved "From:" source (one batched lookup per page). */
  private async withSources(items: Notification[]): Promise<NotificationDTO[]> {
    const sources = await this.sources.resolve(items);
    return Promise.all(
      items.map(async (n) => {
        const dto = toNotificationDTO(n, sources.get(n.id));
        let data = await resolveNotificationImage(this.storage, dto.data);
        if (this.videoLinks) data = await this.videoLinks.attachVideoUrl(data);
        return { ...dto, data };
      }),
    );
  }

  private async withSource(n: Notification): Promise<NotificationDTO> {
    const [dto] = await this.withSources([n]);
    return dto as NotificationDTO;
  }

  unreadCount(userId: string): Promise<number> {
    return this.notifications.unreadCount(userId);
  }

  async get(userId: string, id: string): Promise<NotificationDTO> {
    const n = await this.notifications.findByIdForUser(id, userId);
    if (!n) throw new NotFoundError('Notification not found');
    return this.withSource(n);
  }

  async markRead(userId: string, id: string): Promise<NotificationDTO> {
    const existing = await this.notifications.findByIdForUser(id, userId);
    if (!existing) throw new NotFoundError('Notification not found');
    if (existing.readAt) return this.withSource(existing); // idempotent

    const updated = await this.db.transaction((tx) => this.notifications.markRead(id, userId, tx));
    if (updated)
      this.events.publish('notification.read', { notificationId: id, recipientUserId: userId });
    return this.withSource(updated ?? existing);
  }

  /**
   * Pet Details "new information" badges: the caller's OWN unread clinic
   * pet-care notifications for `animalId`, per section. Scoped to
   * `recipient_user_id`, so it reveals nothing about pets the caller does not
   * hold notifications for (all zeros).
   */
  async petUnseenCounts(userId: string, animalId: string): Promise<Record<PetCareSection, number>> {
    const all = Object.values(PET_CARE_SECTIONS).flat();
    const byType = await this.notifications.countUnreadForAnimalByType(userId, animalId, all);
    const sum = (types: readonly string[]): number =>
      types.reduce((n, t) => n + (byType.get(t) ?? 0), 0);
    return {
      vaccinations: sum(PET_CARE_SECTIONS.vaccinations),
      reminders: sum(PET_CARE_SECTIONS.reminders),
    };
  }

  /** Opening one Pet Details section clears only that section's badge. */
  async markPetSectionSeen(
    userId: string,
    animalId: string,
    section: PetCareSection,
  ): Promise<{ updated: number }> {
    const updated = await this.db.transaction((tx) =>
      this.notifications.markReadForAnimalTypes(userId, animalId, PET_CARE_SECTIONS[section], tx),
    );
    if (updated > 0)
      this.events.publish('notification.read', { recipientUserId: userId, animalId, section });
    return { updated };
  }

  /**
   * "طلباتي واستفساراتي" badge: the caller's unread syndicate replies to their
   * own submissions, per kind. Cleared per tab by `markSyndicateRepliesSeen`.
   */
  async syndicateReplyUnseenCounts(
    userId: string,
  ): Promise<{ inquiries: number; requests: number; total: number }> {
    const byKind = await this.notifications.countUnreadSyndicateRepliesByKind(userId);
    const inquiries = byKind.get('INQUIRY') ?? 0;
    const requests = byKind.get('REQUEST') ?? 0;
    return { inquiries, requests, total: inquiries + requests };
  }

  async markSyndicateRepliesSeen(
    userId: string,
    kind: SyndicateReplyKind,
  ): Promise<{ updated: number }> {
    const updated = await this.db.transaction((tx) =>
      this.notifications.markSyndicateRepliesRead(userId, kind, tx),
    );
    if (updated > 0)
      this.events.publish('notification.read', { recipientUserId: userId, syndicateKind: kind });
    return { updated };
  }

  /** Every unread notification read — or only one client relationship's ("تحديد الكل كمقروء"). */
  async markAllRead(
    userId: string,
    filter: { relationId?: string } = {},
  ): Promise<{ updated: number }> {
    const updated = await this.db.transaction((tx) =>
      this.notifications.markAllRead(userId, tx, filter),
    );
    if (updated > 0)
      this.events.publish('notification.read', {
        recipientUserId: userId,
        all: !filter.relationId,
        ...(filter.relationId ? { relationId: filter.relationId } : {}),
      });
    return { updated };
  }

  // --- preferences -------------------------------------------------

  getPreferences(userId: string): Promise<NotificationPreferences> {
    return this.preferences.get(userId);
  }

  async updatePreferences(
    actor: NotificationActor,
    patch: { pushEnabled: boolean },
  ): Promise<NotificationPreferences> {
    const prefs = await this.db.transaction(async (tx) => {
      const next = await this.preferences.upsert(actor.actorUserId, patch, tx);
      await this.audit.record(
        {
          action: AuditAction.NOTIFICATION_PREFERENCE_UPDATED,
          entityType: AuditEntityType.NOTIFICATION,
          entityId: actor.actorUserId,
          actorUserId: actor.actorUserId,
          metadata: { pushEnabled: patch.pushEnabled },
          context: actor.context,
        },
        tx,
      );
      return next;
    });
    this.events.publish('notification.preference.updated', { userId: actor.actorUserId });
    return prefs;
  }

  // --- device tokens --------------------------------------------

  async registerDevice(
    actor: NotificationActor,
    input: Omit<RegisterDeviceInput, 'userId'>,
  ): Promise<DeviceTokenDTO> {
    const row = await this.db.transaction(async (tx) => {
      const device = await this.devices.upsert({ ...input, userId: actor.actorUserId }, tx);
      await this.audit.record(
        {
          action: AuditAction.DEVICE_TOKEN_REGISTERED,
          entityType: AuditEntityType.DEVICE_PUSH_TOKEN,
          entityId: device.id,
          actorUserId: actor.actorUserId,
          // token itself is NEVER stored in audit metadata
          metadata: { platform: input.platform, tokenSuffix: tokenSuffix(input.token) },
          context: actor.context,
        },
        tx,
      );
      return device;
    });
    this.events.publish('notification.device.registered', {
      deviceId: row.id,
      userId: actor.actorUserId,
    });
    return toDeviceTokenDTO(row);
  }

  async listDevices(userId: string): Promise<DeviceTokenDTO[]> {
    const rows = await this.devices.listForUser(userId, { includeRevoked: false });
    return rows.map(toDeviceTokenDTO);
  }

  async removeDevice(actor: NotificationActor, deviceId: string): Promise<void> {
    const device = await this.devices.findByIdForUser(deviceId, actor.actorUserId);
    if (!device) throw new NotFoundError('Device not found');

    await this.db.transaction(async (tx) => {
      await this.devices.deleteByIdForUser(deviceId, actor.actorUserId, tx);
      await this.audit.record(
        {
          action: AuditAction.DEVICE_TOKEN_REVOKED,
          entityType: AuditEntityType.DEVICE_PUSH_TOKEN,
          entityId: deviceId,
          actorUserId: actor.actorUserId,
          metadata: { platform: device.platform, tokenSuffix: tokenSuffix(device.token) },
          context: actor.context,
        },
        tx,
      );
    });
    this.events.publish('notification.device.revoked', { deviceId, userId: actor.actorUserId });
  }

  // --- admin broadcast -----------------------------------------

  /** Presigned PUT for an admin broadcast / direct-message photo. */
  async requestBroadcastImageUploadUrl(input: {
    filename: string;
    mimeType: string;
    size: number;
  }): Promise<BroadcastImagePresign> {
    if (!this.storage) throw new BadRequestError('image uploads are not configured');
    return presignBroadcastImage(this.storage, StoragePrefix.adminBroadcastImages, input);
  }

  async adminBroadcast(
    actor: NotificationActor,
    input: AdminNotificationInput,
  ): Promise<{ recipientCount: number }> {
    // Attachments travel in `data` as the storage KEY (resolved per read) and
    // the link — never as a signed URL that would expire in the stored row.
    const attachments: Record<string, string> = {};
    if (input.imageStorageKey) {
      if (!this.storage) throw new BadRequestError('image uploads are not configured');
      await assertBroadcastImage(
        this.storage,
        StoragePrefix.adminBroadcastImages,
        input.imageStorageKey,
      );
      attachments.imageKey = input.imageStorageKey;
    }
    if (input.linkUrl) attachments.linkUrl = input.linkUrl;

    const recipientIds = await this.resolveBroadcastRecipients(input.target);

    if (recipientIds.length > MAX_BROADCAST_RECIPIENTS) {
      throw new BadRequestError(
        `broadcast targets ${recipientIds.length} users — the limit is ${MAX_BROADCAST_RECIPIENTS}`,
        { code: ErrorCode.BROADCAST_TOO_LARGE },
      );
    }
    if (recipientIds.length === 0) return { recipientCount: 0 };

    // recipient → its own notification row id, so each push can carry
    // `notificationId` (a push tap then marks THAT row read / opens it).
    const notificationIdByUser = new Map<string, string>();
    await this.db.transaction(async (tx) => {
      const rows = recipientIds.map((uid) => ({
        recipient_user_id: uid,
        type: input.type,
        title: input.title,
        body: input.body,
        // `source: 'ADMIN'` → the inbox shows "From: the administration" for
        // every admin broadcast, whatever `type` the admin picked.
        data: JSON.stringify({
          type: input.type,
          ...(input.data ?? {}),
          ...attachments,
          source: 'ADMIN',
        }),
        actor_user_id: actor.actorUserId,
      }));
      // batched insert — bounded by MAX_BROADCAST_RECIPIENTS
      for (let i = 0; i < rows.length; i += 500) {
        const inserted: Array<{ id: string; recipient_user_id: string }> = await tx('notifications')
          .insert(rows.slice(i, i + 500))
          .returning(['id', 'recipient_user_id']);
        for (const r of inserted) notificationIdByUser.set(r.recipient_user_id, r.id);
      }
      await this.audit.record(
        {
          action: AuditAction.ADMIN_NOTIFICATION_SENT,
          entityType: AuditEntityType.NOTIFICATION,
          entityId: null,
          actorUserId: actor.actorUserId,
          // no body / no tokens in audit metadata
          metadata: {
            targetKind: input.target.kind,
            type: input.type,
            hasImage: Boolean(attachments.imageKey),
            hasLink: Boolean(attachments.linkUrl),
            recipientCount: recipientIds.length,
          },
          context: actor.context,
        },
        tx,
      );
    });

    // FCM fan-out detached from the HTTP response (in-app rows are already
    // persisted — the source of truth). No durable queue: a crash mid-fan-out
    // leaves push partial; in-app is unaffected. See ARCHITECTURE §22.
    void this.fanOutPush(
      recipientIds,
      { title: input.title, body: input.body },
      {
        type: input.type,
        ...(input.data ?? {}),
        ...(attachments.linkUrl ? { linkUrl: attachments.linkUrl } : {}),
        source: 'ADMIN',
      },
      notificationIdByUser,
    );

    return { recipientCount: recipientIds.length };
  }

  private async resolveBroadcastRecipients(
    target: AdminNotificationInput['target'],
  ): Promise<string[]> {
    if (target.kind === 'USER') {
      const user = await this.users.getByIdOrNull(target.userId);
      if (!user) throw new NotFoundError('Target user not found');
      return [user.id];
    }
    if (target.kind === 'ROLE') {
      const rows: Array<{ id: string }> = await this.db('user_roles as ur')
        .join('roles as r', 'r.id', 'ur.role_id')
        .join('users as u', 'u.id', 'ur.user_id')
        .where('r.key', target.roleKey)
        .andWhere('u.status', 'ACTIVE')
        .distinct('u.id as id');
      return rows.map((r) => r.id);
    }
    // ALL
    const rows: Array<{ id: string }> = await this.db('users')
      .where({ status: 'ACTIVE' })
      .select('id');
    return rows.map((r) => r.id);
  }

  private async fanOutPush(
    userIds: string[],
    notification: { title: string; body: string },
    data: Record<string, string>,
    notificationIdByUser: ReadonlyMap<string, string> = new Map(),
  ): Promise<void> {
    for (let i = 0; i < userIds.length; i += PUSH_FANOUT_BATCH) {
      const batch = userIds.slice(i, i + PUSH_FANOUT_BATCH);
      await Promise.all(
        batch.map(async (uid) => {
          try {
            if (await this.preferences.pushEnabled(uid)) {
              const notificationId = notificationIdByUser.get(uid);
              await this.push.sendToUser(
                uid,
                notification,
                notificationId ? { ...data, notificationId } : data,
              );
            }
          } catch (err) {
            this.log.warn({ err, uid }, 'broadcast push failed for one user');
          }
        }),
      );
    }
  }
}

export type { AdminTargetKind };
