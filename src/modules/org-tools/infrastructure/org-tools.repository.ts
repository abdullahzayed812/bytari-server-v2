import type { Knex } from 'knex';
import type { ReceiptCurrency } from '../../sales/domain/sales.constants.js';
import type { ItemRow } from '../../sales/domain/sales.types.js';
import type {
  OfficeEntryKind,
  ReceiptColors,
  ReceiptTemplate,
} from '../domain/org-tools.constants.js';
import type {
  ActivityRow,
  DoseCalculationRow,
  OfficeEntryRow,
  ReceiptSettingsRow,
} from '../domain/org-tools.types.js';

export interface DoseCalculationInsert {
  organizationId: string;
  itemId: string;
  batchId: string | null;
  itemName: string;
  batchNo: string | null;
  expiryDate: string | null;
  mode: string;
  species: string;
  rule: unknown;
  concentration: string | null;
  concUnit: string | null;
  inputs: unknown;
  result: unknown;
  createdByUserId: string;
  createdByName: string;
  clientRequestId: string | null;
}

export interface OfficeEntryFields {
  kind: OfficeEntryKind;
  quick: boolean;
  title: string;
  details: string | null;
  date: string;
  time: string | null;
  reminderDate: string | null;
}

const ENTRY_COLUMNS = [
  'e.id',
  'e.organization_id',
  'e.client_id',
  'e.kind',
  'e.quick',
  'e.title',
  'e.details',
  'e.entry_date',
  'e.entry_time',
  'e.reminder_date',
  'e.created_by_name',
  'e.created_at',
  'e.updated_at',
];

export class OrgToolsRepository {
  constructor(private readonly db: Knex) {}

  private conn(trx?: Knex.Transaction): Knex | Knex.Transaction {
    return trx ?? this.db;
  }

  // --- dose calculations ------------------------------------------------------------

  async findItem(organizationId: string, itemId: string): Promise<ItemRow | null> {
    const row = (await this.db('inventory_items')
      .where({ id: itemId, organization_id: organizationId })
      .first()) as ItemRow | undefined;
    return row ?? null;
  }

  async findBatch(
    organizationId: string,
    itemId: string,
    batchId: string,
  ): Promise<{ id: string; batch_no: string | null; expiry_date: string | null } | null> {
    const row = await this.db('inventory_batches')
      .where({ id: batchId, item_id: itemId, organization_id: organizationId })
      .first('id', 'batch_no', 'expiry_date');
    return row ?? null;
  }

  async insertCalculation(input: DoseCalculationInsert): Promise<DoseCalculationRow> {
    const [row] = (await this.db('dose_calculations')
      .insert({
        organization_id: input.organizationId,
        item_id: input.itemId,
        batch_id: input.batchId,
        item_name: input.itemName,
        batch_no: input.batchNo,
        expiry_date: input.expiryDate,
        mode: input.mode,
        species: input.species,
        rule: JSON.stringify(input.rule),
        concentration: input.concentration,
        conc_unit: input.concUnit,
        inputs: JSON.stringify(input.inputs),
        result: JSON.stringify(input.result),
        created_by_user_id: input.createdByUserId,
        created_by_name: input.createdByName,
        client_request_id: input.clientRequestId,
      })
      .returning('*')) as DoseCalculationRow[];
    return row!;
  }

  async findCalculationByRequest(
    organizationId: string,
    requestId: string,
  ): Promise<DoseCalculationRow | null> {
    const row = (await this.db('dose_calculations')
      .where({ organization_id: organizationId, client_request_id: requestId })
      .first()) as DoseCalculationRow | undefined;
    return row ?? null;
  }

  async listCalculations(
    organizationId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: DoseCalculationRow[]; total: number }> {
    const base = this.db('dose_calculations').where({ organization_id: organizationId });
    const countRow = (await base.clone().count<{ count: string }>({ count: '*' }).first()) as
      { count: string } | undefined;
    const items = (await base
      .clone()
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(pageSize)
      .offset((page - 1) * pageSize)) as DoseCalculationRow[];
    return { items, total: Number(countRow?.count ?? 0) };
  }

  // --- receipt settings -------------------------------------------------------------

  async getReceiptSettings(organizationId: string): Promise<ReceiptSettingsRow | null> {
    const row = (await this.db('org_receipt_settings')
      .where({ organization_id: organizationId })
      .first()) as ReceiptSettingsRow | undefined;
    return row ?? null;
  }

