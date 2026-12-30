import type { Knex } from 'knex';
import type { Logger } from 'pino';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import type { NotificationReadPort } from '../../../shared/events/notification-read.port.js';
import type { EventBus } from '../../../shared/events/index.js';
import { AuditEntityType, type AuditContext } from '../../audit/audit.types.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthorizationService } from '../../authorization/authorization.service.js';
import type { AuthPrincipal } from '../../authorization/authorization.types.js';
import type { AnimalOwnershipRepository } from '../../animals/infrastructure/animal-ownership.repository.js';
import type {
  ConsultationAnimalType,
  InquiryCategory,
  MessageSource,
  ThreadSide,
} from '../domain/thread.constants.js';
import { ThreadPolicy } from '../domain/thread.policy.js';
import {
  toAdminThreadDTO,
  toThreadDTO,
  toThreadMessageDTO,
  type AiManagedThreadDTO,
  type ListThreadsFilter,
  type SupportThread,
  type ThreadDTO,
  type ThreadMessage,
  type ThreadMessageDTO,
} from '../domain/thread.types.js';
import type { AiResponderPort } from './ai-responder.port.js';
import type { AiSettingsService } from './ai-settings.service.js';
import type { ThreadKindConfig } from './thread.config.js';
import type { ThreadAttachmentMedia, PresignResult } from './thread-attachment-media.js';
import type {
  CreateThreadMessageData,
  ThreadRepository,
} from '../infrastructure/thread.repository.js';

export interface ThreadActor {
  principal: AuthPrincipal;
  context?: AuditContext;
}

const AUDIT_ENTITY: Record<string, string> = {
  CONSULTATION: AuditEntityType.CONSULTATION,
  INQUIRY: AuditEntityType.INQUIRY,
};

/** How many trailing messages of a thread are sent to the AI as context. */
const AI_CONTEXT_MESSAGE_LIMIT = 50;

/** Manages the AI (global settings + per-conversation instructions) — ADMIN by default. */
const AI_MANAGE_PERMISSION = 'ai.settings.manage';

/**
 * The Consultation / Inquiry use cases. One instance per kind (see
 * {@link ThreadKindConfig}). Authorization:
 *
 *  - CREATOR  = `thread.createdByUserId === principal.userId` — always may read;
 *    may post only while OPEN and not sender-blocked.
 *  - RESPONDER = `authz.can(principal, <kind>.read)` — ADMIN override, or an
 *    ACTIVE CONSULTATION / INQUIRY system-supervisor domain assignment
 *    (`SUPERVISOR_DOMAIN_PERMISSIONS`). An INQUIRY supervisor therefore cannot
 *    touch a consultation and vice-versa.
 *
 * No relationship → `404` (ids never leak). Creator identity, responder
 * identity and message `source` are always derived here, never from the body.
 */
export class SupportThreadService {
  private readonly log: Logger;
  private readonly entityType: string;

  constructor(
    private readonly db: Knex,
    private readonly cfg: ThreadKindConfig,
    private readonly repo: ThreadRepository,
    private readonly media: ThreadAttachmentMedia | null,
    private readonly aiSettings: AiSettingsService,
    private readonly aiResponder: AiResponderPort,
    private readonly authz: AuthorizationService,
    private readonly audit: AuditService,
    private readonly events: EventBus,
    private readonly animalOwnership: AnimalOwnershipRepository,
    logger: Logger,
    /** Clears the thread's alerts in the bell once the user opens its messages. */
    private readonly notificationReads: NotificationReadPort | null = null,
  ) {
    this.log = logger.child({ component: `${cfg.kind.toLowerCase()}-service` });
    this.entityType = AUDIT_ENTITY[cfg.kind] ?? cfg.kind;
  }

  // --- authorization ------------------------------------------------

