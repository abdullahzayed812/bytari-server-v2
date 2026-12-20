import { rooms } from '../../../infra/realtime/index.js';
import { AuditAction } from '../../audit/audit.types.js';
import {
  MAX_MESSAGE_IMAGES,
  type AiSettingKey,
  type ThreadKind,
} from '../domain/thread.constants.js';

/** Everything that differs between a Consultation and an Inquiry. */
export interface ThreadKindConfig {
  kind: ThreadKind;
  threadTable: string;
  messageTable: string;
  /** Consultations may reference an owned animal; inquiries never do. */
  hasAnimal: boolean;
  /** Consultations may name a generic animal type (`consultations.animal_type`). */
  hasAnimalType: boolean;
  /** Inquiries carry a category (`inquiries.category`). */
  hasCategory: boolean;
  aiSettingKey: AiSettingKey;
  /** Actor eligible to CREATE: 'ANY_USER' (pet owner) | 'APPROVED_VET'. */
  createEligibility: 'ANY_USER' | 'APPROVED_VET';
  /**
   * Whether a domain supervisor must ALSO be an approved veterinarian to hold
   * RESPONDER access (true for the clinical CONSULTATION / INQUIRY kinds;
   * false for SUPPORT — an app-support agent is not a vet). ADMIN is always
   * exempt.
   */
  responderRequiresApprovedVet: boolean;
  /**
   * Whether a newly created thread of this kind gets an automatic AI reply
   * (when the matching `ai_settings` flag is also on). `true` for the clinical
   * CONSULTATION / INQUIRY kinds; `false` for SUPPORT ("تواصل معنا"), which is
   * human-only. The thread is always OPEN and freely writable by the creator —
   * only CLOSE (or a manual sender block) stops them.
   */
  aiAutoRespond: boolean;
  /**
   * Max image attachments allowed per message (the initial one and replies).
   * `0` would disable attachments for the kind — `SupportThreadService`
   * rejects any `imageKeys` and the upload-url endpoint 400s. Every kind,
   * SUPPORT included, now allows them.
   */
  maxAttachmentImages: number;
  /**
   * `reopen` — Admin reopening of a closed AI thread (`null` = the kind cannot
   * be reopened: SUPPORT is human-only and has no AI session to continue).
   */
  perms: { read: string; respond: string; close: string; adminRead: string; reopen: string | null };
  auditActions: {
    created: string;
    closed: string;
    reopened: string;
    aiInstructionUpdated: string;
    blocked: string;
    unblocked: string;
  };
  events: {
    created: string;
    message: string;
    closed: string;
    reopened: string;
    blocked: string;
    unblocked: string;
  };
  /** Public field name for the parent id in message DTOs. */
  parentIdField: 'consultationId' | 'inquiryId' | 'supportId';
  room: (id: string) => string;
}

export const CONSULTATION_CONFIG: ThreadKindConfig = {
  kind: 'CONSULTATION',
  threadTable: 'consultations',
  messageTable: 'consultation_messages',
  hasAnimal: true,
  hasAnimalType: true,
  hasCategory: false,
  aiSettingKey: 'CONSULTATION_AI',
  createEligibility: 'ANY_USER',
  responderRequiresApprovedVet: true,
  aiAutoRespond: true,
  maxAttachmentImages: MAX_MESSAGE_IMAGES,
  perms: {
    read: 'consultation.read',
    respond: 'consultation.respond',
    close: 'consultation.close',
    adminRead: 'consultation.admin.read',
    reopen: 'consultation.reopen',
  },
  auditActions: {
    created: AuditAction.CONSULTATION_CREATED,
    closed: AuditAction.CONSULTATION_CLOSED,
    reopened: AuditAction.CONSULTATION_REOPENED,
    aiInstructionUpdated: AuditAction.CONSULTATION_AI_INSTRUCTION_UPDATED,
    blocked: AuditAction.CONSULTATION_SENDER_BLOCKED,
    unblocked: AuditAction.CONSULTATION_SENDER_UNBLOCKED,
  },
  events: {
    created: 'consultation.created',
    message: 'consultation.message.created',
    closed: 'consultation.closed',
    reopened: 'consultation.reopened',
    blocked: 'consultation.sender_blocked',
    unblocked: 'consultation.sender_unblocked',
  },
  parentIdField: 'consultationId',
  room: rooms.consultation,
};

