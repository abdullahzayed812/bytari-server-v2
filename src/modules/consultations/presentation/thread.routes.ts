import { Router } from 'express';
import { asyncHandler } from '../../../shared/http/async-handler.js';
import { validate } from '../../../shared/http/validate.js';
import type { Container } from '../../../container.js';
import {
  CONSULTATION_CONFIG,
  INQUIRY_CONFIG,
  SUPPORT_CONFIG,
} from '../application/thread.config.js';
import { AiSettingsController } from './ai-settings.controller.js';
import { ThreadController } from './thread.controller.js';
import {
  attachmentUploadUrlBodySchema,
  createConsultationBodySchema,
  createInquiryBodySchema,
  createSupportBodySchema,
  adminUnreadCountQuerySchema,
  listAdminThreadsQuerySchema,
  listMessagesQuerySchema,
  listThreadsQuerySchema,
  sendThreadMessageBodySchema,
  setThreadAiInstructionBodySchema,
  threadIdParamSchema,
  updateAiSettingsBodySchema,
} from './thread.schemas.js';

/**
 * Consultation / Inquiry routes. Shared shape; the two mounts differ only in
 * the create-body schema. Access is decided in `SupportThreadService`
 * (CREATOR = `created_by_user_id`; RESPONDER = ADMIN override or an ACTIVE
 * CONSULTATION / INQUIRY supervisor domain who is an approved vet). There is no
 * per-route global-permission gate for creator paths — like Phase 4 animals /
 * Phase 12 chat, creation is authentication + eligibility only.
 */
function threadRouter(
  c: Container,
  ctrl: ThreadController,
  createBodySchema:
    | typeof createConsultationBodySchema
    | typeof createInquiryBodySchema
    | typeof createSupportBodySchema,
): Router {
  const r = Router();
  r.use(c.authenticate);

  r.get('/', validate({ query: listThreadsQuerySchema }), asyncHandler(ctrl.listMine));
  r.post('/', validate({ body: createBodySchema }), asyncHandler(ctrl.create));
  // 400s for SUPPORT (no attachment capability) — the service-level guard keeps
  // this router uniform across all three kinds like every other route here.
  r.post(
    '/attachments/upload-url',
    validate({ body: attachmentUploadUrlBodySchema }),
    asyncHandler(ctrl.requestAttachmentUploadUrl),
  );
  r.get('/:threadId', validate({ params: threadIdParamSchema }), asyncHandler(ctrl.get));
  r.get(
    '/:threadId/messages',
    validate({ params: threadIdParamSchema, query: listMessagesQuerySchema }),
    asyncHandler(ctrl.listMessages),
  );
  r.post(
    '/:threadId/messages',
    validate({ params: threadIdParamSchema, body: sendThreadMessageBodySchema }),
    asyncHandler(ctrl.sendMessage),
  );
  r.post('/:threadId/close', validate({ params: threadIdParamSchema }), asyncHandler(ctrl.close));
  r.post('/:threadId/block', validate({ params: threadIdParamSchema }), asyncHandler(ctrl.block));
  r.post(
    '/:threadId/unblock',
    validate({ params: threadIdParamSchema }),
    asyncHandler(ctrl.unblock),
  );

  return r;
}

export function createConsultationRouter(c: Container): Router {
  return threadRouter(
    c,
    new ThreadController(c.consultationService, CONSULTATION_CONFIG),
    createConsultationBodySchema,
  );
}

export function createInquiryRouter(c: Container): Router {
  return threadRouter(
    c,
    new ThreadController(c.inquiryService, INQUIRY_CONFIG),
    createInquiryBodySchema,
  );
}

/** `/support-messages*` — "تواصل معنا": any signed-in user contacts the administration. */
export function createSupportMessageRouter(c: Container): Router {
  return threadRouter(
    c,
    new ThreadController(c.supportService, SUPPORT_CONFIG),
    createSupportBodySchema,
  );
}

