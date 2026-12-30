import type { Knex } from 'knex';
import { whereTextSearch } from '../../../shared/database/search.js';
import type { DoseRule } from '../domain/dose.js';
import {
  DEFAULT_LOW_STOCK_THRESHOLD,
  type ItemType,
  type MovementKind,
  type ReceiptCurrency,
} from '../domain/sales.constants.js';
import type {
  BatchRow,
  ItemRow,
  ItemWithStockRow,
  MovementRow,
  ReceiptLineRow,
  ReceiptRow,
  ReturnLineRow,
  ReturnRow,
} from '../domain/sales.types.js';

const ITEMS = 'inventory_items';
const BATCHES = 'inventory_batches';
const MOVEMENTS = 'inventory_movements';
const RECEIPTS = 'sales_receipts';
const LINES = 'sales_receipt_lines';
const RETURNS = 'sales_returns';
const RETURN_LINES = 'sales_return_lines';

export type ItemListFilter = {
  search?: string;
  status: 'active' | 'archived' | 'alerts' | 'sellable';
  itemType?: ItemType;
  /** Business "today" (YYYY-MM-DD) and the "expiring soon" horizon. */
  today: string;
  soon: string;
  page: number;
  pageSize: number;
};

export interface ItemInsert {
  organizationId: string;
  name: string;
  itemType: ItemType;
  unit: string;
  barcode: string | null;
  salePrice: bigint;
  purchasePrice: bigint | null;
  lowStockThreshold: number | null;
  activeIngredient: string | null;
  company: string | null;
  concentration: string | null;
  packageSize: string | null;
  notes: string | null;
  imageKey: string | null;
  doseConcentration: string | null;
  doseConcUnit: string | null;
  doseRules: DoseRule[];
  createdByUserId: string;
  createdByName: string;
  clientRequestId: string | null;
}

export type ItemPatch = Partial<
  Omit<ItemInsert, 'organizationId' | 'createdByUserId' | 'createdByName' | 'clientRequestId'>
>;

export interface MovementInsert {
  organizationId: string;
  itemId: string;
  batchId: string;
  itemName: string;
  batchNo: string | null;
  kind: MovementKind;
  quantityDelta: number;
  balanceAfter: number;
  receiptId?: string | null;
  returnId?: string | null;
  purchaseId?: string | null;
  purchaseReturnId?: string | null;
  note?: string | null;
  createdByUserId: string;
  createdByName: string;
}

export interface ReceiptInsert {
  id: string;
  organizationId: string;
  receiptNo: number;
  clientId: string | null;
  customerName: string | null;
  saleDate: string;
  total: bigint;
  paidAmount: bigint;
  paymentMethod: 'CASH' | 'PARTIAL' | 'CREDIT';
  dueDate: string | null;
  note: string | null;
  ledgerEntryId: string | null;
  requestId: string;
  createdByUserId: string;
  createdByName: string;
  currency: ReceiptCurrency;
  /** "تعديل الوصل": the voided receipt this corrected one replaces. */
  replacesReceiptId?: string | null;
}

export interface ReceiptLineInsert {
  lineNo: number;
  manual: boolean;
  itemId: string | null;
  batchId: string | null;
  name: string;
  unit: string | null;
  itemType: ItemType | null;
  batchNo: string | null;
  expiryDate: string | null;
  quantity: number;
  unitPrice: bigint;
  unitCost: bigint | null;
}

export interface ReturnInsert {
  id: string;
  organizationId: string;
  returnNo: number;
  receiptId: string;
  clientId: string | null;
  returnDate: string;
  reason: string;
  total: bigint;
  debtCredit: bigint;
  refundAmount: bigint;
  ledgerEntryId: string | null;
  requestId: string;
  createdByUserId: string;
  createdByName: string;
}