  private async resolveSide(
    principal: AuthPrincipal,
    thread: SupportThread,
  ): Promise<ThreadSide | null> {
    if (thread.createdByUserId === principal.userId) return 'CREATOR';
    if (await this.authz.can(principal, this.cfg.perms.read)) {
      // ADMIN always. For CONSULTATION / INQUIRY a domain supervisor must ALSO
      // be an approved veterinarian (docs 05 §5.18–5.19); SUPPORT is app-support,
      // not a clinical context, so its supervisor need not be a vet. Both checks
      // are live — revoking the assignment (or vet approval) removes access
      // immediately.
      if (this.authz.isAdmin(principal)) return 'RESPONDER';
      if (!this.cfg.responderRequiresApprovedVet) return 'RESPONDER';
      if (this.authz.isApprovedVeterinarian(principal)) return 'RESPONDER';
    }
    return null;
  }

  private async assertAccess(principal: AuthPrincipal, thread: SupportThread): Promise<ThreadSide> {
    const side = await this.resolveSide(principal, thread);
    if (!side) throw new NotFoundError(`${this.label()} not found`);
    return side;
  }

  /** Non-throwing — for the realtime subscription authorizer. */
  async canAccess(principal: AuthPrincipal, threadId: string): Promise<boolean> {
    const thread = await this.repo.findById(threadId);
    if (!thread) return false;
    return (await this.resolveSide(principal, thread)) !== null;
  }

  private label(): string {
    return this.cfg.kind === 'CONSULTATION' ? 'Consultation' : 'Inquiry';
  }

  private async load(threadId: string): Promise<SupportThread> {
    const thread = await this.repo.findById(threadId);
    if (!thread) throw new NotFoundError(`${this.label()} not found`);
    return thread;
  }

  // --- create -----------------------------------------------------

  async create(
    actor: ThreadActor,
    input: {
      body: string;
      animalId?: string | null;
      animalType?: ConsultationAnimalType | null;
      category?: InquiryCategory | null;
      imageKeys?: string[];
    },
  ): Promise<ThreadDTO> {
    if (this.cfg.createEligibility === 'APPROVED_VET') {
      this.authz.assertApprovedVeterinarian(actor.principal);
    }

    let animalId: string | null = null;
    if (this.cfg.hasAnimal && input.animalId) {
      const ownerId = await this.animalOwnership.currentOwnerUserId(input.animalId);
      if (ownerId !== actor.principal.userId) {
        throw new BadRequestError('animalId must reference an animal you currently own');
      }
      animalId = input.animalId;
    }

    let imageKeys: string[] = [];
    if (input.imageKeys && input.imageKeys.length > 0) {
      if (this.cfg.maxAttachmentImages === 0 || !this.media) {
        throw new BadRequestError('this thread kind does not support image attachments');
      }
      imageKeys = await this.media.validateKeys(input.imageKeys, this.cfg.maxAttachmentImages);
    }

    const now = new Date();
    const thread = await this.db.transaction(async (tx) => {
      const created = await this.repo.create(
        {
          createdByUserId: actor.principal.userId,
          animalId,
          animalType: this.cfg.hasAnimalType ? (input.animalType ?? null) : null,
          category: this.cfg.hasCategory ? (input.category ?? 'GENERAL') : null,
        },
        tx,
      );
      const messageData: CreateThreadMessageData = {
        threadId: created.id,
        senderUserId: actor.principal.userId,
        source: 'USER',
        body: input.body,
      };
      if (this.cfg.maxAttachmentImages > 0) messageData.imageKeys = imageKeys;
      await this.repo.createMessage(messageData, tx);
      await this.repo.touchLastMessageAt(created.id, now, tx);
      await this.audit.record(
        {
          action: this.cfg.auditActions.created,
          entityType: this.entityType,
          entityId: created.id,
          actorUserId: actor.principal.userId,
          metadata: {
            [`${this.cfg.kind.toLowerCase()}Id`]: created.id,
            animalId,
            animalType: this.cfg.hasAnimalType ? (input.animalType ?? null) : undefined,
            category: this.cfg.hasCategory ? (input.category ?? 'GENERAL') : undefined,
            imageCount: imageKeys.length,
          },
          context: actor.context,
        },
        tx,
      );
      return created;
    });

    this.events.publish(this.cfg.events.created, {
      [`${this.cfg.kind.toLowerCase()}Id`]: thread.id,
      createdByUserId: thread.createdByUserId,
    });

    // AI response — AFTER commit, never holding the transaction open.
    await this.maybeAiRespond(thread.id);

    const fresh = (await this.repo.findById(thread.id)) ?? thread;
    return toThreadDTO(this.cfg.kind, fresh);
  }

