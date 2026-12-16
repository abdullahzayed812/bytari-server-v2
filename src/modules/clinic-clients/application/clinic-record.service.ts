import type { Knex } from 'knex';
import type { Logger } from 'pino';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import type { EventBus } from '../../../shared/events/index.js';
import { buildObjectKey, StoragePrefix, type ObjectStorage } from '../../../infra/storage/index.js';
import { deleteReplacedObjects } from '../../../shared/storage/replaced-objects.js';
import { businessToday } from '../../../shared/time/business-date.js';
import type { AuditContext } from '../../audit/audit.types.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthorizationService } from '../../authorization/authorization.service.js';
import type { AuthPrincipal } from '../../authorization/authorization.types.js';
import type { ClinicClientKind } from '../domain/clinic-client.constants.js';
import type { ClinicClient } from '../domain/clinic-client.types.js';
import { isSectionVisibleToClient } from '../domain/clinic-client.sections.js';
import {
  ANIMAL_LINK_SECTIONS,
  CLINIC_RECORD_ATTACHMENT_MAX_BYTES,
  CLINIC_RECORD_ATTACHMENT_MIME,
  CLINIC_RECORD_SECTIONS,
  ClinicMedicalPermission,
  ClinicRecordAuditAction,
  ClinicRecordAuditEntity,
  ClinicRecordEvent,
  DEFAULT_STATUS,
  DUE_SOON_DAYS,
  FILE_SECTIONS,
  HEAD_COUNT_SECTIONS,
  LAB_RESULT_DATA_KEYS,
  LAB_UNFINISHED_STATUSES,
  PRIVATE_RECORD_SECTIONS,
  REMINDER_SECTIONS,
  SECTION_STATUSES,
  SECTION_WRITE_PERMISSION,
  STATUS_ACTION_SECTIONS,
  TIME_SECTIONS,
  type ClinicRecordSection,
} from '../domain/clinic-record.constants.js';
import { parseSectionData, type SectionData } from '../domain/clinic-record.data.js';
import type {
  ClinicDueRowDTO,
  ClinicLabRowDTO,
  ClinicRecord,
  ClinicRecordCreateInput,
  ClinicRecordDTO,
  ClinicRecordUpdateInput,
  ClinicRecordWriteInput,
  SectionStats,
  ViewerRecordDTO,
  ViewerSectionCounter,
} from '../domain/clinic-record.types.js';
import type {
  ClinicRecordInsert,
  ClinicRecordPatch,
  ClinicRecordRepository,
  ViewerScope,
} from '../infrastructure/clinic-record.repository.js';
import type { ClinicClientService } from './clinic-client.service.js';

export interface ClinicRecordActor {
  principal: AuthPrincipal;
  context?: AuditContext;
}

const UPLOAD_URL_TTL_SECONDS = 600;
/** Download links are minted per request after a scope check — keep them short. */
const DOWNLOAD_URL_TTL_SECONDS = 300;

type Caps = ReadonlySet<string> | 'ALL';

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === '23505';
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * Clinic Dashboard V36 Part 2 — breeder / field medical records.
 *
 * Clinic side: every route is already gated by `clinic.medical.<verb>`
 * (+ clinic operability); this service adds the per-section permissions
 * (treatments / vaccinations / lab request vs result / private notes), the
 * section field rules, optimistic concurrency, idempotent creation, attachment
 * scoping and the audit trail. Client side: read-only, only through a current
 * accepted relationship, only shared records of shared sections, never notes,
 * and after a re-link only what was shared since.
 */
export class ClinicRecordService {
  private readonly log: Logger;