/** Stock aggregates per item (non-archived quantity, nearest open expiry, expired units). */
function stockSubquery(db: Knex | Knex.Transaction, today: string): Knex.Raw {
  return db.raw(
    `(SELECT b.item_id,
             COALESCE(SUM(b.quantity), 0)::int AS total_quantity,
             COUNT(*) FILTER (WHERE b.quantity > 0)::int AS batch_count,
             MIN(b.expiry_date) FILTER (WHERE b.quantity > 0 AND b.expiry_date >= ?::date) AS nearest_expiry,
             COALESCE(SUM(b.quantity) FILTER (WHERE b.expiry_date < ?::date), 0)::int AS expired_quantity
        FROM ${BATCHES} b GROUP BY b.item_id) AS st`,
    [today, today],
  );
}

/**
 * Inventory + sales persistence. Every method is scoped to the organization
 * by its caller; write methods take the caller's transaction.
 */
export class SalesRepository {
  constructor(private readonly db: Knex) {}

  private conn(trx?: Knex.Transaction): Knex | Knex.Transaction {
    return trx ?? this.db;
  }

  // =====================================================================
  // items
  // =====================================================================

  private itemsWithStock(db: Knex | Knex.Transaction, today: string): Knex.QueryBuilder {
    return db(`${ITEMS} as i`)
      .leftJoin(stockSubquery(db, today), 'st.item_id', 'i.id')
      .select(
        'i.*',
        db.raw('COALESCE(st.total_quantity, 0) AS total_quantity'),
        db.raw('COALESCE(st.batch_count, 0) AS batch_count'),
        db.raw("to_char(st.nearest_expiry, 'YYYY-MM-DD') AS nearest_expiry"),
        db.raw('COALESCE(st.expired_quantity, 0) AS expired_quantity'),
      );
  }

  async listItems(
    organizationId: string,
    f: ItemListFilter,
  ): Promise<{ items: ItemWithStockRow[]; total: number }> {
    const q = this.itemsWithStock(this.db, f.today).where('i.organization_id', organizationId);
    if (f.status === 'archived') q.whereNotNull('i.archived_at');
    else q.whereNull('i.archived_at');
    if (f.itemType) q.where('i.item_type', f.itemType);
    if (f.status === 'alerts') {
      q.where((w) => {
        w.whereRaw('COALESCE(st.total_quantity, 0) = 0')
          .orWhereRaw('COALESCE(st.total_quantity, 0) <= COALESCE(i.low_stock_threshold, ?)', [
            DEFAULT_LOW_STOCK_THRESHOLD,
          ])
          .orWhereRaw('COALESCE(st.expired_quantity, 0) > 0')
          .orWhereRaw('st.nearest_expiry IS NOT NULL AND st.nearest_expiry <= ?::date', [f.soon]);
      });
    }
    if (f.status === 'sellable') {
      q.whereExists(
        this.db(BATCHES)
          .whereRaw(`${BATCHES}.item_id = i.id`)
          .where('quantity', '>', 0)
          .where((w) => {
            w.whereNull('expiry_date').orWhere('expiry_date', '>=', f.today);
          }),
      );
    }
    if (f.search) {
      const term = f.search.trim();
      q.where((w) => {
        void w.where((x) => {
          whereTextSearch(x, term, { columns: ['i.name', 'i.active_ingredient', 'i.company'] });
        });
        void w.orWhere('i.barcode', term);
      });
    }
    const countRow = (await this.db
      .from(q.clone().clearSelect().select('i.id').as('x'))
      .count<{ count: string }[]>('* as count')) as Array<{ count: string }>;
    const items = (await q
      .orderByRaw(
        f.search
          ? 'CASE WHEN i.barcode = ? THEN 0 ELSE 1 END, lower(i.name), i.id'
          : 'lower(i.name), i.id',
        f.search ? [f.search.trim()] : [],
      )
      .limit(f.pageSize)
      .offset((f.page - 1) * f.pageSize)) as ItemWithStockRow[];
    return { items, total: Number(countRow[0]?.count ?? 0) };
  }