  /**
   * RESPONDER-initiated thread ("مراسلة المستخدم" from admin user management):
   * opens a thread OWNED BY `targetUserId` — so it lands in that user's own
   * support inbox exactly like one they started — whose first message is the
   * responder's (source ADMIN / SUPERVISOR). Reuses the thread kernel: same
   * tables, same access rules, same realtime/notification events (the
   * `message` event, so the user is notified of a staff reply). The caller
   * must hold this kind's `respond` permission; the target must exist.
   */
  async openForUser(
    actor: ThreadActor,
    targetUserId: string,
    body: string,
    targetExists: (userId: string) => Promise<boolean>,
    inputImageKeys?: string[],
  ): Promise<ThreadDTO> {
    if (!(await this.authz.can(actor.principal, this.cfg.perms.respond))) {
      throw new ForbiddenError(`You cannot open a ${this.cfg.kind.toLowerCase()} thread`, {
        code: ErrorCode.PERMISSION_DENIED,
      });
    }
    if (targetUserId === actor.principal.userId) {
      throw new BadRequestError('You cannot message yourself');
    }
    if (!(await targetExists(targetUserId))) throw new NotFoundError('User not found');

    let imageKeys: string[] = [];
    if (inputImageKeys && inputImageKeys.length > 0) {
      if (this.cfg.maxAttachmentImages === 0 || !this.media) {
        throw new BadRequestError('this thread kind does not support image attachments');
      }
      imageKeys = await this.media.validateKeys(inputImageKeys, this.cfg.maxAttachmentImages);
    }

    const source: MessageSource = this.authz.isAdmin(actor.principal) ? 'ADMIN' : 'SUPERVISOR';
    const now = new Date();
    const { thread, messageId } = await this.db.transaction(async (tx) => {
      const created = await this.repo.create(
        {
          createdByUserId: targetUserId,
          animalId: null,
          animalType: null,
          category: this.cfg.hasCategory ? 'GENERAL' : null,
        },
        tx,
      );
      const message = await this.repo.createMessage(
        {
          threadId: created.id,
          senderUserId: actor.principal.userId,
          source,
          body,
          ...(this.cfg.maxAttachmentImages > 0 ? { imageKeys } : {}),
        },
        tx,
      );
      await this.repo.touchLastMessageAt(created.id, now, tx);
      await this.audit.record(
        {
          action: this.cfg.auditActions.created,
          entityType: this.entityType,
          entityId: created.id,
          actorUserId: actor.principal.userId,
          metadata: {
            [`${this.cfg.kind.toLowerCase()}Id`]: created.id,
            openedByResponder: true,
            targetUserId,
          },
          context: actor.context,
        },
        tx,
      );
      return { thread: created, messageId: message.id };
    });

    this.events.publish(this.cfg.events.message, {
      [this.cfg.parentIdField]: thread.id,
      messageId,
      source,
    });

    const fresh = (await this.repo.findById(thread.id)) ?? thread;
    return toThreadDTO(this.cfg.kind, fresh);
  }

