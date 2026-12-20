import type { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { pageMeta } from '../../../shared/http/pagination.js';
import { sendSuccess } from '../../../shared/http/response.js';
import { validatedBody, validatedParams, validatedQuery } from '../../../shared/http/validate.js';
import { auditContextFromRequest } from '../../audit/audit-context.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import type { SupportThreadService, ThreadActor } from '../application/support-thread.service.js';
import type { ThreadKindConfig } from '../application/thread.config.js';
import type { ThreadMessageDTO } from '../domain/thread.types.js';
import type {
  AttachmentUploadUrlBody,
  CreateConsultationBody,
  CreateInquiryBody,
  CreateSupportBody,
  AdminUnreadCountQuery,
  ListAdminThreadsQuery,
  ListMessagesQuery,
  ListThreadsQuery,
  SendThreadMessageBody,
  SetThreadAiInstructionBody,
} from './thread.schemas.js';

/** HTTP adapter for one support-thread kind. No business logic. */
export class ThreadController {
  constructor(
    private readonly service: SupportThreadService,
    private readonly cfg: ThreadKindConfig,
  ) {}

  private actor(req: Request): ThreadActor {
    return {
      principal: requireAuth(req),
      context: auditContextFromRequest(req),
    };
  }

  private mapMessage(m: ThreadMessageDTO): Record<string, unknown> {
    return {
      id: m.id,
      [this.cfg.parentIdField]: m.threadId,
      senderUserId: m.senderUserId,
      source: m.source,
      body: m.body,
      imageUrls: m.imageUrls,
      deletedAt: m.deletedAt,
      createdAt: m.createdAt,
    };
  }

  create = async (req: Request, res: Response): Promise<void> => {
    const body = validatedBody<CreateConsultationBody | CreateInquiryBody | CreateSupportBody>(req);
    const dto = await this.service.create(this.actor(req), {
      body: body.body,
      animalId: this.cfg.hasAnimal && 'animalId' in body ? (body.animalId ?? null) : null,
      animalType: this.cfg.hasAnimalType && 'animalType' in body ? (body.animalType ?? null) : null,
      category: this.cfg.hasCategory && 'category' in body ? body.category : null,
      imageKeys: 'imageKeys' in body ? body.imageKeys : undefined,
    });
    sendSuccess(res, dto, StatusCodes.CREATED);
  };

  requestAttachmentUploadUrl = async (req: Request, res: Response): Promise<void> => {
    const body = validatedBody<AttachmentUploadUrlBody>(req);
    sendSuccess(
      res,
      await this.service.requestAttachmentUploadUrl(this.actor(req), body),
      StatusCodes.CREATED,
    );
  };

  listMine = async (req: Request, res: Response): Promise<void> => {
    const { userId } = requireAuth(req);
    const q = validatedQuery<ListThreadsQuery>(req);
    const { items, total } = await this.service.listMine(userId, {
      page: q.page,
      pageSize: q.pageSize,
      status: q.status,
      category: this.cfg.hasCategory ? q.category : undefined,
    });
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  listAdmin = async (req: Request, res: Response): Promise<void> => {
    const q = validatedQuery<ListAdminThreadsQuery>(req);
    const { items, total } = await this.service.listAdmin(requireAuth(req), {
      page: q.page,
      pageSize: q.pageSize,
      status: q.status,
      createdByUserId: q.createdBy,
      category: this.cfg.hasCategory ? q.category : undefined,
      unread: q.unread || undefined,
      search: q.search,
    });
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  adminUnreadCount = async (req: Request, res: Response): Promise<void> => {
    const q = validatedQuery<AdminUnreadCountQuery>(req);
    sendSuccess(
      res,
      await this.service.countAdminUnread(requireAuth(req), {
        status: q.status,
        category: this.cfg.hasCategory ? q.category : undefined,
      }),
    );
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const { threadId } = validatedParams<{ threadId: string }>(req);
    sendSuccess(res, await this.service.get(requireAuth(req), threadId));
  };

  listMessages = async (req: Request, res: Response): Promise<void> => {
    const { threadId } = validatedParams<{ threadId: string }>(req);
    const q = validatedQuery<ListMessagesQuery>(req);
    const { items, total } = await this.service.listMessages(
      requireAuth(req),
      threadId,
      q.page,
      q.pageSize,
    );
    sendSuccess(
      res,
      items.map((m) => this.mapMessage(m)),
      StatusCodes.OK,
      pageMeta(q.page, q.pageSize, total),
    );
  };

  sendMessage = async (req: Request, res: Response): Promise<void> => {
    const { threadId } = validatedParams<{ threadId: string }>(req);
    const body = validatedBody<SendThreadMessageBody>(req);
    const message = await this.service.sendMessage(
      this.actor(req),
      threadId,
      body.body,
      body.imageKeys,
    );
    sendSuccess(res, this.mapMessage(message), StatusCodes.CREATED);
  };

  close = async (req: Request, res: Response): Promise<void> => {
    const { threadId } = validatedParams<{ threadId: string }>(req);
    sendSuccess(res, await this.service.close(this.actor(req), threadId));
  };

  reopen = async (req: Request, res: Response): Promise<void> => {
    const { threadId } = validatedParams<{ threadId: string }>(req);
    sendSuccess(res, await this.service.reopen(this.actor(req), threadId));
  };

  setAiInstruction = async (req: Request, res: Response): Promise<void> => {
    const { threadId } = validatedParams<{ threadId: string }>(req);
    const body = validatedBody<SetThreadAiInstructionBody>(req);
    sendSuccess(
      res,
      await this.service.setAiInstruction(this.actor(req), threadId, body.aiInstruction),
    );
  };

  block = async (req: Request, res: Response): Promise<void> => {
    const { threadId } = validatedParams<{ threadId: string }>(req);
    sendSuccess(res, await this.service.setSenderBlocked(this.actor(req), threadId, true));
  };

  unblock = async (req: Request, res: Response): Promise<void> => {
    const { threadId } = validatedParams<{ threadId: string }>(req);
    sendSuccess(res, await this.service.setSenderBlocked(this.actor(req), threadId, false));
  };
}