  async findItem(
    organizationId: string,
    itemId: string,
    today: string,
    trx?: Knex.Transaction,
  ): Promise<ItemWithStockRow | null> {
    const db = this.conn(trx);
    const row = (await this.itemsWithStock(db, today)
      .where({ 'i.organization_id': organizationId, 'i.id': itemId })
      .first()) as ItemWithStockRow | undefined;
    return row ?? null;
  }

  async lockItem(
    organizationId: string,
    itemId: string,
    trx: Knex.Transaction,
  ): Promise<ItemRow | null> {
    const row = (await trx(ITEMS)
      .where({ organization_id: organizationId, id: itemId })
      .forUpdate()
      .first()) as ItemRow | undefined;
    return row ?? null;
  }

  async findItemByRequestId(organizationId: string, requestId: string): Promise<ItemRow | null> {
    const row = (await this.db(ITEMS)
      .where({ organization_id: organizationId, client_request_id: requestId })
      .first()) as ItemRow | undefined;
    return row ?? null;
  }

  /** Another item (any state) of the organization with this barcode. */
  async findOtherByBarcode(
    organizationId: string,
    barcode: string,
    exceptId: string | null,
    trx?: Knex.Transaction,
  ): Promise<ItemRow | null> {
    const q = this.conn(trx)(ITEMS).where({ organization_id: organizationId, barcode });
    if (exceptId) q.whereNot('id', exceptId);
    const row = (await q.first()) as ItemRow | undefined;
    return row ?? null;
  }

  async insertItem(input: ItemInsert, trx: Knex.Transaction): Promise<ItemRow> {
    const [row] = (await trx(ITEMS)
      .insert({
        organization_id: input.organizationId,
        name: input.name,
        item_type: input.itemType,
        unit: input.unit,
        barcode: input.barcode,
        sale_price: input.salePrice.toString(),
        purchase_price: input.purchasePrice === null ? null : input.purchasePrice.toString(),
        low_stock_threshold: input.lowStockThreshold,
        active_ingredient: input.activeIngredient,
        company: input.company,
        concentration: input.concentration,
        package_size: input.packageSize,
        notes: input.notes,
        image_key: input.imageKey,
        dose_concentration: input.doseConcentration,
        dose_conc_unit: input.doseConcUnit,
        dose_rules: JSON.stringify(input.doseRules),
        created_by_user_id: input.createdByUserId,
        created_by_name: input.createdByName,
        client_request_id: input.clientRequestId,
      })
      .returning('*')) as ItemRow[];
    return row!;
  }

  async updateItem(itemId: string, patch: ItemPatch, trx: Knex.Transaction): Promise<ItemRow> {
    const cols: Record<string, unknown> = {};
    const map: Record<string, string> = {
      name: 'name',
      itemType: 'item_type',
      unit: 'unit',
      barcode: 'barcode',
      lowStockThreshold: 'low_stock_threshold',
      activeIngredient: 'active_ingredient',
      company: 'company',
      concentration: 'concentration',
      packageSize: 'package_size',
      notes: 'notes',
      imageKey: 'image_key',
      doseConcentration: 'dose_concentration',
      doseConcUnit: 'dose_conc_unit',
    };
    for (const [k, col] of Object.entries(map)) {
      if (k in patch) cols[col] = (patch as Record<string, unknown>)[k];
    }
    if (patch.doseRules !== undefined) cols.dose_rules = JSON.stringify(patch.doseRules);
    if (patch.salePrice !== undefined) cols.sale_price = patch.salePrice.toString();
    if (patch.purchasePrice !== undefined) {
      cols.purchase_price = patch.purchasePrice === null ? null : patch.purchasePrice.toString();
    }
    const [row] = (await trx(ITEMS)
      .where({ id: itemId })
      .update({ ...cols, version: trx.raw('version + 1'), updated_at: trx.fn.now() })
      .returning('*')) as ItemRow[];
    return row!;
  }

