import type { Knex } from 'knex';
import type { Logger } from 'pino';
import { BadRequestError, ConflictError, NotFoundError } from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import type { ObjectStorage } from '../../../infra/storage/index.js';
import { deleteReplacedObjects } from '../../../shared/storage/replaced-objects.js';
import { businessToday } from '../../../shared/time/business-date.js';
import { redactMetadata } from '../../audit/audit.service.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { InventoryService, SalesActor } from '../../sales/application/inventory.service.js';
import { addDays } from '../../sales/application/inventory.service.js';
import {
  computeDose,
  DoseInputError,
  doseNumber,
  doseRuleUsable,
  doseUnitByWeight,
  type DoseInputs,
  type DoseMode,
  type DoseProfile,
} from '../../sales/domain/dose.js';
import type { ReceiptCurrency } from '../../sales/domain/sales.constants.js';
import {
  ACTIVITY_DETAIL_KEYS,
  OFFICE_DATES_WINDOW_DAYS,
  OrgToolsAuditAction,
  OrgToolsAuditEntity,
  RECEIPT_PRESETS,
  type OfficeEntryKind,
  type ReceiptColors,
  type ReceiptTemplate,
} from '../domain/org-tools.constants.js';
import type {
  ActivityActorDTO,
  ActivityDTO,
  DoseCalculationDTO,
  DoseCalculationRow,
  OfficeEntryDTO,
  OfficeEntryRow,
  ReceiptSettingsDTO,
} from '../domain/org-tools.types.js';
import type {
  OfficeEntryFields,
  OrgToolsRepository,
} from '../infrastructure/org-tools.repository.js';

export interface SaveDoseInput {
  itemId: string;
  batchId?: string | null;
  mode: DoseMode;
  ruleIndex: number;
  inputs: DoseInputs;
  clientRequestId?: string | null;
}

export interface ReceiptSettingsInput extends ReceiptColors {
  template: ReceiptTemplate;
  /** undefined = keep; null = back to the organization logo. */
  logoKey?: string | null;
  /** "عملة الوصل"; undefined = keep. */
  currency?: ReceiptCurrency;
}

export interface OfficeEntryInput {
  kind: OfficeEntryKind;
  quick: boolean;
  title: string;
  details?: string | null;
  date: string;
  time?: string | null;
  reminderDate?: string | null;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

const sameColors = (a: ReceiptColors, b: ReceiptColors): boolean =>
  a.lineColor.toLowerCase() === b.lineColor.toLowerCase() &&
  a.secondaryColor.toLowerCase() === b.secondaryColor.toLowerCase() &&
  a.softColor.toLowerCase() === b.softColor.toLowerCase() &&
  a.bgColor.toLowerCase() === b.bgColor.toLowerCase();

/**
 * Slice C tools. Routes have authorized the exact operation; every read and
 * write here is scoped to the URL organization.
 */
export class OrgToolsService {
  private readonly log: Logger;