  /**
   * AI replies (consultations / inquiries), if AI is enabled for this kind:
   *
   *  - First answer (single-response rule): the thread has not been answered
   *    by the AI yet → send it + the instructions to the responder, then — in
   *    ONE transaction — persist the reply as an `AI` message and CLOSE the
   *    thread.
   *  - Continued session: an Admin REOPENED the thread (`aiContinued`) → the AI
   *    answers every creator message and the thread stays OPEN until someone
   *    closes it again.
   *
   * Instructions sent: the Admin's GLOBAL saved instruction for the kind
   * (`ai_settings.instruction`, read fresh every time so edits apply to the
   * next request) and this conversation's own instruction, both layered after
   * the built-in system prompt by the provider. A provider failure or an empty
   * reply is logged and swallowed: the thread is left OPEN and untouched,
   * never marked answered/closed.
   */
  private async maybeAiRespond(threadId: string): Promise<void> {
    // Automatic AI replies apply to CONSULTATION / INQUIRY only — SUPPORT is
    // human-only.
    if (!this.cfg.aiAutoRespond) return;

    let enabled = false;
    let instruction: string | null = null;
    try {
      enabled = await this.aiSettings.isEnabled(this.cfg.aiSettingKey);
      if (enabled) instruction = await this.aiSettings.getInstruction(this.cfg.aiSettingKey);
    } catch (err) {
      this.log.error({ err }, 'failed to read AI setting');
      return;
    }
    if (!enabled) return;

    const current = await this.repo.findById(threadId);
    if (!current || current.status === 'CLOSED') return;
    if (current.aiResponded && !current.aiContinued) return;
    const continued = current.aiContinued;

    let reply: string | null;
    try {
      const items = await this.repo.recentMessages(threadId, AI_CONTEXT_MESSAGE_LIMIT);
      reply = await this.aiResponder.generate({
        kind: this.cfg.kind,
        threadId,
        messages: items.map((m) => ({ source: m.source, body: m.body })),
        instruction,
        conversationInstruction: current.aiInstruction,
      });
    } catch (err) {
      this.log.error({ err, threadId }, 'AI responder failed — thread left open and intact');
      return;
    }
    if (!reply) return;

    const now = new Date();
    const message = await this.db.transaction(async (tx) => {
      // The provider call took a while: if a human closed the thread (or ended
      // the continued session) meanwhile, drop the reply rather than post into
      // a closed conversation.
      const latest = await this.repo.findById(threadId, tx);
      if (!latest || latest.status === 'CLOSED' || latest.aiContinued !== continued) return null;
      const created = await this.repo.createMessage(
        { threadId, senderUserId: null, source: 'AI', body: reply },
        tx,
      );
      await this.repo.markAiResponded(threadId, tx);
      await this.repo.touchLastMessageAt(threadId, now, tx);
      // A reopened (continued) session stays OPEN until a human closes it.
      if (continued) return created;
      await this.repo.close(threadId, null, tx);
      await this.audit.record(
        {
          action: this.cfg.auditActions.closed,
          entityType: this.entityType,
          entityId: threadId,
          actorUserId: null,
          metadata: { [this.cfg.parentIdField]: threadId, reason: 'AI_SINGLE_RESPONSE' },
        },
        tx,
      );
      return created;
    });
    if (!message) return;

    this.events.publish(this.cfg.events.message, {
      [this.cfg.parentIdField]: threadId,
      messageId: message.id,
      source: 'AI',
    });
    if (continued) return;
    // `closedByAi` — the creator was already notified of the AI answer, so the
    // notification policy skips a second "closed" push for this close.
    this.events.publish(this.cfg.events.closed, {
      [this.cfg.parentIdField]: threadId,
      closedByAi: true,
    });
  }

  /** Presign an upload URL for an initial-message image (before the thread exists). */
  async requestAttachmentUploadUrl(
    actor: ThreadActor,
    input: { filename: string; mimeType: string; size: number },
  ): Promise<PresignResult> {
    if (this.cfg.maxAttachmentImages === 0 || !this.media) {
      throw new BadRequestError('this thread kind does not support image attachments');
    }
    if (this.cfg.createEligibility === 'APPROVED_VET') {
      this.authz.assertApprovedVeterinarian(actor.principal);
    }
    return this.media.presignUpload(input);
  }

  private async resolveMessageDto(m: ThreadMessage): Promise<ThreadMessageDTO> {
    const imageUrls =
      this.media && m.imageKeys.length > 0 ? await this.media.resolveUrls(m.imageKeys) : [];
    return { ...toThreadMessageDTO(m), imageUrls };
  }

