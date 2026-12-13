import type { Knex } from 'knex';
import { whereTextSearch } from '../../../shared/database/search.js';
import type { ExpenseCategory, SupplierEntryType } from '../domain/finance.constants.js';
import type {
  ExpenseRow,
  PurchaseLineRow,
  PurchaseReturnLineRow,
  PurchaseReturnRow,
  PurchaseRow,
  SupplierEntryRow,
  SupplierRow,
  SupplierWithTotalsRow,
} from '../domain/finance.types.js';

const SUPPLIERS = 'suppliers';
const ENTRIES = 'supplier_account_entries';
const PURCHASES = 'purchase_invoices';
const LINES = 'purchase_lines';
const RETURNS = 'purchase_returns';
const RETURN_LINES = 'purchase_return_lines';
const EXPENSES = 'org_expenses';

/** `numeric` / `date` columns come back as strings; dates are formatted in SQL. */
const ymd = (db: Knex | Knex.Transaction, col: string, as: string): Knex.Raw =>
  db.raw(`to_char(${col}, 'YYYY-MM-DD') AS ${as}`);

/** Signed balance expression over supplier entries `e` (PURCHASE − PAYMENT − RETURN). */
const SIGNED = "CASE WHEN e.type = 'PURCHASE' THEN e.amount ELSE -e.amount END";

export interface PurchaseInsert {
  id: string;
  organizationId: string;
  purchaseNo: number;
  supplierId: string;
  supplierName: string;
  purchaseDate: string;
  total: bigint;
  paidAmount: bigint;
  dueDate: string | null;
  supplierInvoiceNo: string | null;
  note: string | null;
  requestId: string;
  createdByUserId: string;
  createdByName: string;
}

export interface PurchaseLineInsert {
  lineNo: number;
  itemId: string;
  batchId: string;
  name: string;
  unit: string;
  batchNo: string | null;
  expiryDate: string | null;
  quantity: number;
  unitCost: bigint;
}

export interface SupplierEntryInsert {
  organizationId: string;
  supplierId: string;
  type: SupplierEntryType;
  amount: bigint;
  entryDate: string;
  description: string | null;
  note?: string | null;
  purchaseId?: string | null;
  purchaseReturnId?: string | null;
  requestId: string;
  createdByUserId: string;
  createdByName: string;
}

/**
 * Data access for suppliers, the supplier ledger, purchases, purchase returns
 * and expenses. Every query is scoped to the organization by the caller.
 */
export class FinanceRepository {
  constructor(private readonly db: Knex) {}

  private conn(trx?: Knex.Transaction): Knex | Knex.Transaction {
    return trx ?? this.db;
  }

  // =====================================================================
  // suppliers
  // =====================================================================

  private supplierBase(db: Knex | Knex.Transaction): Knex.QueryBuilder {
    return db(`${SUPPLIERS} as s`).select(
      's.*',
      db.raw(
        `COALESCE((SELECT SUM(${SIGNED}) FROM ${ENTRIES} e WHERE e.supplier_id = s.id), 0) AS balance`,
      ),
      db.raw(
        `COALESCE((SELECT SUM(p.total) FROM ${PURCHASES} p WHERE p.supplier_id = s.id), 0) AS purchases_total`,
      ),
      db.raw(`(SELECT COUNT(*) FROM ${PURCHASES} p WHERE p.supplier_id = s.id) AS purchases_count`),
      db.raw(
        `(SELECT to_char(MAX(p.purchase_date), 'YYYY-MM-DD') FROM ${PURCHASES} p WHERE p.supplier_id = s.id) AS last_purchase_date`,
      ),
    );
  }

  async listSuppliers(
    organizationId: string,
    f: { search?: string; archived: boolean; withDebt?: boolean; page: number; pageSize: number },
  ): Promise<{ items: SupplierWithTotalsRow[]; total: number; totalDebt: string }> {
    const q = this.supplierBase(this.db).where('s.organization_id', organizationId);
    if (f.archived) q.whereNotNull('s.archived_at');
    else q.whereNull('s.archived_at');
    if (f.search) {
      const term = f.search;
      q.where((x) => {
        whereTextSearch(x, term, { columns: ['s.name', 's.phone'] });
      });
    }
    const wrapped = this.db.from(q.clone().as('x'));
    if (f.withDebt) void wrapped.where('x.balance', '>', 0);
    const countRow = (await wrapped.clone().count<{ count: string }[]>('* as count')) as Array<{
      count: string;
    }>;
    const debtRow = await this.db(`${ENTRIES} as e`)
      .join(`${SUPPLIERS} as s`, 's.id', 'e.supplier_id')
      .where('e.organization_id', organizationId)
      .first(this.db.raw(`COALESCE(SUM(${SIGNED}), 0) AS debt`));
    const items = (await wrapped
      .select('x.*')
      .orderByRaw('lower(x.name) asc, x.id asc')
      .limit(f.pageSize)
      .offset((f.page - 1) * f.pageSize)) as SupplierWithTotalsRow[];
    return {
      items,
      total: Number(countRow[0]?.count ?? 0),
      totalDebt: String(debtRow?.debt ?? '0'),
    };
  }

