import type { Knex } from 'knex';
import { whereTextSearch } from '../../../shared/database/search.js';
import type { EntryEffect, EntryType } from '../domain/client-account.constants.js';
import type { AccountRow, EntryRow } from '../domain/client-account.types.js';

const ACCOUNTS = 'client_accounts';
const ENTRIES = 'client_account_entries';

/** `+amount` for a debit, `-amount` for a credit — always numeric, never float. */
const SIGNED = `CASE e.effect WHEN 'DEBIT' THEN e.amount ELSE -e.amount END`;
/** Stable ledger order: business date, then posting time, then id. */
const LEDGER_ORDER = 'e.entry_date, e.created_at, e.id';

export interface EntryInsert {
  organizationId: string;
  clientId: string;
  entryType: EntryType;
  effect: EntryEffect;
  amount: bigint;
  entryDate: string;
  description: string | null;
  internalNote: string | null;
  reversesEntryId: string | null;
  requestId: string;
  createdByUserId: string;
  createdByName: string;
}

/** What one posted entry does to the projection (net of reversals). */
export interface ProjectionDelta {
  charged: bigint;
  paid: bigint;
}

export interface EntryListFilter {
  type?: EntryType;
  from?: string;
  to?: string;
  search?: string;
  /** Viewer re-link cutoff: only entries posted at / after this instant. */
  postedFrom?: Date | null;
  page: number;
  pageSize: number;
}

export interface OpenChargeRow {
  id: string;
  entry_date: string;
  description: string | null;
  amount: string;
  remaining: string;
  created_at: Date;
}

export interface StatementRow extends EntryRow {
  debit: string;
  credit: string;
  cum: string;
}

export interface DebtorRow {
  client_id: string;
  kind: string;
  display_name: string;
  phone: string | null;
  archived_at: Date | null;
  balance: string;
  last_entry_at: Date | null;
}

export class ClientAccountRepository {
  constructor(private readonly db: Knex) {}

  private conn(trx?: Knex.Transaction): Knex | Knex.Transaction {
    return trx ?? this.db;
  }

  // --- account projection ------------------------------------------------

  /** Create the relationship's account if it does not exist yet (idempotent). */
  async ensureAccount(
    organizationId: string,
    clientId: string,
    tx: Knex.Transaction,
  ): Promise<void> {
    await tx(ACCOUNTS)
      .insert({ client_id: clientId, organization_id: organizationId })
      .onConflict('client_id')
      .ignore();
  }

  /** Row-lock the account: every posting on one account is serialized here. */
  async lockAccount(
    organizationId: string,
    clientId: string,
    tx: Knex.Transaction,
  ): Promise<AccountRow | null> {
    const row = (await tx(ACCOUNTS)
      .where({ client_id: clientId, organization_id: organizationId })
      .forUpdate()
      .first()) as AccountRow | undefined;
    return row ?? null;
  }

  async findAccount(organizationId: string, clientId: string): Promise<AccountRow | null> {
    const row = (await this.db(ACCOUNTS)
      .where({ client_id: clientId, organization_id: organizationId })
      .first()) as AccountRow | undefined;
    return row ?? null;
  }

  /** Append one entry and move the projection in the same transaction (caller holds the lock). */
  async post(input: EntryInsert, delta: ProjectionDelta, tx: Knex.Transaction): Promise<EntryRow> {
    const [entry] = (await tx(ENTRIES)
      .insert({
        organization_id: input.organizationId,
        client_id: input.clientId,
        entry_type: input.entryType,
        effect: input.effect,
        amount: input.amount.toString(),
        entry_date: input.entryDate,
        description: input.description,
        internal_note: input.internalNote,
        reverses_entry_id: input.reversesEntryId,
        request_id: input.requestId,
        created_by_user_id: input.createdByUserId,
        created_by_name: input.createdByName,
      })
      .returning('*')) as EntryRow[];
    const charged = delta.charged.toString();
    const paid = delta.paid.toString();
    await tx(ACCOUNTS)
      .where({ client_id: input.clientId, organization_id: input.organizationId })
      .update({
        total_charged: tx.raw('total_charged + ?::numeric', [charged]),
        total_paid: tx.raw('total_paid + ?::numeric', [paid]),
        balance: tx.raw('balance + ?::numeric - ?::numeric', [charged, paid]),
        entry_count: tx.raw('entry_count + 1'),
        last_entry_at: tx.fn.now(),
        version: tx.raw('version + 1'),
        updated_at: tx.fn.now(),
      });
    return entry as EntryRow;
  }