  async upsertReceiptSettings(
    organizationId: string,
    values: ReceiptColors & {
      template: ReceiptTemplate;
      logoKey?: string | null;
      currency?: ReceiptCurrency;
    },
    userId: string,
    trx: Knex.Transaction,
  ): Promise<void> {
    const row: Record<string, unknown> = {
      organization_id: organizationId,
      template: values.template,
      line_color: values.lineColor,
      secondary_color: values.secondaryColor,
      soft_color: values.softColor,
      bg_color: values.bgColor,
      updated_by_user_id: userId,
      updated_at: trx.fn.now(),
    };
    if (values.logoKey !== undefined) row.logo_key = values.logoKey;
    if (values.currency !== undefined) row.currency = values.currency;
    await trx('org_receipt_settings')
      .insert(row)
      .onConflict('organization_id')
      .merge(Object.keys(row).filter((k) => k !== 'organization_id'));
  }

  async lockReceiptSettings(
    organizationId: string,
    trx: Knex.Transaction,
  ): Promise<ReceiptSettingsRow | null> {
    const row = (await trx('org_receipt_settings')
      .where({ organization_id: organizationId })
      .forUpdate()
      .first()) as ReceiptSettingsRow | undefined;
    return row ?? null;
  }

  // --- activity log -----------------------------------------------------------------

  /** Owner + every user who has ever held a membership (any status). */
  private staffIds(organizationId: string): Knex.QueryBuilder {
    return this.db
      .select('owner_user_id as user_id')
      .from('organizations')
      .where({ id: organizationId })
      .whereNotNull('owner_user_id')
      .union((u) => {
        void u
          .select('user_id')
          .from('organization_memberships')
          .where({ organization_id: organizationId });
      });
  }