export const INQUIRY_CONFIG: ThreadKindConfig = {
  kind: 'INQUIRY',
  threadTable: 'inquiries',
  messageTable: 'inquiry_messages',
  hasAnimal: false,
  hasAnimalType: false,
  hasCategory: true,
  aiSettingKey: 'INQUIRY_AI',
  createEligibility: 'APPROVED_VET',
  responderRequiresApprovedVet: true,
  aiAutoRespond: true,
  maxAttachmentImages: MAX_MESSAGE_IMAGES,
  perms: {
    read: 'inquiry.read',
    respond: 'inquiry.respond',
    close: 'inquiry.close',
    adminRead: 'inquiry.admin.read',
    reopen: 'inquiry.reopen',
  },
  auditActions: {
    created: AuditAction.INQUIRY_CREATED,
    closed: AuditAction.INQUIRY_CLOSED,
    reopened: AuditAction.INQUIRY_REOPENED,
    aiInstructionUpdated: AuditAction.INQUIRY_AI_INSTRUCTION_UPDATED,
    blocked: AuditAction.INQUIRY_SENDER_BLOCKED,
    unblocked: AuditAction.INQUIRY_SENDER_UNBLOCKED,
  },
  events: {
    created: 'inquiry.created',
    message: 'inquiry.message.created',
    closed: 'inquiry.closed',
    reopened: 'inquiry.reopened',
    blocked: 'inquiry.sender_blocked',
    unblocked: 'inquiry.sender_unblocked',
  },
  parentIdField: 'inquiryId',
  room: rooms.inquiry,
};

/**
 * "تواصل معنا" — a support message to the administration. Same kernel as an
 * inquiry (no animal), but creation is open to ANY signed-in user and the
 * responder side is the SUPPORT system-supervisor domain (or ADMIN).
 */
export const SUPPORT_CONFIG: ThreadKindConfig = {
  kind: 'SUPPORT',
  threadTable: 'support_threads',
  messageTable: 'support_thread_messages',
  hasAnimal: false,
  hasAnimalType: false,
  hasCategory: false,
  aiSettingKey: 'SUPPORT_AI',
  createEligibility: 'ANY_USER',
  responderRequiresApprovedVet: false,
  // "تواصل معنا" is human-only — no automatic AI reply.
  aiAutoRespond: false,
  // Support messages do not get image attachments — see the file header.
  maxAttachmentImages: MAX_MESSAGE_IMAGES,
  perms: {
    read: 'support.read',
    respond: 'support.respond',
    close: 'support.close',
    adminRead: 'support.admin.read',
    reopen: null,
  },
  auditActions: {
    created: AuditAction.SUPPORT_MESSAGE_CREATED,
    closed: AuditAction.SUPPORT_MESSAGE_CLOSED,
    // Unused — SUPPORT cannot be reopened and has no AI (perms.reopen === null).
    reopened: AuditAction.SUPPORT_MESSAGE_CLOSED,
    aiInstructionUpdated: AuditAction.SUPPORT_MESSAGE_CLOSED,
    blocked: AuditAction.SUPPORT_MESSAGE_SENDER_BLOCKED,
    unblocked: AuditAction.SUPPORT_MESSAGE_SENDER_UNBLOCKED,
  },
  events: {
    created: 'support.created',
    message: 'support.message.created',
    closed: 'support.closed',
    reopened: 'support.reopened',
    blocked: 'support.sender_blocked',
    unblocked: 'support.sender_unblocked',
  },
  parentIdField: 'supportId',
  room: rooms.support,
};