  constructor(
    private readonly db: Knex,
    private readonly records: ClinicRecordRepository,
    private readonly clients: ClinicClientService,
    private readonly authz: AuthorizationService,
    private readonly storage: ObjectStorage,
    private readonly audit: AuditService,
    private readonly events: EventBus,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'clinic-record-service' });
  }

  // =====================================================================
  // clinic side — reads
  // =====================================================================

  async list(
    principal: AuthPrincipal,
    organizationId: string,
    clientId: string,
    section: ClinicRecordSection,
    page: number,
    pageSize: number,
  ): Promise<{ items: ClinicRecordDTO[]; total: number; stats: SectionStats }> {
    const caps = await this.caps(principal, organizationId);
    this.assertCanReadSection(caps, section);
    const client = await this.clients.findInClinic(organizationId, clientId);
    const [{ items, total }, stats] = await Promise.all([
      this.records.list(client.id, section, page, pageSize),
      this.records.stats(client.id, section, businessToday()),
    ]);
    return { items: items.map((r) => this.toClinicDTO(r)), total, stats };
  }

  async get(
    principal: AuthPrincipal,
    organizationId: string,
    clientId: string,
    recordId: string,
  ): Promise<ClinicRecordDTO> {
    const caps = await this.caps(principal, organizationId);
    const client = await this.clients.findInClinic(organizationId, clientId);
    const r = await this.records.findLive(client.id, recordId);
    if (!r) throw new NotFoundError('Record not found');
    this.assertCanReadSection(caps, r.section);
    return this.toClinicDTO(r);
  }

  /** The herd picker: this client's own "animals" entries. */
  async animals(
    organizationId: string,
    clientId: string,
  ): Promise<Array<{ id: string; title: string; headCount: number | null }>> {
    const client = await this.clients.findInClinic(organizationId, clientId);
    return this.records.listAnimals(client.id);
  }

  /** "التحاليل" — every lab of the clinic's breeders AND fields. */
  async labs(
    organizationId: string,
    filter: {
      status?: string;
      kind?: ClinicClientKind;
      search?: string;
      includeArchived: boolean;
      page: number;
      pageSize: number;
    },
  ): Promise<{ items: ClinicLabRowDTO[]; total: number }> {
    const { items, total } = await this.records.listLabs(organizationId, filter);
    return {
      items: items.map(({ record, client }) => ({
        id: record.id,
        client,
        title: record.title,
        date: record.date,
        status: record.status,
        animalLabel: record.animalLabel,
        hasAttachment: !!record.attachment,
      })),
      total,
    };
  }

  /** "التنبيهات الطبية" — appointments / reminders due within 7 days (active clients). */
  async due(organizationId: string): Promise<ClinicDueRowDTO[]> {
    const today = businessToday();
    const rows = await this.records.listDue(organizationId, today, addDays(today, DUE_SOON_DAYS));
    return rows.map(({ record, client }) => ({
      id: record.id,
      section: record.section as 'appoint' | 'remind',
      client,
      title: record.title,
      date: record.date,
      time: record.time,
      status: record.status,
    }));
  }

  /** Short-lived signed link to a record's file — scope re-checked on every call. */
  async attachmentUrl(
    principal: AuthPrincipal,
    organizationId: string,
    clientId: string,
    recordId: string,
  ): Promise<{ url: string; name: string | null; mimeType: string; expiresInSeconds: number }> {
    const caps = await this.caps(principal, organizationId);
    const client = await this.clients.findInClinic(organizationId, clientId);
    const r = await this.records.findLive(client.id, recordId);
    if (!r) throw new NotFoundError('Record not found');
    this.assertCanReadSection(caps, r.section);
    if (!r.attachment) throw new NotFoundError('This record has no file');
    return this.signedDownload(r);
  }

  // =====================================================================
  // clinic side — writes
  // =====================================================================

  async requestAttachmentUpload(
    principal: AuthPrincipal,
    organizationId: string,
    clientId: string,
    input: { section: ClinicRecordSection; filename: string; mimeType: string; size: number },
  ): Promise<{
    storageKey: string;
    uploadUrl: string;
    method: 'PUT';
    headers: Record<string, string>;
    expiresInSeconds: number;
  }> {
    const caps = await this.caps(principal, organizationId);
    if (
      !this.has(caps, ClinicMedicalPermission.CREATE) &&
      !this.has(caps, ClinicMedicalPermission.UPDATE)
    ) {
      throw this.denied(ClinicMedicalPermission.CREATE);
    }
    this.assertSectionWrite(caps, input.section);
    if (input.section === 'lab') this.require(caps, ClinicMedicalPermission.LAB_RESULT);
    const client = await this.clients.findInClinic(organizationId, clientId);
    this.assertWritable(client);
    this.assertFile(input.mimeType, input.size);
    const storageKey = buildObjectKey(this.prefixFor(client), input.filename);
    const uploadUrl = await this.storage.getSignedUrl(storageKey, {
      operation: 'put',
      expiresIn: UPLOAD_URL_TTL_SECONDS,
      contentType: input.mimeType,
    });
    return {
      storageKey,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': input.mimeType },
      expiresInSeconds: UPLOAD_URL_TTL_SECONDS,
    };
  }

  async create(
    organizationId: string,
    clientId: string,
    input: ClinicRecordCreateInput,
    actor: ClinicRecordActor,
  ): Promise<{ record: ClinicRecordDTO; created: boolean }> {
    const caps = await this.caps(actor.principal, organizationId);
    this.assertSectionWrite(caps, input.section);

    // Idempotent retry: the same request id returns the record it created.
    if (input.clientRequestId) {
      const prior = await this.records.findByRequestId(organizationId, input.clientRequestId);
      if (prior) return { record: this.replayed(prior, clientId, input.section), created: false };
    }

    const authorName =
      (await this.clients.userDisplayName(actor.principal.userId)) ?? actor.principal.userId;
    await this.clients.findInClinic(organizationId, clientId);
    if (input.attachment && input.section === 'lab') {
      // The lab report file is part of the result.
      this.require(caps, ClinicMedicalPermission.LAB_RESULT);
    }
    const attachment = input.attachment
      ? await this.resolveAttachment(organizationId, clientId, input.attachment)
      : null;

    let record: ClinicRecord;
    let client: ClinicClient;
    try {
      ({ record, client } = await this.db.transaction(async (tx) => {
        const c = await this.lockClient(organizationId, clientId, tx);
        this.assertWritable(c);
        const values = await this.buildValues(
          caps,
          c,
          input.section,
          input.entryMode,
          input,
          null,
          tx,
        );
        const insert: ClinicRecordInsert = {
          organizationId,
          clinicClientId: c.id,
          section: input.section,
          entryMode: input.entryMode,
          ...values,
          attachment,
          createdByUserId: actor.principal.userId,
          createdByName: authorName,
          clientRequestId: input.clientRequestId ?? null,
        };
        if (input.section === 'files' && input.entryMode === 'FULL' && !attachment) {
          throw new BadRequestError('A file is required', {
            details: [{ path: 'attachment', message: 'required', rule: 'required' }],
          });
        }
        const created = await this.records.insert(insert, tx);
        await this.recordAudit(tx, ClinicRecordAuditAction.CREATED, created, actor, {
          shared: created.shared,
          entryMode: created.entryMode,
          status: created.status,
          hasAttachment: !!created.attachment,
        });
        return { record: created, client: c };
      }));
    } catch (err) {
      // A concurrent retry with the same request id won the insert.
      if (isUniqueViolation(err) && input.clientRequestId) {
        const prior = await this.records.findByRequestId(organizationId, input.clientRequestId);
        if (prior) return { record: this.replayed(prior, clientId, input.section), created: false };
      }
      throw err;
    }
    if (record.shared) await this.publishShared(client, record);
    return { record: this.toClinicDTO(record), created: true };
  }

  async update(
    organizationId: string,
    clientId: string,
    recordId: string,
    input: ClinicRecordUpdateInput,
    actor: ClinicRecordActor,
  ): Promise<ClinicRecordDTO> {
    const caps = await this.caps(actor.principal, organizationId);
    let replacedKey: string | null = null;
    let newKey: string | null = null;
    await this.clients.findInClinic(organizationId, clientId);
    const pre = await this.records.findLive(clientId, recordId);
    if (!pre) throw new NotFoundError('Record not found');
    this.assertSectionWrite(caps, pre.section);
    let attachment: ClinicRecordInsert['attachment'] | undefined;
    if (input.attachment === undefined) attachment = undefined;
    else if (input.attachment === null) attachment = null;
    else if (pre.attachment && input.attachment.storageKey === pre.attachment.key) {
      // Re-saving the same file (maybe renamed): keep its verified metadata.
      attachment = {
        ...pre.attachment,
        name: input.attachment.name?.trim().slice(0, 200) || pre.attachment.name,
      };
    } else {
      attachment = await this.resolveAttachment(organizationId, clientId, input.attachment);
    }

    const { record, client, becameShared } = await this.db.transaction(async (tx) => {
      const c = await this.lockClient(organizationId, clientId, tx);
      this.assertWritable(c);
      const current = await this.records.lockLive(c.id, recordId, tx);
      if (!current) throw new NotFoundError('Record not found');
      this.assertVersion(current, input.expectedVersion);
      const values = await this.buildValues(
        caps,
        c,
        current.section,
        current.entryMode,
        input,
        current,
        tx,
      );
      const nextAttachment = attachment === undefined ? current.attachment : attachment;
      if (current.section === 'files' && current.entryMode === 'FULL' && !nextAttachment) {
        throw new BadRequestError('A file is required', {
          details: [{ path: 'attachment', message: 'required', rule: 'required' }],
        });
      }
      if (
        current.section === 'lab' &&
        attachment !== undefined &&
        (attachment?.key ?? null) !== (current.attachment?.key ?? null)
      ) {
        this.require(caps, ClinicMedicalPermission.LAB_RESULT);
      }
      const changed = this.changedFields(current, values, attachment);
      const patch: ClinicRecordPatch = {
        ...values,
        updatedByUserId: actor.principal.userId,
        ...(attachment !== undefined ? { attachment } : {}),
      };
      const becameShared = !current.shared && values.shared;
      const updated = await this.records.update(current.id, patch, becameShared, tx);
      await this.recordAudit(tx, ClinicRecordAuditAction.UPDATED, updated, actor, {
        fields: changed,
        fromVersion: current.version,
      });
      if (attachment !== undefined && current.attachment?.key !== (attachment?.key ?? undefined)) {
        replacedKey = current.attachment?.key ?? null;
        newKey = attachment?.key ?? null;
      }
      return { record: updated, client: c, becameShared };
    });
    if (replacedKey) {
      await deleteReplacedObjects(this.storage, this.log, [replacedKey], [newKey], {
        clinicRecordId: recordId,
      });
    }
    if (becameShared) await this.publishShared(client, record);
    return this.toClinicDTO(record);
  }

  /** The design's "تم / إلغاء" buttons on appointments and reminders. */
  async setStatus(
    organizationId: string,
    clientId: string,
    recordId: string,
    input: { status: string; expectedVersion: number },
    actor: ClinicRecordActor,
  ): Promise<ClinicRecordDTO> {
    const caps = await this.caps(actor.principal, organizationId);
    const record = await this.db.transaction(async (tx) => {
      const c = await this.lockClient(organizationId, clientId, tx);
      this.assertWritable(c);
      const current = await this.records.lockLive(c.id, recordId, tx);
      if (!current) throw new NotFoundError('Record not found');
      this.assertSectionWrite(caps, current.section);
      if (!STATUS_ACTION_SECTIONS.has(current.section)) {
        throw new BadRequestError('This section has no status actions');
      }
      if (!SECTION_STATUSES[current.section]?.includes(input.status)) {
        throw new BadRequestError('Invalid status for this section', {
          details: [{ path: 'status', message: input.status, rule: 'enum' }],
        });
      }
      this.assertVersion(current, input.expectedVersion);
      if (current.status === input.status) return current;
      const updated = await this.records.update(
        current.id,
        { status: input.status, updatedByUserId: actor.principal.userId },
        false,
        tx,
      );
      await this.recordAudit(tx, ClinicRecordAuditAction.STATUS_CHANGED, updated, actor, {
        from: current.status,
        to: input.status,
      });
      return updated;
    });
    return this.toClinicDTO(record);
  }

  /**
   * "حذف السجل" — a soft delete: the row stays for the audit trail (and its
   * herd links keep their label); it disappears from the clinic and the client.
   */
  async remove(
    organizationId: string,
    clientId: string,
    recordId: string,
    expectedVersion: number | undefined,
    actor: ClinicRecordActor,
  ): Promise<void> {
    const caps = await this.caps(actor.principal, organizationId);
    await this.db.transaction(async (tx) => {
      const c = await this.lockClient(organizationId, clientId, tx);
      this.assertWritable(c);
      const current = await this.records.lockLive(c.id, recordId, tx);
      if (!current) throw new NotFoundError('Record not found');
      this.assertSectionWrite(caps, current.section);
      if (expectedVersion !== undefined) this.assertVersion(current, expectedVersion);
      await this.records.softDelete(current.id, actor.principal.userId, tx);
      await this.recordAudit(tx, ClinicRecordAuditAction.DELETED, current, actor, {
        version: current.version,
      });
    });
  }

  // =====================================================================
  // client viewer — "عياداتي" (breeder) / "عيادات الحقل" (field owner)
  // =====================================================================

  async viewerList(
    userId: string,
    relationId: string,
    section: ClinicRecordSection,
    page: number,
    pageSize: number,
  ): Promise<{ items: ViewerRecordDTO[]; total: number; stats: SectionStats }> {
    const { client, scope } = await this.viewerSection(userId, relationId, section);
    const [{ items, total }, stats] = await Promise.all([
      this.records.list(client.id, section, page, pageSize, scope),
      this.records.stats(client.id, section, businessToday(), scope),
    ]);
    return { items: items.map((r) => this.toViewerDTO(r)), total, stats };
  }

  async viewerCounters(userId: string, relationId: string): Promise<ViewerSectionCounter[]> {
    const { client, sections } = await this.clients.viewerAccess(userId, relationId);
    const visible = sections
      .map((s) => s.key)
      .filter(
        (k): k is ClinicRecordSection =>
          (CLINIC_RECORD_SECTIONS as readonly string[]).includes(k) &&
          !PRIVATE_RECORD_SECTIONS.has(k as ClinicRecordSection),
      );
    const today = businessToday();
    const rows = await this.records.viewerCounters(
      client.id,
      userId,
      visible,
      this.scopeOf(client),
      today,
      addDays(today, DUE_SOON_DAYS),
    );
    const by = new Map(rows.map((r) => [r.section, r]));
    return visible.map((section) => ({
      section,
      unread: by.get(section)?.unread ?? 0,
      due: by.get(section)?.due ?? 0,
      total: by.get(section)?.total ?? 0,
    }));
  }

  async viewerMarkRead(
    userId: string,
    relationId: string,
    section: ClinicRecordSection,
  ): Promise<void> {
    const { client } = await this.viewerSection(userId, relationId, section);
    await this.records.markRead(client.id, userId, section);
  }

  async viewerAttachmentUrl(
    userId: string,
    relationId: string,
    recordId: string,
  ): Promise<{ url: string; name: string | null; mimeType: string; expiresInSeconds: number }> {
    const { client, sections } = await this.clients.viewerAccess(userId, relationId);
    const r = await this.records.findLive(client.id, recordId);
    if (
      !r ||
      !this.viewerCanSee(
        client,
        sections.map((s) => s.key),
        r,
      ) ||
      !r.attachment ||
      this.resultWithheld(r)
    ) {
      throw new NotFoundError('Record not found');
    }
    return this.signedDownload(r);
  }

  // =====================================================================
  // rules
  // =====================================================================

  /**
   * Validate the merged record (stored values overlaid with the input) against
   * the section's design and return the column values to write.
   */
  private async buildValues(
    caps: Caps,
    client: ClinicClient,
    section: ClinicRecordSection,
    entryMode: 'FULL' | 'QUICK',
    input: ClinicRecordWriteInput,
    current: ClinicRecord | null,
    tx: Knex.Transaction,
  ): Promise<
    Omit<
      ClinicRecordInsert,
      | 'organizationId'
      | 'clinicClientId'
      | 'section'
      | 'entryMode'
      | 'attachment'
      | 'createdByUserId'
      | 'createdByName'
      | 'clientRequestId'
    >
  > {
    const quick = entryMode === 'QUICK';
    const pick = <K extends keyof ClinicRecordWriteInput>(
      k: K,
      fallback: ClinicRecordWriteInput[K],
    ): ClinicRecordWriteInput[K] => (input[k] !== undefined ? input[k] : fallback);
    const bad = (path: string, message: string): BadRequestError =>
      new BadRequestError(message, { details: [{ path, message, rule: 'section' }] });

    const title = String(pick('title', current?.title) ?? '').trim();
    if (!title) throw bad('title', 'title is required');
    const date = pick('date', current?.date);
    if (!date) throw bad('date', 'date is required');
    const details = pick('details', current?.details ?? null) ?? null;

    const time = pick('time', current?.time ?? null) ?? null;
    if (time !== null && (quick || !TIME_SECTIONS.has(section))) {
      throw bad('time', 'this section has no time');
    }
    if (!quick && section === 'appoint' && time === null) throw bad('time', 'time is required');

    const reminderDate = pick('reminderDate', current?.reminderDate ?? null) ?? null;
    if (reminderDate !== null && !quick && !REMINDER_SECTIONS.has(section)) {
      throw bad('reminderDate', 'this section has no reminder date');
    }

    let headCount = pick('headCount', current?.headCount ?? null) ?? null;
    if (headCount !== null && (quick || !HEAD_COUNT_SECTIONS.has(section))) {
      throw bad('headCount', 'this section has no head count');
    }
    if (!quick && section === 'animals' && headCount === null) headCount = 1;

    // --- status --------------------------------------------------------
    const allowed = SECTION_STATUSES[section];
    let status = pick('status', current?.status ?? null) ?? null;
    if (!allowed) {
      if (status !== null) throw bad('status', 'this section has no status');
    } else {
      if (status !== null && !allowed.includes(status)) throw bad('status', 'invalid status');
      if (status === null && !quick) status = DEFAULT_STATUS[section] ?? null;
    }

    // --- herd link ------------------------------------------------------
    const animalRecordId = pick('animalRecordId', current?.animalRecordId ?? null) ?? null;
    let animalLabel = pick('animalLabel', current?.animalLabel ?? null) ?? null;
    if (
      (animalRecordId !== null || animalLabel !== null) &&
      (quick || !ANIMAL_LINK_SECTIONS.has(section))
    ) {
      throw bad('animal', 'this section has no animal / herd field');
    }
    if (animalRecordId !== null) {
      if (animalRecordId !== current?.animalRecordId) {
        const herd = await this.records.findLive(client.id, animalRecordId, tx);
        if (!herd || herd.section !== 'animals') {
          throw new BadRequestError('The animal / herd is not one of this client’s files', {
            code: ErrorCode.CLINIC_RECORD_ANIMAL_INVALID,
            details: [{ path: 'animalRecordId', message: animalRecordId, rule: 'sameClient' }],
          });
        }
        animalLabel = herd.title; // snapshot: survives the herd entry's later deletion
      } else {
        animalLabel = current?.animalLabel ?? animalLabel;
      }
    }

    // --- section fields ---------------------------------------------------
    let data: SectionData = {};
    if (quick) {
      if (input.data && Object.keys(input.data).length > 0) {
        throw bad('data', 'a quick entry has no section fields');
      }
    } else {
      const merged = { ...(current?.data ?? {}), ...(input.data ?? {}) };
      const parsed = parseSectionData(section, merged);
      if (!parsed.ok) {
        throw new BadRequestError('Invalid section fields', {
          details: parsed.issues.map((i) => ({
            path: ['data', ...i.path].join('.'),
            message: i.message,
            rule: i.code,
          })),
        });
      }
      data = parsed.data;
      if (section === 'rx' && !data.medications)
        throw bad('data.medications', 'medications are required');
    }

    // --- sharing --------------------------------------------------------
    let shared = pick('shared', current?.shared ?? false) ?? false;
    if (PRIVATE_RECORD_SECTIONS.has(section)) shared = false; // notes stay with the clinic

    // --- file -----------------------------------------------------------
    if (input.attachment && !quick && !FILE_SECTIONS.has(section)) {
      throw bad('attachment', 'this section has no file');
    }

    // --- lab: request vs result -------------------------------------------
    if (section === 'lab') {
      const resultTouched = this.labResultTouched(current, { details, status, data });
      if (resultTouched) this.require(caps, ClinicMedicalPermission.LAB_RESULT);
    }

    return {
      title,
      details,
      date,
      time,
      reminderDate,
      status,
      headCount,
      animalRecordId,
      animalLabel,
      data,
      shared,
    };
  }

  /** Does this lab write set / change any part of the result? */
  private labResultTouched(
    current: ClinicRecord | null,
    next: { details: string | null; status: string | null; data: SectionData },
  ): boolean {
    const was = current?.data ?? {};
    for (const k of LAB_RESULT_DATA_KEYS) {
      if ((was[k] ?? null) !== (next.data[k] ?? null)) return true;
    }
    if ((current?.details ?? null) !== next.details) return true;
    const prevStatus = current ? current.status : null;
    if (prevStatus !== next.status) {
      // Opening a request (PENDING) is the request side; any other status is a result.
      if (!(current === null && (next.status === 'PENDING' || next.status === null))) return true;
    }
    return false;
  }

  private changedFields(
    current: ClinicRecord,
    next: Record<string, unknown>,
    attachment: unknown,
  ): string[] {
    const out: string[] = [];
    const cmp: Array<[string, unknown, unknown]> = [
      ['title', current.title, next.title],
      ['details', current.details, next.details],
      ['date', current.date, next.date],
      ['time', current.time, next.time],
      ['reminderDate', current.reminderDate, next.reminderDate],
      ['status', current.status, next.status],
      ['headCount', current.headCount, next.headCount],
      [
        'animal',
        `${current.animalRecordId}|${current.animalLabel}`,
        `${String(next.animalRecordId)}|${String(next.animalLabel)}`,
      ],
      ['data', JSON.stringify(current.data), JSON.stringify(next.data)],
      ['shared', current.shared, next.shared],
    ];
    for (const [k, a, b] of cmp) if (a !== b) out.push(k);
    if (attachment !== undefined) out.push('attachment');
    return out;
  }

  private viewerCanSee(client: ClinicClient, sectionKeys: string[], r: ClinicRecord): boolean {
    if (!r.shared || PRIVATE_RECORD_SECTIONS.has(r.section)) return false;
    if (!sectionKeys.includes(r.section)) return false;
    if (client.sharedHistoryFrom && (!r.sharedAt || r.sharedAt < client.sharedHistoryFrom)) {
      return false;
    }
    return true;
  }

  /** Design decision: a shared lab whose result is not final shows the test, not the values. */
  private resultWithheld(r: ClinicRecord): boolean {
    return (
      r.section === 'lab' &&
      r.status !== null &&
      (LAB_UNFINISHED_STATUSES as readonly string[]).includes(r.status)
    );
  }

  private async viewerSection(
    userId: string,
    relationId: string,
    section: ClinicRecordSection,
  ): Promise<{ client: ClinicClient; scope: ViewerScope }> {
    const { client, sections } = await this.clients.viewerAccess(userId, relationId);
    if (PRIVATE_RECORD_SECTIONS.has(section) || !sections.some((s) => s.key === section)) {
      throw new NotFoundError('Section not shared');
    }
    return { client, scope: this.scopeOf(client) };
  }

  private scopeOf(client: ClinicClient): ViewerScope {
    return { sharedFrom: client.sharedHistoryFrom };
  }

  // =====================================================================
  // permissions
  // =====================================================================

  private async caps(principal: AuthPrincipal, organizationId: string): Promise<Caps> {
    if (this.authz.isAdmin(principal)) return 'ALL';
    const ctx = await this.authz.getOrganizationMembershipContext(principal.userId, organizationId);
    if (!ctx) return new Set();
    if (ctx.isOwner) return 'ALL';
    return new Set(ctx.permissions);
  }

  private has(caps: Caps, permission: string): boolean {
    return caps === 'ALL' || caps.has(permission);
  }

  private denied(permission: string): ForbiddenError {
    return new ForbiddenError(`Missing required organization permission: ${permission}`, {
      code: ErrorCode.PERMISSION_DENIED,
    });
  }

  private require(caps: Caps, permission: string): void {
    if (!this.has(caps, permission)) throw this.denied(permission);
  }

  private assertCanReadSection(caps: Caps, section: ClinicRecordSection): void {
    this.require(caps, ClinicMedicalPermission.READ);
    if (section === 'notes') this.require(caps, ClinicMedicalPermission.NOTES);
  }

  private assertSectionWrite(caps: Caps, section: ClinicRecordSection): void {
    const extra = SECTION_WRITE_PERMISSION[section];
    if (extra) this.require(caps, extra);
  }

  // =====================================================================
  // helpers
  // =====================================================================

  private async lockClient(
    organizationId: string,
    clientId: string,
    tx: Knex.Transaction,
  ): Promise<ClinicClient> {
    const rows: Array<{ id: string }> = await tx('clinic_clients')
      .where({ id: clientId, organization_id: organizationId })
      .forUpdate()
      .select('id');
    const row = rows[0];
    if (!row) throw new NotFoundError('Client not found');
    return this.clients.findInClinic(organizationId, clientId);
  }

  /** Design: "استعد المربي قبل تعديل السجل" — an archived client's records are read-only. */
  private assertWritable(c: ClinicClient): void {
    if (c.archivedAt) {
      throw new ConflictError('This client is archived — restore it first', {
        code: ErrorCode.CLINIC_CLIENT_ARCHIVED,
      });
    }
  }

  private assertVersion(current: ClinicRecord, expected: number): void {
    if (current.version !== expected) {
      throw new ConflictError('The record was changed by someone else — reload it', {
        code: ErrorCode.CLINIC_RECORD_VERSION_CONFLICT,
        details: [{ path: 'expectedVersion', message: String(current.version), rule: 'version' }],
      });
    }
  }

  /** A replayed create must be the same request (same client + section). */
  private replayed(
    prior: ClinicRecord,
    clientId: string,
    section: ClinicRecordSection,
  ): ClinicRecordDTO {
    if (prior.clinicClientId !== clientId || prior.section !== section || prior.deletedAt) {
      throw new ConflictError('This request id was already used for another record', {
        code: ErrorCode.CONFLICT,
      });
    }
    return this.toClinicDTO(prior);
  }

  private prefixFor(client: Pick<ClinicClient, 'organizationId' | 'id'>): string {
    return `${StoragePrefix.clinicClientRecords}/${client.organizationId}/${client.id}`;
  }

  private assertFile(mimeType: string, size: number): void {
    if (!Number.isInteger(size) || size <= 0 || size > CLINIC_RECORD_ATTACHMENT_MAX_BYTES) {
      throw new BadRequestError(
        `file exceeds the ${CLINIC_RECORD_ATTACHMENT_MAX_BYTES}-byte limit`,
        { code: ErrorCode.FILE_TOO_LARGE },
      );
    }
    if (!(CLINIC_RECORD_ATTACHMENT_MIME as readonly string[]).includes(mimeType)) {
      throw new BadRequestError(`MIME type "${mimeType}" is not allowed`, {
        code: ErrorCode.UNSUPPORTED_FILE_TYPE,
      });
    }
  }

  /**
   * A new key must be under THIS client's prefix and exist with an allowed
   * (sniffed) type and size — a record can never reference another clinic's,
   * another client's or another feature's object.
   */
  private async resolveAttachment(
    organizationId: string,
    clientId: string,
    input: { storageKey: string; name?: string | null },
  ): Promise<{ key: string; name: string | null; mime: string; size: number }> {
    const name = input.name?.trim().slice(0, 200) || null;
    if (!input.storageKey.startsWith(`${this.prefixFor({ organizationId, id: clientId })}/`)) {
      throw new BadRequestError('storage key does not belong to this client’s uploads', {
        code: ErrorCode.STORAGE_KEY_MISMATCH,
      });
    }
    const head = await this.storage.head(input.storageKey);
    if (!head) {
      throw new BadRequestError('no uploaded object exists at that storage key', {
        code: ErrorCode.STORAGE_OBJECT_MISSING,
      });
    }
    this.assertFile(head.contentType ?? '', head.size);
    return { key: input.storageKey, name, mime: head.contentType!, size: head.size };
  }

  private async signedDownload(
    r: ClinicRecord,
  ): Promise<{ url: string; name: string | null; mimeType: string; expiresInSeconds: number }> {
    const a = r.attachment!;
    const url = await this.storage.getSignedUrl(a.key, {
      operation: 'get',
      expiresIn: DOWNLOAD_URL_TTL_SECONDS,
    });
    return { url, name: a.name, mimeType: a.mime, expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS };
  }

  private toClinicDTO(r: ClinicRecord): ClinicRecordDTO {
    return {
      id: r.id,
      clientId: r.clinicClientId,
      section: r.section,
      entryMode: r.entryMode,
      title: r.title,
      details: r.details,
      date: r.date,
      time: r.time,
      reminderDate: r.reminderDate,
      status: r.status,
      headCount: r.headCount,
      animal:
        r.animalRecordId || r.animalLabel
          ? { recordId: r.animalRecordId, label: r.animalLabel }
          : null,
      data: r.data,
      shared: r.shared,
      attachment: r.attachment
        ? { name: r.attachment.name, mimeType: r.attachment.mime, size: r.attachment.size }
        : null,
      createdBy: { userId: r.createdByUserId, name: r.createdByName },
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      edited: r.version > 1,
      version: r.version,
    };
  }

  private toViewerDTO(r: ClinicRecord): ViewerRecordDTO {
    const withheld = this.resultWithheld(r);
    const data: SectionData = { ...r.data };
    if (withheld) for (const k of LAB_RESULT_DATA_KEYS) delete data[k];
    return {
      id: r.id,
      section: r.section,
      entryMode: r.entryMode,
      title: r.title,
      details: withheld ? null : r.details,
      date: r.date,
      time: r.time,
      reminderDate: r.reminderDate,
      status: r.status,
      headCount: r.headCount,
      animalLabel: r.animalLabel,
      data,
      attachment:
        r.attachment && !withheld
          ? { name: r.attachment.name, mimeType: r.attachment.mime, size: r.attachment.size }
          : null,
      createdByName: r.createdByName,
      createdAt: r.createdAt.toISOString(),
      resultWithheld: withheld,
    };
  }

  private async recordAudit(
    tx: Knex.Transaction,
    action: string,
    r: ClinicRecord,
    actor: ClinicRecordActor,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    // Metadata carries the subject + workflow facts, never medical content.
    await this.audit.record(
      {
        action,
        entityType: ClinicRecordAuditEntity.CLINIC_RECORD,
        entityId: r.id,
        actorUserId: actor.principal.userId,
        metadata: {
          organizationId: r.organizationId,
          clinicClientId: r.clinicClientId,
          section: r.section,
          ...extra,
        },
        context: actor.context,
      },
      tx,
    );
  }

  /**
   * After commit: tell the linked client a record is now visible to them —
   * only when it really is (current link, section shared and not locked). The
   * payload carries ids and the section key, never the record's content.
   */
  private async publishShared(client: ClinicClient, r: ClinicRecord): Promise<void> {
    try {
      if (PRIVATE_RECORD_SECTIONS.has(r.section)) return;
      const targetUserId = await this.clients.currentClientUserId(client);
      if (!targetUserId) return;
      const sections = await this.clients.sectionsFor(client);
      if (!isSectionVisibleToClient(client.kind, sections, r.section)) return;
      this.events.publish(ClinicRecordEvent.SHARED, {
        relationId: client.id,
        organizationId: client.organizationId,
        kind: client.kind,
        farmOrganizationId: client.farmOrganizationId,
        section: r.section,
        recordId: r.id,
        targetUserId,
      });
    } catch (err) {
      this.log.error({ err, recordId: r.id }, 'failed to publish clinic record shared event');
    }
  }
}