  async setArchived(
    itemId: string,
    archived: boolean,
    userId: string,
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx(ITEMS)
      .where({ id: itemId })
      .update({
        archived_at: archived ? trx.fn.now() : null,
        archived_by_user_id: archived ? userId : null,
        version: trx.raw('version + 1'),
        updated_at: trx.fn.now(),
      });
  }

  async deleteItem(itemId: string, trx: Knex.Transaction): Promise<void> {
    await trx(ITEMS).where({ id: itemId }).delete();
  }

  // =====================================================================
  // batches + movements
  // =====================================================================

  async listBatches(itemId: string, trx?: Knex.Transaction): Promise<BatchRow[]> {
    return await this.conn(trx)(BATCHES)
      .where({ item_id: itemId })
      .orderByRaw('expiry_date NULLS LAST, created_at');
  }

  /** Batches of several items still sellable on `today` (in stock, not expired), FEFO order. */
  async listSellableBatches(itemIds: string[], today: string): Promise<BatchRow[]> {
    if (itemIds.length === 0) return [];
    return await this.db(BATCHES)
      .whereIn('item_id', itemIds)
      .where('quantity', '>', 0)
      .where((w) => {
        void w.whereNull('expiry_date').orWhere('expiry_date', '>=', today);
      })
      .orderByRaw('item_id, expiry_date NULLS LAST, created_at');
  }

  async lockBatch(
    organizationId: string,
    batchId: string,
    trx: Knex.Transaction,
  ): Promise<BatchRow | null> {
    const row = (await trx(BATCHES)
      .where({ organization_id: organizationId, id: batchId })
      .forUpdate()
      .first()) as BatchRow | undefined;
    return row ?? null;
  }

  async findBatchByNo(
    itemId: string,
    batchNo: string | null,
    trx: Knex.Transaction,
  ): Promise<BatchRow | null> {
    const row = (await trx(BATCHES)
      .where({ item_id: itemId })
      .whereRaw("lower(coalesce(batch_no, '')) = lower(?)", [batchNo ?? ''])
      .first()) as BatchRow | undefined;
    return row ?? null;
  }

  async insertBatch(
    input: {
      organizationId: string;
      itemId: string;
      batchNo: string | null;
      expiryDate: string | null;
      quantity: number;
    },
    trx: Knex.Transaction,
  ): Promise<BatchRow> {
    const [row] = (await trx(BATCHES)
      .insert({
        organization_id: input.organizationId,
        item_id: input.itemId,
        batch_no: input.batchNo,
        expiry_date: input.expiryDate,
        quantity: input.quantity,
      })
      .returning('*')) as BatchRow[];
    return row!;
  }

  async setBatchQuantity(batchId: string, quantity: number, trx: Knex.Transaction): Promise<void> {
    await trx(BATCHES).where({ id: batchId }).update({ quantity, updated_at: trx.fn.now() });
  }

  async insertMovement(m: MovementInsert, trx: Knex.Transaction): Promise<void> {
    await trx(MOVEMENTS).insert({
      organization_id: m.organizationId,
      item_id: m.itemId,
      batch_id: m.batchId,
      item_name: m.itemName,
      batch_no: m.batchNo,
      kind: m.kind,
      quantity_delta: m.quantityDelta,
      balance_after: m.balanceAfter,
      receipt_id: m.receiptId ?? null,
      return_id: m.returnId ?? null,
      purchase_id: m.purchaseId ?? null,
      purchase_return_id: m.purchaseReturnId ?? null,
      note: m.note ?? null,
      created_by_user_id: m.createdByUserId,
      created_by_name: m.createdByName,
    });
  }

  async listMovements(itemId: string, limit: number): Promise<MovementRow[]> {
    return (await this.db(`${MOVEMENTS} as m`)
      .leftJoin(`${RECEIPTS} as r`, 'r.id', 'm.receipt_id')
      .leftJoin(`${RETURNS} as rt`, 'rt.id', 'm.return_id')
      .leftJoin('purchase_invoices as pi', 'pi.id', 'm.purchase_id')
      .where('m.item_id', itemId)
      .select('m.*', 'r.receipt_no', 'rt.return_no', 'pi.purchase_no')
      .orderBy([
        { column: 'm.created_at', order: 'desc' },
        { column: 'm.id', order: 'desc' },
      ])
      .limit(limit)) as MovementRow[];
  }