  // --- reads ----------------------------------------------------

  async listMine(
    userId: string,
    filter: Omit<ListThreadsFilter, 'createdByUserId'>,
  ): Promise<{ items: ThreadDTO[]; total: number }> {
    const { items, total } = await this.repo.list({ ...filter, createdByUserId: userId });
    return { items: items.map((t) => toThreadDTO(this.cfg.kind, t)), total };
  }

  async listAdmin(
    principal: AuthPrincipal,
    filter: ListThreadsFilter,
  ): Promise<{ items: ThreadDTO[]; total: number }> {
    await this.authz.assert(principal, this.cfg.perms.adminRead);
    const { items, total } = await this.repo.list(filter);
    return { items: items.map((t) => toAdminThreadDTO(this.cfg.kind, t)), total };
  }

  /** Admin queue badge: threads with a creator message no responder has opened yet. */
  async countAdminUnread(
    principal: AuthPrincipal,
    filter: Pick<ListThreadsFilter, 'status' | 'category'> = {},
  ): Promise<{ count: number }> {
    await this.authz.assert(principal, this.cfg.perms.adminRead);
    return { count: await this.repo.countUnread(filter) };
  }

  async get(principal: AuthPrincipal, threadId: string): Promise<ThreadDTO | AiManagedThreadDTO> {
    const thread = await this.load(threadId);
    await this.assertAccess(principal, thread);
    return this.toViewerDTO(principal, thread);
  }

  /**
   * The conversation-specific AI instruction is shown only to an AI manager
   * (`ai.settings.manage` — ADMIN) of an AI kind; the creator and supervisors
   * never see it.
   */
  private async toViewerDTO(
    principal: AuthPrincipal,
    thread: SupportThread,
  ): Promise<ThreadDTO | AiManagedThreadDTO> {
    const dto = toThreadDTO(this.cfg.kind, thread);
    if (this.cfg.aiAutoRespond && (await this.authz.can(principal, AI_MANAGE_PERMISSION))) {
      return { ...dto, aiInstruction: thread.aiInstruction };
    }
    return dto;
  }

  async listMessages(
    principal: AuthPrincipal,
    threadId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: ThreadMessageDTO[]; total: number }> {
    const thread = await this.load(threadId);
    const side = await this.assertAccess(principal, thread);
    const { items, total } = await this.repo.listMessages(thread.id, { page, pageSize });
    // Opening the thread (first page) reads it: clear its unread alerts, and —
    // for the responder team — mark it reviewed (the admin "new" badge).
    if (page === 1) {
      await this.notificationReads?.markReadForEntity(principal.userId, this.cfg.kind, thread.id);
      if (side === 'RESPONDER' && thread.responderUnread) {
        await this.repo.markResponderRead(thread.id);
      }
    }
    return { items: await Promise.all(items.map((m) => this.resolveMessageDto(m))), total };
  }

  // --- writes -------------------------------------------------

  async sendMessage(
    actor: ThreadActor,
    threadId: string,
    body: string,
    inputImageKeys?: string[],
  ): Promise<ThreadMessageDTO> {
    const thread = await this.load(threadId);
    const side = await this.assertAccess(actor.principal, thread);

    let imageKeys: string[] = [];
    if (inputImageKeys && inputImageKeys.length > 0) {
      if (this.cfg.maxAttachmentImages === 0 || !this.media) {
        throw new BadRequestError('this thread kind does not support image attachments');
      }
      imageKeys = await this.media.validateKeys(inputImageKeys, this.cfg.maxAttachmentImages);
    }

    let source: MessageSource;
    if (side === 'CREATOR') {
      ThreadPolicy.assertCreatorMayPost(thread);
      source = 'USER';
    } else {
      if (!(await this.authz.can(actor.principal, this.cfg.perms.respond))) {
        throw new ForbiddenError(`You cannot respond to this ${this.label().toLowerCase()}`, {
          code: ErrorCode.PERMISSION_DENIED,
        });
      }
      ThreadPolicy.assertResponderMayPost(thread);
      source = this.authz.isAdmin(actor.principal) ? 'ADMIN' : 'SUPERVISOR';
    }

    const now = new Date();
    const message = await this.db.transaction(async (tx) => {
      const messageData: CreateThreadMessageData = {
        threadId: thread.id,
        senderUserId: actor.principal.userId,
        source,
        body,
      };
      if (this.cfg.maxAttachmentImages > 0) messageData.imageKeys = imageKeys;
      const created = await this.repo.createMessage(messageData, tx);
      await this.repo.touchLastMessageAt(thread.id, now, tx);
      return created;
    });

    this.events.publish(this.cfg.events.message, {
      [this.cfg.parentIdField]: thread.id,
      messageId: message.id,
      source,
    });

    // Let the AI reply to this follow-up too — same rules as on creation
    // (flag + setting checked inside; after commit; errors swallowed). Only for
    // the creator's messages, never a responder's.
    if (source === 'USER') {
      await this.maybeAiRespond(thread.id);
    }

    return this.resolveMessageDto(message);
  }

