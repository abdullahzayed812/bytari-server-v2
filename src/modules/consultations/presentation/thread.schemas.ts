import { z } from 'zod';
import { paginationQuerySchema } from '../../../shared/http/pagination.js';
import {
  CONSULTATION_ANIMAL_TYPES,
  INQUIRY_CATEGORIES,
  MAX_MESSAGE_IMAGE_BYTES,
  MAX_MESSAGE_IMAGES,
  MESSAGE_BODY_MAX,
  THREAD_STATUSES,
} from '../domain/thread.constants.js';

/** Upper bound for the admin's fixed AI instruction. */
const AI_INSTRUCTION_MAX = 4000;

export const threadIdParamSchema = z.object({ threadId: z.string().uuid() });

const imageKeys = z.array(z.string().trim().min(1).max(1024)).max(MAX_MESSAGE_IMAGES).optional();

/**
 * `createdBy` / `senderUserId` / `senderType` / responder identity are NEVER
 * accepted — `.strict()` rejects any unknown key. The creator is `req.auth`.
 * `imageKeys` are storage keys from a prior `/attachments/upload-url` — the
 * server validates each one against the actual uploaded object.
 */
export const createConsultationBodySchema = z
  .object({
    body: z.string().trim().min(1).max(MESSAGE_BODY_MAX),
    /** Optional — one of the creator's OWNED animals (ownership verified server-side). */
    animalId: z.string().uuid().nullable().optional(),
    /** Optional generic animal type — lets a user consult about ANY animal, owned or not. */
    animalType: z.enum(CONSULTATION_ANIMAL_TYPES).nullable().optional(),
    imageKeys,
  })
  .strict();

export const createInquiryBodySchema = z
  .object({
    body: z.string().trim().min(1).max(MESSAGE_BODY_MAX),
    /** Defaults to GENERAL when omitted (older clients); any other value must be a known category. */
    category: z.enum(INQUIRY_CATEGORIES).default('GENERAL'),
    imageKeys,
  })
  .strict();

/** "تواصل معنا" — a support message. Body (+ optional images); no animal, no recipient. */
export const createSupportBodySchema = z
  .object({ body: z.string().trim().min(1).max(MESSAGE_BODY_MAX), imageKeys })
  .strict();

/**
 * A reply — text (links included) plus up to `MAX_MESSAGE_IMAGES` images. The
 * text may be empty only when at least one image is attached (an image-only
 * message); the stored body is then `''`.
 */
export const sendThreadMessageBodySchema = z
  .object({ body: z.string().trim().max(MESSAGE_BODY_MAX).default(''), imageKeys })
  .strict()
  .refine((v) => v.body.length > 0 || (v.imageKeys?.length ?? 0) > 0, {
    message: 'A message needs text or at least one image',
    path: ['body'],
  });

export const listThreadsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(THREAD_STATUSES).optional(),
  /** Inquiries only — ignored for other kinds. */
  category: z.enum(INQUIRY_CATEGORIES).optional(),
});

export const listAdminThreadsQuerySchema = listThreadsQuerySchema.extend({
  createdBy: z.string().uuid().optional(),
  /** `true` → only threads new to the responder team (unreviewed creator messages). */
  unread: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  search: z.string().trim().min(1).max(160).optional(),
});

/** `GET /admin/<kind>/unread-count` — the admin queue's "new" badge. */
export const adminUnreadCountQuerySchema = z
  .object({
    status: z.enum(THREAD_STATUSES).optional(),
    category: z.enum(INQUIRY_CATEGORIES).optional(),
  })
  .strict();

export const listMessagesQuerySchema = paginationQuerySchema;

const hasControlChar = (v: string): boolean => {
  for (let i = 0; i < v.length; i += 1) {
    const code = v.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

const attachmentFilename = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((v) => !v.includes('/') && !v.includes('\\') && !hasControlChar(v), {
    message: 'filename must not contain path separators or control characters',
  });
const attachmentMimeType = z.string().trim().min(1).max(255);

/** `POST /consultations/attachments/upload-url` / `POST /inquiries/attachments/upload-url`. */
export const attachmentUploadUrlBodySchema = z
  .object({
    filename: attachmentFilename,
    mimeType: attachmentMimeType,
    size: z.number().int().positive().max(MAX_MESSAGE_IMAGE_BYTES),
  })
  .strict();

export const updateAiSettingsBodySchema = z
  .object({
    consultationAiEnabled: z.boolean().optional(),
    inquiryAiEnabled: z.boolean().optional(),
    /** Admin's fixed AI instruction; `null` / `''` clears it. */
    consultationAiInstruction: z.string().max(AI_INSTRUCTION_MAX).nullable().optional(),
    inquiryAiInstruction: z.string().max(AI_INSTRUCTION_MAX).nullable().optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message:
      'Provide at least one of consultationAiEnabled, inquiryAiEnabled, consultationAiInstruction, inquiryAiInstruction',
  });

/** One conversation's own AI instruction (admin); `null` / `''` clears it. */
export const setThreadAiInstructionBodySchema = z
  .object({ aiInstruction: z.string().max(AI_INSTRUCTION_MAX).nullable() })
  .strict();

export type SetThreadAiInstructionBody = z.infer<typeof setThreadAiInstructionBodySchema>;
export type CreateConsultationBody = z.infer<typeof createConsultationBodySchema>;
export type CreateInquiryBody = z.infer<typeof createInquiryBodySchema>;
export type CreateSupportBody = z.infer<typeof createSupportBodySchema>;
export type SendThreadMessageBody = z.infer<typeof sendThreadMessageBodySchema>;
export type ListThreadsQuery = z.infer<typeof listThreadsQuerySchema>;
export type ListAdminThreadsQuery = z.infer<typeof listAdminThreadsQuerySchema>;
export type AdminUnreadCountQuery = z.infer<typeof adminUnreadCountQuerySchema>;
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;
export type UpdateAiSettingsBody = z.infer<typeof updateAiSettingsBodySchema>;
export type AttachmentUploadUrlBody = z.infer<typeof attachmentUploadUrlBodySchema>;