  /** Has the item ever been sold or received a return (receipt history exists)? */
  async itemHasReceipts(itemId: string, trx?: Knex.Transaction): Promise<boolean> {
    const row = await this.conn(trx)(LINES).where({ item_id: itemId }).first('id');
    return !!row;
  }

  // =====================================================================
  // numbering
  // =====================================================================

  /** Next document number of the organization (row lock → no duplicates under concurrency). */
  async nextNumber(organizationId: string, kind: string, trx: Knex.Transaction): Promise<number> {
    const result = await trx.raw<{ rows: Array<{ last_no: number }> }>(
      `
      INSERT INTO org_document_counters (organization_id, kind, last_no) VALUES (?, ?, 1)
      ON CONFLICT (organization_id, kind)
      DO UPDATE SET last_no = org_document_counters.last_no + 1
      RETURNING last_no
      `,
      [organizationId, kind],
    );
    return result.rows[0]!.last_no;
  }

  // =====================================================================
  // receipts
  // =====================================================================

  private receiptBase(db: Knex | Knex.Transaction): Knex.QueryBuilder {
    return db(`${RECEIPTS} as r`).select(
      'r.*',
      db.raw("to_char(r.sale_date, 'YYYY-MM-DD') AS sale_date"),
      db.raw("to_char(r.due_date, 'YYYY-MM-DD') AS due_date"),
      db.raw(
        `(SELECT COALESCE(SUM(t.total), 0) FROM ${RETURNS} t WHERE t.receipt_id = r.id) AS returned_total`,
      ),
      db.raw(
        `(SELECT o.receipt_no FROM ${RECEIPTS} o WHERE o.id = r.replaces_receipt_id) AS replaces_receipt_no`,
      ),
      db.raw(
        `(SELECT n.id FROM ${RECEIPTS} n WHERE n.replaces_receipt_id = r.id) AS replaced_by_receipt_id`,
      ),
      db.raw(
        `(SELECT n.receipt_no FROM ${RECEIPTS} n WHERE n.replaces_receipt_id = r.id) AS replaced_by_receipt_no`,
      ),
    );
  }

  async findReceiptByRequestId(
    organizationId: string,
    requestId: string,
    trx?: Knex.Transaction,
  ): Promise<ReceiptRow | null> {
    const row = (await this.receiptBase(this.conn(trx))
      .where({ 'r.organization_id': organizationId, 'r.request_id': requestId })
      .first()) as ReceiptRow | undefined;
    return row ?? null;
  }

  async findReceipt(
    organizationId: string,
    receiptId: string,
    trx?: Knex.Transaction,
  ): Promise<ReceiptRow | null> {
    const row = (await this.receiptBase(this.conn(trx))
      .where({ 'r.organization_id': organizationId, 'r.id': receiptId })
      .first()) as ReceiptRow | undefined;
    return row ?? null;
  }

  /** Lock the receipt (serializes returns against it). */
  async lockReceipt(
    organizationId: string,
    receiptId: string,
    trx: Knex.Transaction,
  ): Promise<boolean> {
    const rows = await trx(RECEIPTS)
      .where({ organization_id: organizationId, id: receiptId })
      .forUpdate()
      .select('id');
    return rows.length > 0;
  }