  async close(actor: ThreadActor, threadId: string): Promise<ThreadDTO> {
    const thread = await this.load(threadId);
    const side = await this.assertAccess(actor.principal, thread);
    // Ending a conversation is a management action — never the asker's own,
    // even when the asker also holds a supervisor permission (ADMIN excepted).
    if (
      (side === 'CREATOR' && !this.authz.isAdmin(actor.principal)) ||
      !(await this.authz.can(actor.principal, this.cfg.perms.close))
    ) {
      throw new ForbiddenError(`You cannot close this ${this.label().toLowerCase()}`, {
        code: ErrorCode.PERMISSION_DENIED,
      });
    }
    if (thread.status === 'CLOSED') return toThreadDTO(this.cfg.kind, thread); // idempotent

    const updated = await this.db.transaction(async (tx) => {
      const closed = await this.repo.close(thread.id, actor.principal.userId, tx);
      await this.audit.record(
        {
          action: this.cfg.auditActions.closed,
          entityType: this.entityType,
          entityId: thread.id,
          actorUserId: actor.principal.userId,
          metadata: { [this.cfg.parentIdField]: thread.id },
          context: actor.context,
        },
        tx,
      );
      return closed;
    });

    // `closedAt` keeps every close of a reopened thread its own notification.
    this.events.publish(this.cfg.events.closed, {
      [this.cfg.parentIdField]: thread.id,
      closedAt: updated.closedAt,
    });
    return toThreadDTO(this.cfg.kind, updated);
  }

  /**
   * Admin reopen of a CLOSED AI thread (consultation / inquiry). The SAME
   * thread id and full message history are kept; the thread goes back to OPEN
   * and enters a continued AI session (`aiContinued`): the creator — and the
   * Admin — can post again and the AI answers each creator message without
   * auto-closing, until the thread is closed again. Repeatable.
   * Permission: `<kind>.reopen` (ADMIN override; no base role or supervisor
   * domain holds it). Audited as `<KIND>_REOPENED`.
   */
  async reopen(actor: ThreadActor, threadId: string): Promise<ThreadDTO | AiManagedThreadDTO> {
    const reopenPerm = this.cfg.perms.reopen;
    if (!reopenPerm || !this.cfg.aiAutoRespond) {
      throw new BadRequestError(`A ${this.label().toLowerCase()} cannot be reopened`);
    }
    const thread = await this.load(threadId);
    await this.assertAccess(actor.principal, thread);
    if (!(await this.authz.can(actor.principal, reopenPerm))) {
      throw new ForbiddenError(`You cannot reopen this ${this.label().toLowerCase()}`, {
        code: ErrorCode.PERMISSION_DENIED,
      });
    }
    if (thread.status !== 'CLOSED') {
      throw new ConflictError(`This ${this.label().toLowerCase()} is already open`, {
        code: ErrorCode.CONFLICT,
      });
    }

    await this.db.transaction(async (tx) => {
      await this.repo.reopen(thread.id, tx);
      await this.audit.record(
        {
          action: this.cfg.auditActions.reopened,
          entityType: this.entityType,
          entityId: thread.id,
          actorUserId: actor.principal.userId,
          metadata: {
            [this.cfg.parentIdField]: thread.id,
            previousClosedAt: thread.closedAt,
            // null = the previous close was the AI's automatic single-response close.
            previousClosedByUserId: thread.closedByUserId,
            aiResponded: thread.aiResponded,
          },
          context: actor.context,
        },
        tx,
      );
    });

    const reopened = (await this.repo.findById(thread.id)) ?? thread;
    // `reopenedAt` makes each reopen its own notification (dedupe key);
    // `actorUserId` keeps an Admin from notifying themselves on their own thread.
    this.events.publish(this.cfg.events.reopened, {
      [this.cfg.parentIdField]: thread.id,
      actorUserId: actor.principal.userId,
      reopenedAt: reopened.updatedAt,
    });
    return this.toViewerDTO(actor.principal, reopened);
  }