/** `/admin/consultations`, `/admin/inquiries`, `/admin/ai-settings`. */
export function createSupportAdminRouter(c: Container): Router {
  const { authorize } = c.authorization;
  const consultations = new ThreadController(c.consultationService, CONSULTATION_CONFIG);
  const inquiries = new ThreadController(c.inquiryService, INQUIRY_CONFIG);
  const support = new ThreadController(c.supportService, SUPPORT_CONFIG);
  const ai = new AiSettingsController(c.aiSettingsService);

  const r = Router();
  r.use(c.authenticate);

  r.get(
    '/consultations',
    authorize('consultation.admin.read'),
    validate({ query: listAdminThreadsQuerySchema }),
    asyncHandler(consultations.listAdmin),
  );
  // Before `/:threadId` so the literal segment is not parsed as an id.
  r.get(
    '/consultations/unread-count',
    authorize('consultation.admin.read'),
    validate({ query: adminUnreadCountQuerySchema }),
    asyncHandler(consultations.adminUnreadCount),
  );
  r.get(
    '/consultations/:threadId',
    authorize('consultation.admin.read'),
    validate({ params: threadIdParamSchema }),
    asyncHandler(consultations.get),
  );
  // Reopen an AI-closed consultation (same id + history) and continue with the
  // AI; its own AI instruction. The service re-checks every permission.
  r.post(
    '/consultations/:threadId/reopen',
    authorize('consultation.reopen'),
    validate({ params: threadIdParamSchema }),
    asyncHandler(consultations.reopen),
  );
  r.put(
    '/consultations/:threadId/ai-instruction',
    authorize('ai.settings.manage'),
    validate({ params: threadIdParamSchema, body: setThreadAiInstructionBodySchema }),
    asyncHandler(consultations.setAiInstruction),
  );
  r.get(
    '/inquiries',
    authorize('inquiry.admin.read'),
    validate({ query: listAdminThreadsQuerySchema }),
    asyncHandler(inquiries.listAdmin),
  );
  // Before `/:threadId` so the literal segment is not parsed as an id.
  r.get(
    '/inquiries/unread-count',
    authorize('inquiry.admin.read'),
    validate({ query: adminUnreadCountQuerySchema }),
    asyncHandler(inquiries.adminUnreadCount),
  );
  r.get(
    '/inquiries/:threadId',
    authorize('inquiry.admin.read'),
    validate({ params: threadIdParamSchema }),
    asyncHandler(inquiries.get),
  );
  r.post(
    '/inquiries/:threadId/reopen',
    authorize('inquiry.reopen'),
    validate({ params: threadIdParamSchema }),
    asyncHandler(inquiries.reopen),
  );
  r.put(
    '/inquiries/:threadId/ai-instruction',
    authorize('ai.settings.manage'),
    validate({ params: threadIdParamSchema, body: setThreadAiInstructionBodySchema }),
    asyncHandler(inquiries.setAiInstruction),
  );
  r.get(
    '/support-messages',
    authorize('support.admin.read'),
    validate({ query: listAdminThreadsQuerySchema }),
    asyncHandler(support.listAdmin),
  );
  // Before `/:threadId` so the literal segment is not parsed as an id.
  r.get(
    '/support-messages/unread-count',
    authorize('support.admin.read'),
    validate({ query: adminUnreadCountQuerySchema }),
    asyncHandler(support.adminUnreadCount),
  );
  r.get(
    '/support-messages/:threadId',
    authorize('support.admin.read'),
    validate({ params: threadIdParamSchema }),
    asyncHandler(support.get),
  );

  r.get('/ai-settings', authorize('ai.settings.manage'), asyncHandler(ai.get));
  r.patch(
    '/ai-settings',
    authorize('ai.settings.manage'),
    validate({ body: updateAiSettingsBodySchema }),
    asyncHandler(ai.update),
  );

  return r;
}
