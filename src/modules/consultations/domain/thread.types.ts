import type {
  ConsultationAnimalType,
  InquiryCategory,
  MessageSource,
  ThreadKind,
  ThreadStatus,
} from './thread.constants.js';

// --- internal aggregates -------------------------------------------

export interface SupportThread {
  id: string;
  createdByUserId: string;
  animalId: string | null;
  /** CONSULTATION only — generic animal type (may be set without an owned animal). */
  animalType: ConsultationAnimalType | null;
  /** INQUIRY only. */
  category: InquiryCategory | null;
  /** Excerpt of the first (opening) message, when the query loaded it. */
  preview: string | null;
  status: ThreadStatus;
  senderBlockedAt: string | null;
  aiResponded: boolean;
  /**
   * An Admin reopened the thread after a close: while OPEN, the AI answers every
   * creator message without auto-closing. Cleared on every close.
   */
  aiContinued: boolean;
  /** Admin's instruction for THIS conversation only (never shown to the creator). */
  aiInstruction: string | null;
  lastMessageAt: string | null;
  closedAt: string | null;
  closedByUserId: string | null;
  /**
   * Responder-side "new": a creator message arrived after the responder team
   * last opened the thread. Only computed by the list/find queries.
   */
  responderUnread: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadMessage {
  id: string;
  threadId: string;
  senderUserId: string | null;
  source: MessageSource;
  body: string;
  /** Storage keys of attached images (CONSULTATION / INQUIRY only — always `[]` for SUPPORT). */
  imageKeys: string[];
  deletedAt: string | null;
  createdAt: string;
}

// --- API DTOs ----------------------------------------------------

export interface ThreadDTO {
  id: string;
  kind: ThreadKind;
  status: ThreadStatus;
  createdByUserId: string;
  animalId: string | null;
  animalType: ConsultationAnimalType | null;
  category: InquiryCategory | null;
  /**
   * Card title — threads have no separate title field, so the card shows the
   * beginning of the opening message (null for a soft-deleted opener).
   */
  preview: string | null;
  senderBlocked: boolean;
  aiResponded: boolean;
  /** Reopened by an Admin: the AI keeps answering until the thread is closed again. */
  aiContinued: boolean;
  lastMessageAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadMessageDTO {
  id: string;
  threadId: string;
  senderUserId: string | null;
  source: MessageSource;
  /** `null` for a soft-deleted message. */
  body: string | null;
  /** Resolved image URLs — the raw storage key never leaves the server. */
  imageUrls: string[];
  deletedAt: string | null;
  createdAt: string;
}

// --- rows ------------------------------------------------------

export interface ThreadRow {
  id: string;
  created_by_user_id: string;
  animal_id?: string | null;
  /** Only on `consultations`. */
  animal_type?: string | null;
  /** Only on `inquiries`. */
  category?: string | null;
  /** Computed by the list/find queries (sub-select), not a column. */
  first_message_preview?: string | null;
  /** Computed by the list/find queries (sub-select), not a column. */
  responder_unread?: boolean | null;
  responder_read_at?: Date | null;
  status: string;
  sender_blocked_at: Date | null;
  ai_responded: boolean;
  ai_continued?: boolean | null;
  ai_instruction?: string | null;
  last_message_at: Date | null;
  closed_at: Date | null;
  closed_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ThreadMessageRow {
  id: string;
  thread_id: string;
  sender_user_id: string | null;
  source: string;
  body: string;
  /** Absent/`null` for `support_thread_messages`, which has no such column. */
  image_keys?: string[] | null;
  deleted_at: Date | null;
  created_at: Date;
}

export function rowToThread(row: ThreadRow): SupportThread {
  return {
    id: row.id,
    createdByUserId: row.created_by_user_id,
    animalId: row.animal_id ?? null,
    animalType: (row.animal_type as ConsultationAnimalType | null | undefined) ?? null,
    category: (row.category as InquiryCategory | null | undefined) ?? null,
    preview: row.first_message_preview ?? null,
    status: row.status as ThreadStatus,
    senderBlockedAt: row.sender_blocked_at ? row.sender_blocked_at.toISOString() : null,
    aiResponded: row.ai_responded,
    aiContinued: row.ai_continued === true,
    aiInstruction: row.ai_instruction ?? null,
    lastMessageAt: row.last_message_at ? row.last_message_at.toISOString() : null,
    closedAt: row.closed_at ? row.closed_at.toISOString() : null,
    closedByUserId: row.closed_by_user_id,
    responderUnread: row.responder_unread === true,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function rowToThreadMessage(row: ThreadMessageRow): ThreadMessage {
  return {
    id: row.id,
    threadId: row.thread_id,
    senderUserId: row.sender_user_id,
    source: row.source as MessageSource,
    body: row.body,
    imageKeys: row.image_keys ?? [],
    deletedAt: row.deleted_at ? row.deleted_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
  };
}

export function toThreadDTO(kind: ThreadKind, t: SupportThread): ThreadDTO {
  return {
    id: t.id,
    kind,
    status: t.status,
    createdByUserId: t.createdByUserId,
    animalId: t.animalId,
    animalType: t.animalType,
    category: t.category,
    preview: t.preview,
    senderBlocked: t.senderBlockedAt !== null,
    aiResponded: t.aiResponded,
    aiContinued: t.aiContinued,
    lastMessageAt: t.lastMessageAt,
    closedAt: t.closedAt,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

/** Admin / responder queue row: the thread plus whether it is new to the responder team. */
export interface AdminThreadDTO extends ThreadDTO {
  responderUnread: boolean;
}

/**
 * The thread as an AI manager (`ai.settings.manage`) sees it: plus the
 * conversation-specific AI instruction, which never reaches the creator or a
 * supervisor.
 */
export interface AiManagedThreadDTO extends ThreadDTO {
  aiInstruction: string | null;
}

export function toAdminThreadDTO(kind: ThreadKind, t: SupportThread): AdminThreadDTO {
  return { ...toThreadDTO(kind, t), responderUnread: t.responderUnread };
}

/**
 * `imageUrls` is left empty here — resolving storage keys to URLs needs
 * `ObjectStorage`, which this pure converter doesn't have. The service layer
 * overwrites it (see `SupportThreadService.resolveMessageDto`).
 */
export function toThreadMessageDTO(m: ThreadMessage): ThreadMessageDTO {
  return {
    id: m.id,
    threadId: m.threadId,
    senderUserId: m.senderUserId,
    source: m.source,
    body: m.deletedAt ? null : m.body,
    imageUrls: [],
    deletedAt: m.deletedAt,
    createdAt: m.createdAt,
  };
}

export interface ListThreadsFilter {
  page: number;
  pageSize: number;
  status?: ThreadStatus;
  createdByUserId?: string;
  /** INQUIRY only. */
  category?: InquiryCategory;
  /** Admin queue: only threads with a creator message the responders have not opened yet. */
  unread?: boolean;
  /** Admin queue: creator name / email / phone, a thread id, or message text. */
  search?: string;
}