  /**
   * Set / clear this conversation's own AI instruction (`ai.settings.manage`).
   * Kept separate from the global saved instruction in `ai_settings`; applies
   * to every following AI reply in this thread. Audited with its length only.
   */
  async setAiInstruction(
    actor: ThreadActor,
    threadId: string,
    instruction: string | null,
  ): Promise<ThreadDTO | AiManagedThreadDTO> {
    if (!this.cfg.aiAutoRespond) {
      throw new BadRequestError(`A ${this.label().toLowerCase()} has no AI conversation`);
    }
    const thread = await this.load(threadId);
    await this.assertAccess(actor.principal, thread);
    if (!(await this.authz.can(actor.principal, AI_MANAGE_PERMISSION))) {
      throw new ForbiddenError('You cannot manage AI instructions', {
        code: ErrorCode.PERMISSION_DENIED,
      });
    }
    const trimmed = instruction?.trim() ?? '';
    const next = trimmed.length > 0 ? trimmed : null;

    if (next !== thread.aiInstruction) {
      await this.db.transaction(async (tx) => {
        await this.repo.setAiInstruction(thread.id, next, tx);
        await this.audit.record(
          {
            action: this.cfg.auditActions.aiInstructionUpdated,
            entityType: this.entityType,
            entityId: thread.id,
            actorUserId: actor.principal.userId,
            // Length only — the instruction text stays out of the audit log.
            metadata: { [this.cfg.parentIdField]: thread.id, instructionLength: next?.length ?? 0 },
            context: actor.context,
          },
          tx,
        );
      });
    }
    return this.toViewerDTO(actor.principal, (await this.repo.findById(thread.id)) ?? thread);
  }

  async setSenderBlocked(
    actor: ThreadActor,
    threadId: string,
    blocked: boolean,
  ): Promise<ThreadDTO> {
    const thread = await this.load(threadId);
    const side = await this.assertAccess(actor.principal, thread);
    if (side === 'CREATOR' || !(await this.authz.can(actor.principal, this.cfg.perms.respond))) {
      throw new ForbiddenError('Only a responder can block or unblock the sender', {
        code: ErrorCode.PERMISSION_DENIED,
      });
    }
    if ((thread.senderBlockedAt !== null) === blocked) {
      return toThreadDTO(this.cfg.kind, thread); // idempotent
    }

    const updated = await this.db.transaction(async (tx) => {
      const next = await this.repo.setSenderBlocked(thread.id, blocked, tx);
      await this.audit.record(
        {
          action: blocked ? this.cfg.auditActions.blocked : this.cfg.auditActions.unblocked,
          entityType: this.entityType,
          entityId: thread.id,
          actorUserId: actor.principal.userId,
          metadata: { [this.cfg.parentIdField]: thread.id },
          context: actor.context,
        },
        tx,
      );
      return next;
    });

    this.events.publish(blocked ? this.cfg.events.blocked : this.cfg.events.unblocked, {
      [this.cfg.parentIdField]: thread.id,
    });
    return toThreadDTO(this.cfg.kind, updated);
  }
}