  async listReceipts(
    organizationId: string,
    f: {
      search?: string;
      clientId?: string;
      withDebt?: boolean;
      /** Hide voided receipts (default: shown, marked). */
      activeOnly?: boolean;
      from?: string;
      to?: string;
      page: number;
      pageSize: number;
    },
  ): Promise<{ items: ReceiptRow[]; total: number }> {
    const q = this.receiptBase(this.db).where('r.organization_id', organizationId);
    if (f.activeOnly || f.withDebt) q.whereNull('r.voided_at');
    if (f.clientId) q.where('r.client_id', f.clientId);
    if (f.withDebt) q.where('r.debt_amount', '>', 0);
    if (f.from) q.where('r.sale_date', '>=', f.from);
    if (f.to) q.where('r.sale_date', '<=', f.to);
    if (f.search) {
      const term = f.search.trim();
      const asNo = /^#?\d{1,9}$/.test(term) ? Number(term.replace('#', '')) : null;
      q.where((w) => {
        void w.where((x) => {
          whereTextSearch(x, term, { columns: ['r.customer_name'] });
        });
        if (asNo !== null) void w.orWhere('r.receipt_no', asNo);
      });
    }
    const countRow = (await this.db
      .from(q.clone().clearSelect().select('r.id').as('x'))
      .count<{ count: string }[]>('* as count')) as Array<{ count: string }>;
    const items = (await q
      .orderBy([
        { column: 'r.sale_date', order: 'desc' },
        { column: 'r.receipt_no', order: 'desc' },
      ])
      .limit(f.pageSize)
      .offset((f.page - 1) * f.pageSize)) as ReceiptRow[];
    return { items, total: Number(countRow[0]?.count ?? 0) };
  }

  async insertReceipt(input: ReceiptInsert, trx: Knex.Transaction): Promise<void> {
    await trx(RECEIPTS).insert({
      id: input.id,
      organization_id: input.organizationId,
      receipt_no: input.receiptNo,
      client_id: input.clientId,
      customer_name: input.customerName,
      sale_date: input.saleDate,
      total: input.total.toString(),
      paid_amount: input.paidAmount.toString(),
      debt_amount: (input.total - input.paidAmount).toString(),
      payment_method: input.paymentMethod,
      due_date: input.dueDate,
      note: input.note,
      ledger_entry_id: input.ledgerEntryId,
      request_id: input.requestId,
      created_by_user_id: input.createdByUserId,
      created_by_name: input.createdByName,
      currency: input.currency,
      replaces_receipt_id: input.replacesReceiptId ?? null,
    });
  }

  /** "حذف الوصل": the one allowed change of a receipt row (the trigger enforces "once"). */
  async markVoided(
    receiptId: string,
    v: {
      byUserId: string;
      byName: string;
      reason: string;
      credit: bigint;
      refund: bigint;
      ledgerEntryId: string | null;
    },
    trx: Knex.Transaction,
  ): Promise<void> {
    const n = await trx(RECEIPTS).where({ id: receiptId }).whereNull('voided_at').update({
      voided_at: trx.fn.now(),
      voided_by_user_id: v.byUserId,
      voided_by_name: v.byName,
      void_reason: v.reason,
      void_credit: v.credit.toString(),
      void_refund: v.refund.toString(),
      void_ledger_entry_id: v.ledgerEntryId,
    });
    if (n !== 1) throw new Error('receipt already voided');
  }

  async insertLines(
    organizationId: string,
    receiptId: string,
    lines: ReceiptLineInsert[],
    trx: Knex.Transaction,
  ): Promise<ReceiptLineRow[]> {
    if (lines.length === 0) return [];
    return (await trx(LINES)
      .insert(
        lines.map((l) => ({
          receipt_id: receiptId,
          organization_id: organizationId,
          line_no: l.lineNo,
          is_manual: l.manual,
          item_id: l.itemId,
          batch_id: l.batchId,
          name: l.name,
          unit: l.unit,
          item_type: l.itemType,
          batch_no: l.batchNo,
          expiry_date: l.expiryDate,
          quantity: l.quantity,
          unit_price: l.unitPrice.toString(),
          unit_cost: l.unitCost === null ? null : l.unitCost.toString(),
          line_total: (l.unitPrice * BigInt(l.quantity)).toString(),
        })),
      )
      .returning('*')) as ReceiptLineRow[];
  }