  async findSupplier(
    organizationId: string,
    supplierId: string,
    trx?: Knex.Transaction,
  ): Promise<SupplierWithTotalsRow | null> {
    const row = (await this.supplierBase(this.conn(trx))
      .where({ 's.organization_id': organizationId, 's.id': supplierId })
      .first()) as SupplierWithTotalsRow | undefined;
    return row ?? null;
  }

  /** Row lock: serializes postings to one supplier (balance checks can't race). */
  async lockSupplier(
    organizationId: string,
    supplierId: string,
    trx: Knex.Transaction,
  ): Promise<SupplierRow | null> {
    const row = (await trx(SUPPLIERS)
      .where({ organization_id: organizationId, id: supplierId })
      .forUpdate()
      .first()) as SupplierRow | undefined;
    return row ?? null;
  }

  async supplierBalance(supplierId: string, trx?: Knex.Transaction): Promise<bigint> {
    const row = await this.conn(trx)(`${ENTRIES} as e`)
      .where('e.supplier_id', supplierId)
      .first(this.conn(trx).raw(`COALESCE(SUM(${SIGNED}), 0) AS balance`));
    return BigInt(String(row?.balance ?? '0'));
  }

  async insertSupplier(
    input: {
      organizationId: string;
      name: string;
      phone: string | null;
      notes: string | null;
      createdByUserId: string;
      createdByName: string;
    },
    trx: Knex.Transaction,
  ): Promise<SupplierRow> {
    const [row] = (await trx(SUPPLIERS)
      .insert({
        organization_id: input.organizationId,
        name: input.name,
        phone: input.phone,
        notes: input.notes,
        created_by_user_id: input.createdByUserId,
        created_by_name: input.createdByName,
      })
      .returning('*')) as SupplierRow[];
    return row!;
  }