  constructor(
    private readonly db: Knex,
    private readonly repo: OrgToolsRepository,
    private readonly inventory: InventoryService,
    private readonly storage: ObjectStorage,
    private readonly audit: AuditService,
    private readonly userName: (userId: string) => Promise<string | null>,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'org-tools-service' });
  }

  // =====================================================================
  // dose calculator — "حفظ الحساب في السجل"
  // =====================================================================

  /**
   * Re-computes the vet's calculation from the item's stored regimen and
   * saves an immutable snapshot. Never touches stock ("لا تخصم المواد من المخزون").
   */
  async saveCalculation(
    organizationId: string,
    input: SaveDoseInput,
    actor: SalesActor,
  ): Promise<{ calculation: DoseCalculationDTO; created: boolean }> {
    if (input.clientRequestId) {
      const prior = await this.repo.findCalculationByRequest(organizationId, input.clientRequestId);
      if (prior) return { calculation: this.toCalcDTO(prior), created: false };
    }
    const item = await this.repo.findItem(organizationId, input.itemId);
    if (!item) throw new NotFoundError('Item not found');
    if (item.archived_at) {
      throw new ConflictError('The item is archived', { code: ErrorCode.INVENTORY_ITEM_ARCHIVED });
    }
    const n = doseNumber(item.dose_concentration);
    const profile: DoseProfile = {
      itemType: item.item_type,
      activeIngredient: item.active_ingredient,
      concentration: n === null ? null : String(n),
      concUnit: item.dose_conc_unit,
    };
    const rule = (item.dose_rules ?? [])[input.ruleIndex];
    if (!rule || !doseRuleUsable(rule, profile, input.mode)) {
      throw new ConflictError('Choose a reviewed, complete dose regimen', {
        code: ErrorCode.DOSE_RULE_NOT_USABLE,
      });
    }
    let batch: { id: string; batch_no: string | null; expiry_date: string | null } | null = null;
    if (input.batchId) {
      batch = await this.repo.findBatch(organizationId, item.id, input.batchId);
      if (!batch) throw new NotFoundError('Batch not found');
      if (batch.expiry_date && batch.expiry_date < businessToday()) {
        throw new ConflictError('This batch has expired — the calculation is blocked', {
          code: ErrorCode.DOSE_BATCH_EXPIRED,
        });
      }
    }
    // Keep only the inputs this regimen uses.
    const group = input.mode === 'GROUP';
    const inputs: DoseInputs = {
      count: group ? (input.inputs.count ?? null) : null,
      weight: doseUnitByWeight(rule.unit) ? (input.inputs.weight ?? null) : null,
      water: rule.route === 'WATER' ? (input.inputs.water ?? null) : null,
      feed: rule.route === 'FEED' ? (input.inputs.feed ?? null) : null,
    };
    let result;
    try {
      result = computeDose(profile, rule, inputs, input.mode);
    } catch (err) {
      if (err instanceof DoseInputError) {
        throw new BadRequestError('The calculation inputs are invalid', {
          code: ErrorCode.DOSE_INPUT_INVALID,
          details: [{ path: 'inputs', message: err.issue, rule: err.issue }],
        });
      }
      throw err;
    }
    const author = (await this.userName(actor.principal.userId)) ?? actor.principal.userId;
    try {
      const row = await this.repo.insertCalculation({
        organizationId,
        itemId: item.id,
        batchId: batch?.id ?? null,
        itemName: item.name,
        batchNo: batch?.batch_no ?? null,
        expiryDate: batch?.expiry_date ?? null,
        mode: input.mode,
        species: rule.species,
        rule,
        concentration: profile.concentration,
        concUnit: profile.concUnit,
        inputs,
        result,
        createdByUserId: actor.principal.userId,
        createdByName: author,
        clientRequestId: input.clientRequestId ?? null,
      });
      return { calculation: this.toCalcDTO(row), created: true };
    } catch (err) {
      if (isUniqueViolation(err) && input.clientRequestId) {
        const prior = await this.repo.findCalculationByRequest(
          organizationId,
          input.clientRequestId,
        );
        if (prior) return { calculation: this.toCalcDTO(prior), created: false };
      }
      throw err;
    }
  }

  async listCalculations(
    organizationId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: DoseCalculationDTO[]; total: number }> {
    const { items, total } = await this.repo.listCalculations(organizationId, page, pageSize);
    return { items: items.map((r) => this.toCalcDTO(r)), total };
  }

  private toCalcDTO(r: DoseCalculationRow): DoseCalculationDTO {
    return {
      id: r.id,
      itemId: r.item_id,
      itemName: r.item_name,
      batchNo: r.batch_no,
      expiryDate: r.expiry_date,
      mode: r.mode,
      species: r.species,
      rule: r.rule,
      concentration: r.concentration === null ? null : String(Number(r.concentration)),
      concUnit: r.conc_unit,
      inputs: r.inputs,
      result: r.result,
      createdByName: r.created_by_name,
      createdAt: r.created_at.toISOString(),
    };
  }

  // =====================================================================
  // receipt settings — "إعدادات الوصل"
  // =====================================================================

  async getReceiptSettings(organizationId: string): Promise<ReceiptSettingsDTO> {
    const row = await this.repo.getReceiptSettings(organizationId);
    if (!row) {
      return {
        template: 'DEFAULT',
        ...RECEIPT_PRESETS.DEFAULT,
        currency: 'IQD',
        logoUrl: null,
        hasCustomLogo: false,
      };
    }
    return {
      template: row.template,
      lineColor: row.line_color,
      secondaryColor: row.secondary_color,
      softColor: row.soft_color,
      bgColor: row.bg_color,
      currency: row.currency ?? 'IQD',
      logoUrl: await this.inventory.imageUrl(row.logo_key),
      hasCustomLogo: row.logo_key !== null,
    };
  }

  async updateReceiptSettings(
    organizationId: string,
    input: ReceiptSettingsInput,
    actor: SalesActor,
  ): Promise<ReceiptSettingsDTO> {
    if (input.logoKey) await this.inventory.assertUploadedImage(input.logoKey);
    const colors: ReceiptColors = {
      lineColor: input.lineColor.toLowerCase(),
      secondaryColor: input.secondaryColor.toLowerCase(),
      softColor: input.softColor.toLowerCase(),
      bgColor: input.bgColor.toLowerCase(),
    };
    // A preset whose colours were changed afterwards is a custom design.
    const template: ReceiptTemplate =
      input.template !== 'CUSTOM' && !sameColors(RECEIPT_PRESETS[input.template], colors)
        ? 'CUSTOM'
        : input.template;
    let previousLogo: string | null = null;
    await this.db.transaction(async (tx) => {
      const current = await this.repo.lockReceiptSettings(organizationId, tx);
      previousLogo = current?.logo_key ?? null;
      await this.repo.upsertReceiptSettings(
        organizationId,
        { ...colors, template, logoKey: input.logoKey, currency: input.currency },
        actor.principal.userId,
        tx,
      );
      await this.audit.record(
        {
          action: OrgToolsAuditAction.RECEIPT_SETTINGS_UPDATED,
          entityType: OrgToolsAuditEntity.RECEIPT_SETTINGS,
          entityId: organizationId,
          actorUserId: actor.principal.userId,
          metadata: {
            organizationId,
            template,
            ...(input.currency ? { currency: input.currency } : {}),
            ...(input.currency && current && current.currency !== input.currency
              ? { previousCurrency: current.currency }
              : {}),
            logoChanged: input.logoKey !== undefined,
          },
          context: actor.context,
        },
        tx,
      );
    });
    if (input.logoKey !== undefined) {
      await deleteReplacedObjects(this.storage, this.log, [previousLogo], [input.logoKey], {
        organizationId,
        receiptLogo: true,
      });
    }
    return this.getReceiptSettings(organizationId);
  }

  requestLogoUpload(input: {
    filename: string;
    mimeType: string;
    size: number;
  }): ReturnType<InventoryService['requestImageUpload']> {
    return this.inventory.requestImageUpload(input);
  }

  // =====================================================================
  // activity log — "سجل النشاط"
  // =====================================================================

  async activity(
    organizationId: string,
    filter: { actorUserId?: string; page: number; pageSize: number },
  ): Promise<{ items: ActivityDTO[]; total: number; actors: ActivityActorDTO[] }> {
    const [owner, page, actors] = await Promise.all([
      this.repo.ownerOf(organizationId),
      this.repo.listActivity(organizationId, filter),
      this.repo.activityActors(organizationId),
    ]);
    const nameOf = (first: string | null, last: string | null): string =>
      [first, last].filter(Boolean).join(' ').trim() || '—';
    return {
      total: page.total,
      actors: actors.map((a) => ({
        userId: a.user_id,
        name: nameOf(a.first_name, a.last_name),
        isOwner: a.user_id === owner,
      })),
      items: page.items.map((r) => {
        const meta = (redactMetadata(r.metadata ?? {}) ?? {}) as Record<string, unknown>;
        const details: Record<string, string | number> = {};
        for (const k of ACTIVITY_DETAIL_KEYS) {
          const v = meta[k];
          if (typeof v === 'number' || (typeof v === 'string' && v.length <= 200)) details[k] = v;
        }
        return {
          id: r.id,
          actorUserId: r.actor_user_id,
          actorName: nameOf(r.actor_first_name, r.actor_last_name),
          actorIsOwner: r.actor_user_id !== null && r.actor_user_id === owner,
          action: r.action,
          entityType: r.entity_type,
          subject: r.subject,
          details,
          createdAt: r.created_at.toISOString(),
        };
      }),
    };
  }

  // =====================================================================
  // office customer dates / notes — V47 "المواعيد والتذكيرات" · "الملاحظات"
  // =====================================================================

  async listEntries(
    organizationId: string,
    clientId: string,
    kind: OfficeEntryKind,
  ): Promise<OfficeEntryDTO[]> {
    await this.mustCustomer(organizationId, clientId);
    const today = businessToday();
    return (await this.repo.listEntries(organizationId, clientId, kind)).map((r) =>
      this.toEntryDTO(r, today),
    );
  }

  async createEntry(
    organizationId: string,
    clientId: string,
    input: OfficeEntryInput,
    actor: SalesActor,
  ): Promise<OfficeEntryDTO> {
    const customer = await this.mustCustomer(organizationId, clientId);
    if (customer.archived_at && input.kind === 'DATE') {
      throw new ConflictError('Restore the customer before adding a new date', {
        code: ErrorCode.CLINIC_CLIENT_ARCHIVED,
      });
    }
    const fields = this.entryFields(input);
    const author = (await this.userName(actor.principal.userId)) ?? actor.principal.userId;
    const id = await this.db.transaction(async (tx) => {
      const entryId = await this.repo.insertEntry(
        organizationId,
        clientId,
        fields,
        { userId: actor.principal.userId, name: author },
        tx,
      );
      await this.recordEntryAudit(
        tx,
        OrgToolsAuditAction.OFFICE_CUSTOMER_ENTRY_CREATED,
        entryId,
        organizationId,
        actor,
        { kind: fields.kind, title: fields.title },
      );
      return entryId;
    });
    return this.mustEntryDTO(organizationId, clientId, id);
  }

  async updateEntry(
    organizationId: string,
    clientId: string,
    entryId: string,
    input: Omit<OfficeEntryInput, 'kind' | 'quick'>,
    actor: SalesActor,
  ): Promise<OfficeEntryDTO> {
    await this.mustCustomer(organizationId, clientId);
    await this.db.transaction(async (tx) => {
      const entry = await this.repo.findEntry(organizationId, clientId, entryId, tx);
      if (!entry) throw new NotFoundError('Entry not found');
      const fields = this.entryFields({ ...input, kind: entry.kind, quick: false });
      await this.repo.updateEntry(entryId, fields, tx);
      await this.recordEntryAudit(
        tx,
        OrgToolsAuditAction.OFFICE_CUSTOMER_ENTRY_UPDATED,
        entryId,
        organizationId,
        actor,
        { kind: entry.kind, title: fields.title },
      );
    });
    return this.mustEntryDTO(organizationId, clientId, entryId);
  }

  async deleteEntry(
    organizationId: string,
    clientId: string,
    entryId: string,
    actor: SalesActor,
  ): Promise<void> {
    await this.mustCustomer(organizationId, clientId);
    await this.db.transaction(async (tx) => {
      const entry = await this.repo.findEntry(organizationId, clientId, entryId, tx);
      if (!entry) throw new NotFoundError('Entry not found');
      await this.repo.deleteEntry(entryId, actor.principal.userId, tx);
      await this.recordEntryAudit(
        tx,
        OrgToolsAuditAction.OFFICE_CUSTOMER_ENTRY_DELETED,
        entryId,
        organizationId,
        actor,
        { kind: entry.kind, title: entry.title },
      );
    });
  }

  /** The office's "المواعيد والتذكيرات": the next 7 days + reminders that are due. */
  async upcomingDates(organizationId: string): Promise<OfficeEntryDTO[]> {
    const today = businessToday();
    const rows = await this.repo.upcomingDates(
      organizationId,
      today,
      addDays(today, OFFICE_DATES_WINDOW_DAYS),
    );
    return rows.map((r) => this.toEntryDTO(r, today));
  }

  private entryFields(input: OfficeEntryInput): OfficeEntryFields {
    // A quick entry ("إدخال سريع") is title + details + date only.
    const time = input.quick ? null : (input.time ?? null);
    const reminderDate = input.quick ? null : (input.reminderDate ?? null);
    if (input.kind === 'DATE' && reminderDate && reminderDate > input.date) {
      throw new BadRequestError('The reminder must not be after the date', {
        code: ErrorCode.VALIDATION_ERROR,
        details: [{ path: 'reminderDate', message: 'after date', rule: 'max' }],
      });
    }
    return {
      kind: input.kind,
      quick: input.quick,
      title: input.title.trim(),
      details: input.details?.trim() || null,
      date: input.date,
      time,
      reminderDate,
    };
  }

  private async mustCustomer(
    organizationId: string,
    clientId: string,
  ): Promise<{ id: string; archived_at: Date | null }> {
    const c = await this.repo.findCustomer(organizationId, clientId);
    if (!c) throw new NotFoundError('Customer not found');
    return c;
  }

  private async mustEntryDTO(
    organizationId: string,
    clientId: string,
    entryId: string,
  ): Promise<OfficeEntryDTO> {
    const row = await this.repo.findEntry(organizationId, clientId, entryId);
    if (!row) throw new NotFoundError('Entry not found');
    return this.toEntryDTO(row, businessToday());
  }

  private toEntryDTO(r: OfficeEntryRow, today: string): OfficeEntryDTO {
    return {
      id: r.id,
      clientId: r.client_id,
      ...(r.client_name !== undefined ? { clientName: r.client_name } : {}),
      kind: r.kind,
      quick: r.quick,
      title: r.title,
      details: r.details,
      date: r.entry_date,
      time: r.entry_time,
      reminderDate: r.reminder_date,
      reminderDue:
        r.kind === 'DATE' &&
        r.reminder_date !== null &&
        r.reminder_date <= today &&
        r.entry_date >= today,
      createdByName: r.created_by_name,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    };
  }

  private async recordEntryAudit(
    tx: Knex.Transaction,
    action: string,
    entryId: string,
    organizationId: string,
    actor: SalesActor,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        action,
        entityType: OrgToolsAuditEntity.OFFICE_CUSTOMER_ENTRY,
        entityId: entryId,
        actorUserId: actor.principal.userId,
        metadata: { organizationId, ...extra },
        context: actor.context,
      },
      tx,
    );
  }
}