  async listLines(receiptIds: string[], trx?: Knex.Transaction): Promise<ReceiptLineRow[]> {
    if (receiptIds.length === 0) return [];
    const db = this.conn(trx);
    return (await db(`${LINES} as l`)
      .whereIn('l.receipt_id', receiptIds)
      .select(
        'l.*',
        db.raw("to_char(l.expiry_date, 'YYYY-MM-DD') AS expiry_date"),
        db.raw(
          `(SELECT COALESCE(SUM(rl.quantity), 0) FROM ${RETURN_LINES} rl WHERE rl.receipt_line_id = l.id)::int AS returned_quantity`,
        ),
      )
      .orderBy(['l.receipt_id', 'l.line_no'])) as ReceiptLineRow[];
  }

  /** A client's sold stock lines, newest first ("المواد"). */
  async listClientLines(
    organizationId: string,
    clientId: string,
    page: number,
    pageSize: number,
    /**
     * Viewer filters: `since` = the relationship's shared-history cutoff
     * (receipts created before a re-link stay hidden); `from` / `to` = sale-date
     * range (YYYY-MM-DD, inclusive).
     */
    filter: { since?: Date | null; from?: string; to?: string } = {},
  ): Promise<{
    items: Array<ReceiptLineRow & { receipt_no: number; sale_date: string }>;
    total: number;
  }> {
    const q = this.db(`${LINES} as l`).join(`${RECEIPTS} as r`, 'r.id', 'l.receipt_id').where({
      'r.organization_id': organizationId,
      'r.client_id': clientId,
      'l.is_manual': false,
    });
    // A deleted (voided) receipt's materials no longer count as bought.
    q.whereNull('r.voided_at');
    if (filter.since) q.where('r.created_at', '>=', filter.since);
    if (filter.from) q.where('r.sale_date', '>=', filter.from);
    if (filter.to) q.where('r.sale_date', '<=', filter.to);
    const countRow = (await q.clone().count<{ count: string }[]>('* as count')) as Array<{
      count: string;
    }>;
    const items = (await q
      .select(
        'l.*',
        'r.receipt_no',
        this.db.raw("to_char(r.sale_date, 'YYYY-MM-DD') AS sale_date"),
        this.db.raw(
          `(SELECT COALESCE(SUM(rl.quantity), 0) FROM ${RETURN_LINES} rl WHERE rl.receipt_line_id = l.id)::int AS returned_quantity`,
        ),
      )
      .orderBy([
        { column: 'r.sale_date', order: 'desc' },
        { column: 'r.receipt_no', order: 'desc' },
        { column: 'l.line_no', order: 'asc' },
      ])
      .limit(pageSize)
      .offset((page - 1) * pageSize)) as Array<
      ReceiptLineRow & { receipt_no: number; sale_date: string }
    >;
    return { items, total: Number(countRow[0]?.count ?? 0) };
  }

  // =====================================================================
  // returns
  // =====================================================================

  private returnBase(db: Knex | Knex.Transaction): Knex.QueryBuilder {
    return db(`${RETURNS} as t`)
      .join(`${RECEIPTS} as r`, 'r.id', 't.receipt_id')
      .select(
        't.*',
        db.raw("to_char(t.return_date, 'YYYY-MM-DD') AS return_date"),
        'r.receipt_no',
        'r.customer_name',
      );
  }

  async findReturnByRequestId(
    organizationId: string,
    requestId: string,
    trx?: Knex.Transaction,
  ): Promise<ReturnRow | null> {
    const row = (await this.returnBase(this.conn(trx))
      .where({ 't.organization_id': organizationId, 't.request_id': requestId })
      .first()) as ReturnRow | undefined;
    return row ?? null;
  }