  async updateSupplier(
    supplierId: string,
    patch: { name?: string; phone?: string | null; notes?: string | null; archived?: boolean },
    trx: Knex.Transaction,
  ): Promise<void> {
    const row: Record<string, unknown> = { updated_at: trx.fn.now() };
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.phone !== undefined) row.phone = patch.phone;
    if (patch.notes !== undefined) row.notes = patch.notes;
    if (patch.archived !== undefined) row.archived_at = patch.archived ? trx.fn.now() : null;
    await trx(SUPPLIERS).where({ id: supplierId }).update(row);
  }

  // =====================================================================
  // supplier ledger
  // =====================================================================

  async insertEntry(e: SupplierEntryInsert, trx: Knex.Transaction): Promise<SupplierEntryRow> {
    const [row] = await trx(ENTRIES)
      .insert({
        organization_id: e.organizationId,
        supplier_id: e.supplierId,
        type: e.type,
        amount: e.amount.toString(),
        entry_date: e.entryDate,
        description: e.description,
        note: e.note ?? null,
        purchase_id: e.purchaseId ?? null,
        purchase_return_id: e.purchaseReturnId ?? null,
        request_id: e.requestId,
        created_by_user_id: e.createdByUserId,
        created_by_name: e.createdByName,
      })
      .returning(['*', ymd(trx, 'entry_date', 'entry_date')]);
    return row!;
  }

  async findEntryByRequestId(
    organizationId: string,
    requestId: string,
    trx?: Knex.Transaction,
  ): Promise<SupplierEntryRow | null> {
    const db = this.conn(trx);
    const row = await db(ENTRIES)
      .where({ organization_id: organizationId, request_id: requestId })
      .first('*', ymd(db, 'entry_date', 'entry_date'));
    return row ?? null;
  }

  async listEntries(supplierId: string, limit: number): Promise<SupplierEntryRow[]> {
    return (await this.db(`${ENTRIES} as e`)
      .where('e.supplier_id', supplierId)
      .select('e.*', ymd(this.db, 'e.entry_date', 'entry_date'))
      .orderBy([
        { column: 'e.entry_date', order: 'desc' },
        { column: 'e.created_at', order: 'desc' },
      ])
      .limit(limit)) as SupplierEntryRow[];
  }

  // =====================================================================
  // purchases
  // =====================================================================

  private purchaseBase(db: Knex | Knex.Transaction): Knex.QueryBuilder {
    return db(`${PURCHASES} as p`).select(
      'p.*',
      ymd(db, 'p.purchase_date', 'purchase_date'),
      ymd(db, 'p.due_date', 'due_date'),
      db.raw(
        `(SELECT COALESCE(SUM(t.total), 0) FROM ${RETURNS} t WHERE t.purchase_id = p.id) AS returned_total`,
      ),
    );
  }

  async findPurchaseByRequestId(
    organizationId: string,
    requestId: string,
    trx?: Knex.Transaction,
  ): Promise<PurchaseRow | null> {
    const row = (await this.purchaseBase(this.conn(trx))
      .where({ 'p.organization_id': organizationId, 'p.request_id': requestId })
      .first()) as PurchaseRow | undefined;
    return row ?? null;
  }

  async findPurchase(
    organizationId: string,
    purchaseId: string,
    trx?: Knex.Transaction,
  ): Promise<PurchaseRow | null> {
    const row = (await this.purchaseBase(this.conn(trx))
      .where({ 'p.organization_id': organizationId, 'p.id': purchaseId })
      .first()) as PurchaseRow | undefined;
    return row ?? null;
  }

  /** Locks the purchase row (serializes returns against it). */
  async lockPurchase(
    organizationId: string,
    purchaseId: string,
    trx: Knex.Transaction,
  ): Promise<boolean> {
    const rows = await trx(PURCHASES)
      .where({ organization_id: organizationId, id: purchaseId })
      .forUpdate()
      .select('id');
    return rows.length > 0;
  }

  async listPurchases(
    organizationId: string,
    f: {
      search?: string;
      supplierId?: string;
      from?: string;
      to?: string;
      page: number;
      pageSize: number;
    },
  ): Promise<{ items: PurchaseRow[]; total: number; sum: string }> {
    const q = this.purchaseBase(this.db).where('p.organization_id', organizationId);
    if (f.supplierId) q.where('p.supplier_id', f.supplierId);
    if (f.from) q.where('p.purchase_date', '>=', f.from);
    if (f.to) q.where('p.purchase_date', '<=', f.to);
    if (f.search) {
      const term = f.search.trim();
      const asNo = /^#?\d{1,9}$/.test(term) ? Number(term.replace('#', '')) : null;
      q.where((w) => {
        void w.where((x) => {
          whereTextSearch(x, term, { columns: ['p.supplier_name', 'p.supplier_invoice_no'] });
        });
        if (asNo !== null) void w.orWhere('p.purchase_no', asNo);
      });
    }
    const agg = await this.db
      .from(q.clone().clearSelect().select('p.id', 'p.total').as('x'))
      .first(this.db.raw('COUNT(*) AS count'), this.db.raw('COALESCE(SUM(x.total), 0) AS sum'));
    const items = (await q
      .orderBy([
        { column: 'p.purchase_date', order: 'desc' },
        { column: 'p.purchase_no', order: 'desc' },
      ])
      .limit(f.pageSize)
      .offset((f.page - 1) * f.pageSize)) as PurchaseRow[];
    return { items, total: Number(agg?.count ?? 0), sum: String(agg?.sum ?? '0') };
  }

  async insertPurchase(input: PurchaseInsert, trx: Knex.Transaction): Promise<void> {
    await trx(PURCHASES).insert({
      id: input.id,
      organization_id: input.organizationId,
      purchase_no: input.purchaseNo,
      supplier_id: input.supplierId,
      supplier_name: input.supplierName,
      purchase_date: input.purchaseDate,
      total: input.total.toString(),
      paid_amount: input.paidAmount.toString(),
      debt_amount: (input.total - input.paidAmount).toString(),
      due_date: input.dueDate,
      supplier_invoice_no: input.supplierInvoiceNo,
      note: input.note,
      request_id: input.requestId,
      created_by_user_id: input.createdByUserId,
      created_by_name: input.createdByName,
    });
  }

  async insertLines(
    organizationId: string,
    purchaseId: string,
    lines: PurchaseLineInsert[],
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx(LINES).insert(
      lines.map((l) => ({
        purchase_id: purchaseId,
        organization_id: organizationId,
        line_no: l.lineNo,
        item_id: l.itemId,
        batch_id: l.batchId,
        name: l.name,
        unit: l.unit,
        batch_no: l.batchNo,
        expiry_date: l.expiryDate,
        quantity: l.quantity,
        unit_cost: l.unitCost.toString(),
        line_total: (l.unitCost * BigInt(l.quantity)).toString(),
      })),
    );
  }

  /** Lines (with what was already returned to the supplier), in line order. */
  async listLines(purchaseIds: string[], trx?: Knex.Transaction): Promise<PurchaseLineRow[]> {
    if (purchaseIds.length === 0) return [];
    const db = this.conn(trx);
    return (await db(`${LINES} as l`)
      .whereIn('l.purchase_id', purchaseIds)
      .select(
        'l.*',
        ymd(db, 'l.expiry_date', 'expiry_date'),
        db.raw(
          `(SELECT COALESCE(SUM(rl.quantity), 0) FROM ${RETURN_LINES} rl WHERE rl.purchase_line_id = l.id) AS returned_quantity`,
        ),
      )
      .orderBy([
        { column: 'l.purchase_id', order: 'asc' },
        { column: 'l.line_no', order: 'asc' },
      ])) as PurchaseLineRow[];
  }

  // =====================================================================
  // purchase returns
  // =====================================================================

  private returnBase(db: Knex | Knex.Transaction): Knex.QueryBuilder {
    return db(`${RETURNS} as t`)
      .join(`${PURCHASES} as p`, 'p.id', 't.purchase_id')
      .select('t.*', ymd(db, 't.return_date', 'return_date'), 'p.purchase_no', 'p.supplier_name');
  }

  async findReturnByRequestId(
    organizationId: string,
    requestId: string,
    trx?: Knex.Transaction,
  ): Promise<PurchaseReturnRow | null> {
    const row = (await this.returnBase(this.conn(trx))
      .where({ 't.organization_id': organizationId, 't.request_id': requestId })
      .first()) as PurchaseReturnRow | undefined;
    return row ?? null;
  }

  async listReturns(
    organizationId: string,
    f: { purchaseId?: string; search?: string; page: number; pageSize: number },
  ): Promise<{ items: PurchaseReturnRow[]; total: number }> {
    const q = this.returnBase(this.db).where('t.organization_id', organizationId);
    if (f.purchaseId) q.where('t.purchase_id', f.purchaseId);
    if (f.search) {
      const term = f.search.trim();
      const asNo = /^#?\d{1,9}$/.test(term) ? Number(term.replace('#', '')) : null;
      q.where((w) => {
        void w.where((x) => {
          whereTextSearch(x, term, { columns: ['p.supplier_name', 't.reason'] });
        });
        if (asNo !== null) void w.orWhere('p.purchase_no', asNo);
      });
    }
    const countRow = (await this.db
      .from(q.clone().clearSelect().select('t.id').as('x'))
      .count<{ count: string }[]>('* as count')) as Array<{ count: string }>;
    const items = (await q
      .orderBy([
        { column: 't.return_date', order: 'desc' },
        { column: 't.return_no', order: 'desc' },
      ])
      .limit(f.pageSize)
      .offset((f.page - 1) * f.pageSize)) as PurchaseReturnRow[];
    return { items, total: Number(countRow[0]?.count ?? 0) };
  }

  async listReturnLines(returnIds: string[]): Promise<PurchaseReturnLineRow[]> {
    if (returnIds.length === 0) return [];
    return (await this.db(`${RETURN_LINES} as rl`)
      .join(`${LINES} as l`, 'l.id', 'rl.purchase_line_id')
      .whereIn('rl.return_id', returnIds)
      .select('rl.*', 'l.name', 'l.unit')
      .orderBy('l.line_no', 'asc')) as PurchaseReturnLineRow[];
  }

  async insertReturn(
    input: {
      id: string;
      organizationId: string;
      returnNo: number;
      purchaseId: string;
      supplierId: string;
      returnDate: string;
      reason: string;
      total: bigint;
      debtCredit: bigint;
      requestId: string;
      createdByUserId: string;
      createdByName: string;
      lines: Array<{ purchaseLineId: string; quantity: number; amount: bigint }>;
    },
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx(RETURNS).insert({
      id: input.id,
      organization_id: input.organizationId,
      return_no: input.returnNo,
      purchase_id: input.purchaseId,
      supplier_id: input.supplierId,
      return_date: input.returnDate,
      reason: input.reason,
      total: input.total.toString(),
      debt_credit: input.debtCredit.toString(),
      refund_amount: (input.total - input.debtCredit).toString(),
      request_id: input.requestId,
      created_by_user_id: input.createdByUserId,
      created_by_name: input.createdByName,
    });
    await trx(RETURN_LINES).insert(
      input.lines.map((l) => ({
        return_id: input.id,
        purchase_line_id: l.purchaseLineId,
        quantity: l.quantity,
        amount: l.amount.toString(),
      })),
    );
  }

  // =====================================================================
  // expenses
  // =====================================================================

  private expenseBase(db: Knex | Knex.Transaction): Knex.QueryBuilder {
    return db(`${EXPENSES} as x`).select('x.*', ymd(db, 'x.expense_date', 'expense_date'));
  }

  async listExpenses(
    organizationId: string,
    f: {
      search?: string;
      category?: ExpenseCategory;
      from?: string;
      to?: string;
      page: number;
      pageSize: number;
    },
  ): Promise<{ items: ExpenseRow[]; total: number; sum: string }> {
    const q = this.expenseBase(this.db)
      .where('x.organization_id', organizationId)
      .whereNull('x.deleted_at');
    if (f.category) q.where('x.category', f.category);
    if (f.from) q.where('x.expense_date', '>=', f.from);
    if (f.to) q.where('x.expense_date', '<=', f.to);
    if (f.search) {
      const term = f.search;
      q.where((w) => {
        whereTextSearch(w, term, { columns: ['x.description', 'x.note'] });
      });
    }
    const agg = await this.db
      .from(q.clone().clearSelect().select('x.id', 'x.amount').as('y'))
      .first(this.db.raw('COUNT(*) AS count'), this.db.raw('COALESCE(SUM(y.amount), 0) AS sum'));
    const items = (await q
      .orderBy([
        { column: 'x.expense_date', order: 'desc' },
        { column: 'x.created_at', order: 'desc' },
      ])
      .limit(f.pageSize)
      .offset((f.page - 1) * f.pageSize)) as ExpenseRow[];
    return { items, total: Number(agg?.count ?? 0), sum: String(agg?.sum ?? '0') };
  }

  async findExpense(
    organizationId: string,
    expenseId: string,
    trx?: Knex.Transaction,
  ): Promise<ExpenseRow | null> {
    const row = (await this.expenseBase(this.conn(trx))
      .where({ 'x.organization_id': organizationId, 'x.id': expenseId })
      .first()) as ExpenseRow | undefined;
    return row ?? null;
  }

  async findExpenseByRequestId(
    organizationId: string,
    requestId: string,
    trx?: Knex.Transaction,
  ): Promise<ExpenseRow | null> {
    const row = (await this.expenseBase(this.conn(trx))
      .where({ 'x.organization_id': organizationId, 'x.request_id': requestId })
      .first()) as ExpenseRow | undefined;
    return row ?? null;
  }

  async insertExpense(
    input: {
      organizationId: string;
      expenseDate: string;
      category: ExpenseCategory;
      description: string;
      amount: bigint;
      note: string | null;
      requestId: string;
      createdByUserId: string;
      createdByName: string;
    },
    trx: Knex.Transaction,
  ): Promise<string> {
    const [row] = await trx(EXPENSES)
      .insert({
        organization_id: input.organizationId,
        expense_date: input.expenseDate,
        category: input.category,
        description: input.description,
        amount: input.amount.toString(),
        note: input.note,
        request_id: input.requestId,
        created_by_user_id: input.createdByUserId,
        created_by_name: input.createdByName,
      })
      .returning('id');
    return row!.id;
  }

  /** Soft delete; false when it was already removed (or does not exist). */
  async softDeleteExpense(
    organizationId: string,
    expenseId: string,
    userId: string,
    trx: Knex.Transaction,
  ): Promise<boolean> {
    const n = await trx(EXPENSES)
      .where({ organization_id: organizationId, id: expenseId })
      .whereNull('deleted_at')
      .update({ deleted_at: trx.fn.now(), deleted_by_user_id: userId });
    return n > 0;
  }
}