  async listActivity(
    organizationId: string,
    filter: { actorUserId?: string; page: number; pageSize: number },
  ): Promise<{ items: ActivityRow[]; total: number }> {
    const scope = (qb: Knex.QueryBuilder): Knex.QueryBuilder => {
      void qb
        .where((w) => {
          void w.whereRaw(`a.metadata->>'organizationId' = ?`, [organizationId]).orWhere((x) => {
            void x.where('a.entity_type', 'ORGANIZATION').where('a.entity_id', organizationId);
          });
        })
        .whereIn('a.actor_user_id', this.staffIds(organizationId));
      if (filter.actorUserId) void qb.where('a.actor_user_id', filter.actorUserId);
      return qb;
    };
    const countRow = (await scope(this.db('audit_logs as a'))
      .count<{ count: string }>({ count: '*' })
      .first()) as { count: string } | undefined;
    const items = (await scope(
      this.db('audit_logs as a')
        .leftJoin('users as u', 'u.id', 'a.actor_user_id')
        // The row's subject, read now (so older entries get it too) and only
        // from this organization's own rows.
        .leftJoin('inventory_items as ii', (j) => {
          void j
            .on('ii.id', 'a.entity_id')
            .andOnVal('a.entity_type', 'INVENTORY_ITEM')
            .andOnVal('ii.organization_id', organizationId);
        })
        .leftJoin('suppliers as sp', (j) => {
          void j
            .on('sp.id', 'a.entity_id')
            .andOnVal('a.entity_type', 'SUPPLIER')
            .andOnVal('sp.organization_id', organizationId);
        })
        .leftJoin('org_expenses as ex', (j) => {
          void j
            .on('ex.id', 'a.entity_id')
            .andOnVal('a.entity_type', 'ORG_EXPENSE')
            .andOnVal('ex.organization_id', organizationId);
        })
        .select(
          this.db.raw('COALESCE(ii.name, sp.name, ex.description) AS subject'),
          'a.id',
          'a.actor_user_id',
          'a.action',
          'a.entity_type',
          'a.metadata',
          'a.created_at',
          'u.first_name as actor_first_name',
          'u.last_name as actor_last_name',
        ),
    )
      .orderBy('a.created_at', 'desc')
      .orderBy('a.id', 'desc')
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize)) as ActivityRow[];
    return { items, total: Number(countRow?.count ?? 0) };
  }

  async ownerOf(organizationId: string): Promise<string | null> {
    const row = await this.db('organizations').where({ id: organizationId }).first('owner_user_id');
    return row?.owner_user_id ?? null;
  }

  /** The people of the filter chips: owner + current / former members. */
  async activityActors(
    organizationId: string,
  ): Promise<Array<{ user_id: string; first_name: string | null; last_name: string | null }>> {
    return (await this.db('users as u')
      .whereIn('u.id', this.staffIds(organizationId))
      .select('u.id as user_id', 'u.first_name', 'u.last_name')
      .orderBy('u.first_name')) as Array<{
      user_id: string;
      first_name: string | null;
      last_name: string | null;
    }>;
  }

  // --- office customer entries ------------------------------------------------------

  async findCustomer(
    organizationId: string,
    clientId: string,
  ): Promise<{ id: string; archived_at: Date | null } | null> {
    const row = await this.db('clinic_clients')
      .where({ id: clientId, organization_id: organizationId, kind: 'CUSTOMER' })
      .first('id', 'archived_at');
    return row ?? null;
  }

  async listEntries(
    organizationId: string,
    clientId: string,
    kind: OfficeEntryKind,
  ): Promise<OfficeEntryRow[]> {
    return (await this.db('office_customer_entries as e')
      .where({ 'e.organization_id': organizationId, 'e.client_id': clientId, 'e.kind': kind })
      .whereNull('e.deleted_at')
      .select(ENTRY_COLUMNS)
      .orderBy('e.entry_date', 'desc')
      .orderBy('e.created_at', 'desc')) as OfficeEntryRow[];
  }

  async findEntry(
    organizationId: string,
    clientId: string,
    entryId: string,
    trx?: Knex.Transaction,
  ): Promise<OfficeEntryRow | null> {
    const row = await this.conn(trx)('office_customer_entries as e')
      .where({ 'e.id': entryId, 'e.organization_id': organizationId, 'e.client_id': clientId })
      .whereNull('e.deleted_at')
      .first(ENTRY_COLUMNS);
    return row ?? null;
  }

  async insertEntry(
    organizationId: string,
    clientId: string,
    f: OfficeEntryFields,
    author: { userId: string; name: string },
    trx: Knex.Transaction,
  ): Promise<string> {
    const [row] = await trx('office_customer_entries')
      .insert({
        organization_id: organizationId,
        client_id: clientId,
        kind: f.kind,
        quick: f.quick,
        title: f.title,
        details: f.details,
        entry_date: f.date,
        entry_time: f.time,
        reminder_date: f.reminderDate,
        created_by_user_id: author.userId,
        created_by_name: author.name,
      })
      .returning('id');
    return row!.id;
  }

  async updateEntry(
    entryId: string,
    f: Omit<OfficeEntryFields, 'kind' | 'quick'>,
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx('office_customer_entries').where({ id: entryId }).update({
      title: f.title,
      details: f.details,
      entry_date: f.date,
      entry_time: f.time,
      reminder_date: f.reminderDate,
      updated_at: trx.fn.now(),
    });
  }

  async deleteEntry(entryId: string, userId: string, trx: Knex.Transaction): Promise<void> {
    await trx('office_customer_entries').where({ id: entryId }).update({
      deleted_at: trx.fn.now(),
      deleted_by_user_id: userId,
      updated_at: trx.fn.now(),
    });
  }

  /** Upcoming dates of active customers (the design's `datesNext`). */
  async upcomingDates(
    organizationId: string,
    today: string,
    until: string,
  ): Promise<OfficeEntryRow[]> {
    return (await this.db('office_customer_entries as e')
      .join('clinic_clients as c', 'c.id', 'e.client_id')
      .where({ 'e.organization_id': organizationId, 'e.kind': 'DATE' })
      .whereNull('e.deleted_at')
      .whereNull('c.archived_at')
      .where('e.entry_date', '>=', today)
      .where((w) => {
        void w
          .where('e.entry_date', '<=', until)
          .orWhere(
            (x) => void x.whereNotNull('e.reminder_date').where('e.reminder_date', '<=', today),
          );
      })
      .select([...ENTRY_COLUMNS, 'c.display_name as client_name'])
      .orderBy('e.entry_date', 'asc')
      .orderByRaw('e.entry_time ASC NULLS LAST')
      .limit(200)) as OfficeEntryRow[];
  }
}