  async listReturns(
    organizationId: string,
    f: { receiptIds?: string[]; search?: string; page: number; pageSize: number },
  ): Promise<{ items: ReturnRow[]; total: number }> {
    const q = this.returnBase(this.db).where('t.organization_id', organizationId);
    if (f.receiptIds) q.whereIn('t.receipt_id', f.receiptIds);
    if (f.search) {
      const term = f.search.trim();
      const asNo = /^#?\d{1,9}$/.test(term) ? Number(term.replace('#', '')) : null;
      q.where((w) => {
        void w.where((x) => {
          whereTextSearch(x, term, { columns: ['r.customer_name', 't.reason'] });
        });
        if (asNo !== null) void w.orWhere('r.receipt_no', asNo).orWhere('t.return_no', asNo);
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
      .offset((f.page - 1) * f.pageSize)) as ReturnRow[];
    return { items, total: Number(countRow[0]?.count ?? 0) };
  }

  async listReturnLines(returnIds: string[]): Promise<ReturnLineRow[]> {
    if (returnIds.length === 0) return [];
    return (await this.db(`${RETURN_LINES} as rl`)
      .join(`${LINES} as l`, 'l.id', 'rl.receipt_line_id')
      .whereIn('rl.return_id', returnIds)
      .select('rl.*', 'l.name', 'l.unit')
      .orderBy(['rl.return_id', 'l.line_no'])) as ReturnLineRow[];
  }

  async insertReturn(
    input: ReturnInsert,
    lines: Array<{ receiptLineId: string; quantity: number; amount: bigint; restocked: boolean }>,
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx(RETURNS).insert({
      id: input.id,
      organization_id: input.organizationId,
      return_no: input.returnNo,
      receipt_id: input.receiptId,
      client_id: input.clientId,
      return_date: input.returnDate,
      reason: input.reason,
      total: input.total.toString(),
      debt_credit: input.debtCredit.toString(),
      refund_amount: input.refundAmount.toString(),
      ledger_entry_id: input.ledgerEntryId,
      request_id: input.requestId,
      created_by_user_id: input.createdByUserId,
      created_by_name: input.createdByName,
    });
    await trx(RETURN_LINES).insert(
      lines.map((l) => ({
        return_id: input.id,
        receipt_line_id: l.receiptLineId,
        quantity: l.quantity,
        amount: l.amount.toString(),
        restocked: l.restocked,
      })),
    );
  }

  // =====================================================================
  // clinic dispensing records
  // =====================================================================

  async insertDispenseRecord(
    input: {
      organizationId: string;
      clinicClientId: string;
      section: 'vacc' | 'treat';
      title: string;
      recordDate: string;
      batchNo: string | null;
      quantity: number;
      receiptLineId: string;
      shared: boolean;
      createdByUserId: string;
      createdByName: string;
    },
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx('clinic_client_records').insert({
      organization_id: input.organizationId,
      clinic_client_id: input.clinicClientId,
      section: input.section,
      // vacc has no status; treat takes the status-less QUICK shape (not "completed").
      entry_mode: input.section === 'treat' ? 'QUICK' : 'FULL',
      title: input.title,
      record_date: input.recordDate,
      data: JSON.stringify(input.section === 'vacc' ? { batch: input.batchNo } : {}),
      shared: input.shared,
      shared_at: input.shared ? trx.fn.now() : null,
      source_receipt_line_id: input.receiptLineId,
      dispensed_quantity: input.quantity,
      returned_quantity: 0,
      created_by_user_id: input.createdByUserId,
      created_by_name: input.createdByName,
      updated_by_user_id: input.createdByUserId,
    });
  }

  /** A return updates the dispensing record of that line (history kept, never deleted). */
  async addDispenseReturn(
    receiptLineId: string,
    quantity: number,
    userId: string,
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx('clinic_client_records')
      .where({ source_receipt_line_id: receiptLineId })
      .update({
        returned_quantity: trx.raw('LEAST(dispensed_quantity, returned_quantity + ?)', [quantity]),
        updated_by_user_id: userId,
        version: trx.raw('version + 1'),
        updated_at: trx.fn.now(),
      });
  }
}