  // --- entries --------------------------------------------------------------

  async findByRequestId(organizationId: string, requestId: string): Promise<EntryRow | null> {
    const row = (await this.entryBase(this.db)
      .where({ 'e.organization_id': organizationId, 'e.request_id': requestId })
      .first()) as EntryRow | undefined;
    return row ?? null;
  }

  async findEntry(
    organizationId: string,
    clientId: string,
    entryId: string,
    trx?: Knex.Transaction,
  ): Promise<EntryRow | null> {
    const row = (await this.entryBase(this.conn(trx))
      .where({ 'e.organization_id': organizationId, 'e.client_id': clientId, 'e.id': entryId })
      .first()) as EntryRow | undefined;
    return row ?? null;
  }

  async listEntries(
    clientId: string,
    filter: EntryListFilter,
  ): Promise<{ items: EntryRow[]; total: number }> {
    const q = this.entryBase(this.db).where('e.client_id', clientId);
    if (filter.type) void q.andWhere('e.entry_type', filter.type);
    if (filter.from) void q.andWhere('e.entry_date', '>=', filter.from);
    if (filter.to) void q.andWhere('e.entry_date', '<=', filter.to);
    if (filter.postedFrom) void q.andWhere('e.created_at', '>=', filter.postedFrom);
    whereTextSearch(q, filter.search, { columns: ['e.description'], ids: ['e.id'] });
    const counted = (await q
      .clone()
      .clearSelect()
      .count<{ count: string }[]>('* as count')) as Array<{ count: string }>;
    const rows = (await q
      .orderBy([
        { column: 'e.entry_date', order: 'desc' },
        { column: 'e.created_at', order: 'desc' },
        { column: 'e.id', order: 'desc' },
      ])
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize)) as EntryRow[];
    return { items: rows, total: Number(counted[0]?.count ?? 0) };
  }

  /**
   * Charges not fully settled, newest first. Payments (net) are allocated to
   * the OLDEST charges first — the design's `balances25` / `due8` — computed
   * by Postgres over `numeric`. Reversed charges are not debts.
   */
  async openCharges(
    clientId: string,
    netPaid: bigint,
    limit: number,
    postedFrom?: Date | null,
  ): Promise<OpenChargeRow[]> {
    const paid = netPaid.toString();
    const result = await this.db.raw<{ rows: OpenChargeRow[] }>(
      `
      WITH charges AS (
        SELECT e.id, e.entry_date, e.description, e.amount, e.created_at,
               SUM(e.amount) OVER (ORDER BY ${LEDGER_ORDER}) AS cum
          FROM ${ENTRIES} e
         WHERE e.client_id = ? AND e.entry_type = 'CHARGE'
           AND NOT EXISTS (SELECT 1 FROM ${ENTRIES} r WHERE r.reverses_entry_id = e.id)
      )
      SELECT id, entry_date, description, amount, created_at,
             LEAST(amount, cum - ?::numeric) AS remaining
        FROM charges
       WHERE cum > ?::numeric AND (?::timestamptz IS NULL OR created_at >= ?::timestamptz)
       ORDER BY entry_date DESC, created_at DESC, id DESC
       LIMIT ?
      `,
      [clientId, paid, paid, postedFrom ?? null, postedFrom ?? null, limit],
    );
    return result.rows;
  }

  /** Signed sum of entries posted before `before` (a viewer's carried-over balance). */
  async balancePostedBefore(clientId: string, before: Date): Promise<bigint> {
    const result = await this.db.raw<{ rows: Array<{ total: string | null }> }>(
      `SELECT COALESCE(SUM(${SIGNED}), 0) AS total FROM ${ENTRIES} e
        WHERE e.client_id = ? AND e.created_at < ?`,
      [clientId, before],
    );
    return BigInt(String(result.rows[0]?.total ?? '0').split('.')[0] ?? '0');
  }

  /** Net charged / paid of the entries posted at / after `from` (a re-linked viewer's totals). */
  async totalsPostedFrom(clientId: string, from: Date): Promise<{ charged: bigint; paid: bigint }> {
    const result = await this.db.raw<{ rows: Array<{ charged: string; paid: string }> }>(
      `SELECT
         COALESCE(SUM(CASE WHEN e.entry_type = 'CHARGE' THEN e.amount
           WHEN e.entry_type = 'REVERSAL' AND e.effect = 'CREDIT' THEN -e.amount ELSE 0 END), 0) AS charged,
         COALESCE(SUM(CASE WHEN e.entry_type = 'PAYMENT' THEN e.amount
           WHEN e.entry_type = 'REVERSAL' AND e.effect = 'DEBIT' THEN -e.amount ELSE 0 END), 0) AS paid
         FROM ${ENTRIES} e WHERE e.client_id = ? AND e.created_at >= ?`,
      [clientId, from],
    );
    const r = result.rows[0];
    const num = (v: string | undefined): bigint => BigInt(String(v ?? '0').split('.')[0] ?? '0');
    return { charged: num(r?.charged), paid: num(r?.paid) };
  }

  /**
   * "كشف الحساب" for a period: the opening balance (everything before `from`,
   * within the visible history) and the rows of the period with their debit /
   * credit and cumulative movement, capped at `limit` rows (+1 to detect more).
   */
  async statement(
    clientId: string,
    opts: { from: string | null; to: string | null; postedFrom: Date | null; limit: number },
  ): Promise<{ opening: bigint; periodTotal: bigint; rows: StatementRow[] }> {
    const visible = `e.client_id = ? AND (?::timestamptz IS NULL OR e.created_at >= ?::timestamptz)`;
    const visibleArgs = [clientId, opts.postedFrom, opts.postedFrom];
    const openingRes = await this.db.raw<{ rows: Array<{ total: string | null }> }>(
      `SELECT COALESCE(SUM(${SIGNED}), 0) AS total FROM ${ENTRIES} e
        WHERE ${visible} AND ?::date IS NOT NULL AND e.entry_date < ?::date`,
      [...visibleArgs, opts.from, opts.from],
    );
    const inPeriod = `${visible}
      AND (?::date IS NULL OR e.entry_date >= ?::date)
      AND (?::date IS NULL OR e.entry_date <= ?::date)`;
    const periodArgs = [...visibleArgs, opts.from, opts.from, opts.to, opts.to];
    const totalRes = await this.db.raw<{ rows: Array<{ total: string | null }> }>(
      `SELECT COALESCE(SUM(${SIGNED}), 0) AS total FROM ${ENTRIES} e WHERE ${inPeriod}`,
      periodArgs,
    );
    const rowsRes = await this.db.raw<{ rows: StatementRow[] }>(
      `SELECT e.*,
              CASE e.effect WHEN 'DEBIT' THEN e.amount ELSE 0 END AS debit,
              CASE e.effect WHEN 'CREDIT' THEN e.amount ELSE 0 END AS credit,
              SUM(${SIGNED}) OVER (ORDER BY ${LEDGER_ORDER}) AS cum,
              (SELECT r.id FROM ${ENTRIES} r WHERE r.reverses_entry_id = e.id) AS reversed_by_entry_id
         FROM ${ENTRIES} e
        WHERE ${inPeriod}
        ORDER BY ${LEDGER_ORDER}
        LIMIT ?`,
      [...periodArgs, opts.limit + 1],
    );
    const num = (v: string | null | undefined): bigint =>
      BigInt(String(v ?? '0').split('.')[0] ?? '0');
    return {
      opening: num(openingRes.rows[0]?.total),
      periodTotal: num(totalRes.rows[0]?.total),
      rows: rowsRes.rows,
    };
  }

  // --- organization-wide ----------------------------------------------------

  /** "الديون" page: accounts with an outstanding balance (archived clients included, flagged). */
  async debtors(
    organizationId: string,
    filter: { search?: string; page: number; pageSize: number },
  ): Promise<{ items: DebtorRow[]; total: number }> {
    const q = this.db(`${ACCOUNTS} as a`)
      .join('clinic_clients as cc', function joinClient() {
        this.on('cc.id', '=', 'a.client_id').andOn('cc.organization_id', '=', 'a.organization_id');
      })
      .leftJoin('organizations as fo', 'fo.id', 'cc.farm_organization_id')
      .leftJoin('farm_details as fd', 'fd.organization_id', 'cc.farm_organization_id')
      .where('a.organization_id', organizationId)
      .andWhere('a.balance', '>', 0);
    whereTextSearch(q, filter.search, {
      columns: ['cc.display_name', 'cc.phone', 'fo.name', 'fd.public_code', 'fd.contact_phone'],
      ids: ['cc.id', 'cc.linked_user_id'],
    });
    const counted = (await q
      .clone()
      .clearSelect()
      .count<{ count: string }[]>('* as count')) as Array<{ count: string }>;
    const rows = (await q
      .select(
        'a.client_id',
        'cc.kind',
        this.db.raw('COALESCE(fo.name, cc.display_name) AS display_name'),
        'cc.phone',
        'cc.archived_at',
        'a.balance',
        'a.last_entry_at',
      )
      .orderBy([
        { column: 'a.balance', order: 'desc' },
        { column: 'a.client_id', order: 'asc' },
      ])
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize)) as DebtorRow[];
    return { items: rows, total: Number(counted[0]?.count ?? 0) };
  }

  /** Total outstanding + number of accounts in debt (the home "الديون" counter). */
  async outstandingSummary(
    organizationId: string,
  ): Promise<{ totalOutstanding: bigint; debtorCount: number }> {
    const row = (await this.db(ACCOUNTS)
      .where({ organization_id: organizationId })
      .andWhere('balance', '>', 0)
      .select(this.db.raw('COALESCE(SUM(balance), 0) AS total'), this.db.raw('count(*)::int AS n'))
      .first()) as { total: string; n: number } | undefined;
    return {
      totalOutstanding: BigInt(String(row?.total ?? '0').split('.')[0] ?? '0'),
      debtorCount: Number(row?.n ?? 0),
    };
  }

  // --- viewer read state ----------------------------------------------------

  async unreadCount(clientId: string, userId: string, postedFrom: Date | null): Promise<number> {
    const row = await this.db(`${ENTRIES} as e`)
      .leftJoin('clinic_client_section_reads as r', function joinRead() {
        this.on('r.clinic_client_id', '=', 'e.client_id')
          .andOnVal('r.user_id', '=', userId)
          .andOnVal('r.section', '=', 'debt');
      })
      .where('e.client_id', clientId)
      .andWhere((w) => {
        void w.whereNull('r.last_read_at').orWhereRaw('e.created_at > r.last_read_at');
      })
      .modify((qb) => {
        if (postedFrom) void qb.andWhere('e.created_at', '>=', postedFrom);
      })
      .count<{ count: string }[]>('* as count')
      .first();
    return Number(row?.count ?? 0);
  }

  async markRead(clientId: string, userId: string): Promise<void> {
    await this.db('clinic_client_section_reads')
      .insert({
        clinic_client_id: clientId,
        user_id: userId,
        section: 'debt',
        last_read_at: this.db.fn.now(),
      })
      .onConflict(['clinic_client_id', 'user_id', 'section'])
      .merge({ last_read_at: this.db.fn.now() });
  }

  // --- helpers --------------------------------------------------------------

  private entryBase(conn: Knex | Knex.Transaction): Knex.QueryBuilder {
    return conn(`${ENTRIES} as e`)
      .leftJoin(`${ENTRIES} as rv`, 'rv.reverses_entry_id', 'e.id')
      .select('e.*', 'rv.id as reversed_by_entry_id');
  }
}
