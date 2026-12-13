import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { Logger } from 'pino';
import { BadRequestError, ConflictError, NotFoundError } from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import { businessToday } from '../../../shared/time/business-date.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { SalesActor } from '../../sales/application/inventory.service.js';
import type { SalesRepository } from '../../sales/infrastructure/sales.repository.js';
import {
  FinanceAuditAction,
  FinanceAuditEntity,
  FinanceCounter,
  type ExpenseCategory,
} from '../domain/finance.constants.js';
import type {
  ExpenseDTO,
  ExpenseRow,
  PurchaseDTO,
  PurchaseLineDTO,
  PurchaseLineRow,
  PurchaseReturnDTO,
  PurchaseReturnLineRow,
  PurchaseReturnRow,
  PurchaseRow,
  PurchaseSummaryDTO,
  SupplierDetailDTO,
  SupplierDTO,
  SupplierEntryDTO,
  SupplierEntryRow,
  SupplierWithTotalsRow,
} from '../domain/finance.types.js';
import type {
  FinanceRepository,
  PurchaseLineInsert,
} from '../infrastructure/finance.repository.js';

export interface SupplierInput {
  name: string;
  phone?: string | null;
  notes?: string | null;
}

export interface CreatePurchaseInput {
  requestId: string;
  supplierId: string;
  purchaseDate: string;
  supplierInvoiceNo?: string | null;
  lines: Array<{
    itemId: string;
    quantity: number;
    unitCost: bigint;
    batchNo?: string | null;
    expiryDate?: string | null;
  }>;
  paidAmount: bigint;
  dueDate?: string | null;
  note?: string | null;
}

export interface CreatePurchaseReturnInput {
  requestId: string;
  returnDate: string;
  reason: string;
  lines: Array<{ lineId: string; quantity: number }>;
}

export interface SupplierPaymentInput {
  requestId: string;
  amount: bigint;
  paymentDate: string;
  note?: string | null;
}

export interface ExpenseInput {
  requestId: string;
  expenseDate: string;
  category: ExpenseCategory;
  description: string;
  amount: bigint;
  note?: string | null;
}

const ENTRIES_SHOWN = 100;

const num = (v: string | number | null | undefined): bigint => {
  if (v === null || v === undefined) return 0n;
  const t = String(v);
  return BigInt(t.includes('.') ? t.slice(0, t.indexOf('.')) : t);
};
const str = (v: bigint): string => v.toString();

/** round(a / b) for non-negative bigints, half up. */
export function roundDiv(a: bigint, b: bigint): bigint {
  return (a * 2n + b) / (b * 2n);
}

/**
 * The design's weighted average cost after a purchase:
 * round((stock × cost + qty × price) / (stock + qty)). With no stock or no
 * known cost, the purchase price becomes the cost.
 */
export function weightedCost(
  stock: number,
  cost: bigint | null,
  qty: number,
  price: bigint,
): bigint {
  if (stock <= 0 || cost === null) return price;
  return roundDiv(BigInt(stock) * cost + BigInt(qty) * price, BigInt(stock + qty));
}

/** Thrown inside a transaction when a concurrent retry of the same request already committed. */
class ReplayedRequest extends Error {}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

const futureDate = (path: string): BadRequestError =>
  new BadRequestError('The date cannot be in the future', {
    details: [{ path, message: 'future', rule: 'maxToday' }],
  });

/**
 * Suppliers, the supplier ledger, purchases ("شراء جديد"), purchase returns
 * ("إرجاع مواد للمورد") and expenses. Routes authorized the exact operation;
 * every query here is scoped to the URL organization.
 *
 * Supplier debt lives on its own append-only ledger — it never touches a
 * client's account. A purchase is ONE transaction: number, supplier lock, every
 * item locked (stable order), stock into the batch (existing batch number or a
 * new batch), the weighted average cost, the movements, and the PURCHASE
 * entry for the unpaid part. A retried submit (same `requestId`) returns the
 * purchase it created.
 */
export class FinanceService {
  private readonly log: Logger;

  constructor(
    private readonly db: Knex,
    private readonly repo: FinanceRepository,
    private readonly stock: SalesRepository,
    private readonly audit: AuditService,
    private readonly userName: (userId: string) => Promise<string | null>,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'finance-service' });
  }

  private async author(actor: SalesActor): Promise<string> {
    return (await this.userName(actor.principal.userId)) ?? actor.principal.userId;
  }

  // =====================================================================
  // suppliers
  // =====================================================================

  async listSuppliers(
    organizationId: string,
    f: { search?: string; archived: boolean; withDebt?: boolean; page: number; pageSize: number },
  ): Promise<{ items: SupplierDTO[]; total: number; totalDebt: string }> {
    const { items, total, totalDebt } = await this.repo.listSuppliers(organizationId, f);
    return { items: items.map((r) => this.toSupplierDTO(r)), total, totalDebt };
  }

  async getSupplier(organizationId: string, supplierId: string): Promise<SupplierDetailDTO> {
    const row = await this.repo.findSupplier(organizationId, supplierId);
    if (!row) throw new NotFoundError('Supplier not found');
    const entries = await this.repo.listEntries(supplierId, ENTRIES_SHOWN);
    return { ...this.toSupplierDTO(row), entries: entries.map((e) => this.toEntryDTO(e)) };
  }

  async createSupplier(
    organizationId: string,
    input: SupplierInput,
    actor: SalesActor,
  ): Promise<SupplierDTO> {
    const author = await this.author(actor);
    const id = await this.db.transaction(async (tx) => {
      const row = await this.repo.insertSupplier(
        {
          organizationId,
          name: input.name.trim(),
          phone: input.phone?.trim() || null,
          notes: input.notes?.trim() || null,
          createdByUserId: actor.principal.userId,
          createdByName: author,
        },
        tx,
      );
      await this.audit.record(
        {
          action: FinanceAuditAction.SUPPLIER_CREATED,
          entityType: FinanceAuditEntity.SUPPLIER,
          entityId: row.id,
          actorUserId: actor.principal.userId,
          metadata: { organizationId, name: row.name },
          context: actor.context,
        },
        tx,
      );
      return row.id;
    });
    return this.getSupplierSummary(organizationId, id);
  }

  async updateSupplier(
    organizationId: string,
    supplierId: string,
    input: Partial<SupplierInput> & { archived?: boolean },
    actor: SalesActor,
  ): Promise<SupplierDTO> {
    await this.db.transaction(async (tx) => {
      const row = await this.repo.lockSupplier(organizationId, supplierId, tx);
      if (!row) throw new NotFoundError('Supplier not found');
      await this.repo.updateSupplier(
        supplierId,
        {
          name: input.name?.trim(),
          phone: input.phone === undefined ? undefined : input.phone?.trim() || null,
          notes: input.notes === undefined ? undefined : input.notes?.trim() || null,
          archived: input.archived,
        },
        tx,
      );
      const action =
        input.archived === true && !row.archived_at
          ? FinanceAuditAction.SUPPLIER_ARCHIVED
          : input.archived === false && row.archived_at
            ? FinanceAuditAction.SUPPLIER_RESTORED
            : FinanceAuditAction.SUPPLIER_UPDATED;
      await this.audit.record(
        {
          action,
          entityType: FinanceAuditEntity.SUPPLIER,
          entityId: supplierId,
          actorUserId: actor.principal.userId,
          metadata: {
            organizationId,
            fields: Object.keys(input).filter(
              (k) => (input as Record<string, unknown>)[k] !== undefined,
            ),
          },
          context: actor.context,
        },
        tx,
      );
    });
    return this.getSupplierSummary(organizationId, supplierId);
  }

  private async getSupplierSummary(
    organizationId: string,
    supplierId: string,
  ): Promise<SupplierDTO> {
    const row = await this.repo.findSupplier(organizationId, supplierId);
    if (!row) throw new NotFoundError('Supplier not found');
    return this.toSupplierDTO(row);
  }

  /** "تسديد للمورد": lowers what is owed; never above the balance. */
  async paySupplier(
    organizationId: string,
    supplierId: string,
    input: SupplierPaymentInput,
    actor: SalesActor,
  ): Promise<{ entry: SupplierEntryDTO; supplier: SupplierDTO; created: boolean }> {
    type Paid = { entry: SupplierEntryDTO; supplier: SupplierDTO; created: boolean };
    const replay = async (e: SupplierEntryRow): Promise<Paid> => {
      if (e.type !== 'PAYMENT' || e.supplier_id !== supplierId || num(e.amount) !== input.amount) {
        throw this.reused();
      }
      return {
        entry: this.toEntryDTO(e),
        supplier: await this.getSupplierSummary(organizationId, supplierId),
        created: false,
      };
    };
    const prior = await this.repo.findEntryByRequestId(organizationId, input.requestId);
    if (prior) return replay(prior);
    if (input.paymentDate > businessToday()) throw futureDate('paymentDate');
    const author = await this.author(actor);
    try {
      const entry = await this.db.transaction(async (tx) => {
        await this.lockRequest(tx, organizationId, input.requestId);
        if (await this.repo.findEntryByRequestId(organizationId, input.requestId, tx)) {
          throw new ReplayedRequest();
        }
        const supplier = await this.repo.lockSupplier(organizationId, supplierId, tx);
        if (!supplier) throw new NotFoundError('Supplier not found');
        const balance = await this.repo.supplierBalance(supplierId, tx);
        if (input.amount > balance) {
          throw new BadRequestError('The payment is more than what is owed to the supplier', {
            code: ErrorCode.SUPPLIER_OVERPAYMENT,
            details: [{ path: 'amount', message: str(balance), rule: 'max' }],
          });
        }
        const row = await this.repo.insertEntry(
          {
            organizationId,
            supplierId,
            type: 'PAYMENT',
            amount: input.amount,
            entryDate: input.paymentDate,
            description: null,
            note: input.note?.trim() || null,
            requestId: input.requestId,
            createdByUserId: actor.principal.userId,
            createdByName: author,
          },
          tx,
        );
        await this.audit.record(
          {
            action: FinanceAuditAction.SUPPLIER_PAYMENT,
            entityType: FinanceAuditEntity.SUPPLIER,
            entityId: supplierId,
            actorUserId: actor.principal.userId,
            metadata: { organizationId, entryId: row.id, amount: str(input.amount) },
            context: actor.context,
          },
          tx,
        );
        return row;
      });
      return {
        entry: this.toEntryDTO(entry),
        supplier: await this.getSupplierSummary(organizationId, supplierId),
        created: true,
      };
    } catch (err) {
      if (err instanceof ReplayedRequest || isUniqueViolation(err)) {
        const raced = await this.repo.findEntryByRequestId(organizationId, input.requestId);
        if (raced) return replay(raced);
      }
      throw err;
    }
  }

  // =====================================================================
  // purchases
  // =====================================================================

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
  ): Promise<{ items: PurchaseSummaryDTO[]; total: number; sum: string }> {
    const { items, total, sum } = await this.repo.listPurchases(organizationId, f);
    return { items: items.map((r) => this.toPurchaseSummary(r)), total, sum };
  }

  async getPurchase(organizationId: string, purchaseId: string): Promise<PurchaseDTO> {
    const row = await this.repo.findPurchase(organizationId, purchaseId);
    if (!row) throw new NotFoundError('Purchase not found');
    return this.toPurchaseDTO(row);
  }

  async createPurchase(
    organizationId: string,
    input: CreatePurchaseInput,
    actor: SalesActor,
  ): Promise<{ purchase: PurchaseDTO; created: boolean }> {
    const prior = await this.repo.findPurchaseByRequestId(organizationId, input.requestId);
    if (prior) return { purchase: await this.replayPurchase(prior, input), created: false };

    const today = businessToday();
    if (input.purchaseDate > today) throw futureDate('purchaseDate');
    const author = await this.author(actor);
    const purchaseId = randomUUID();
    try {
      await this.db.transaction(async (tx) => {
        await this.lockRequest(tx, organizationId, input.requestId);
        if (await this.repo.findPurchaseByRequestId(organizationId, input.requestId, tx)) {
          throw new ReplayedRequest();
        }
        const supplier = await this.repo.lockSupplier(organizationId, input.supplierId, tx);
        if (!supplier) throw new NotFoundError('Supplier not found');
        if (supplier.archived_at) {
          throw new ConflictError('The supplier is archived — restore it first', {
            code: ErrorCode.SUPPLIER_ARCHIVED,
          });
        }

        // Same lock order as a sale (batches, then items), each in a stable
        // order: existing batches named by the lines first, then the items.
        type Batch = NonNullable<Awaited<ReturnType<SalesRepository['lockBatch']>>>;
        const locked = new Map<string, Batch>();
        const known: string[] = [];
        for (const l of input.lines) {
          const b = await this.stock.findBatchByNo(l.itemId, l.batchNo?.trim() || null, tx);
          if (b && b.organization_id === organizationId) known.push(b.id);
        }
        for (const id of [...new Set(known)].sort()) {
          const b = await this.stock.lockBatch(organizationId, id, tx);
          if (b) locked.set(id, b);
        }

        const itemIds = [...new Set(input.lines.map((l) => l.itemId))].sort();
        const items = new Map<
          string,
          NonNullable<Awaited<ReturnType<SalesRepository['lockItem']>>>
        >();
        for (const id of itemIds) {
          const item = await this.stock.lockItem(organizationId, id, tx);
          if (!item) {
            const index = input.lines.findIndex((l) => l.itemId === id);
            throw new NotFoundError('Item not found', {
              details: [{ path: `lines.${index}.itemId`, message: id, rule: 'exists' }],
            });
          }
          if (item.archived_at) {
            const index = input.lines.findIndex((l) => l.itemId === id);
            throw new ConflictError('The item is archived — restore it first', {
              code: ErrorCode.INVENTORY_ITEM_ARCHIVED,
              details: [{ path: `lines.${index}`, message: item.name, rule: 'archived' }],
            });
          }
          items.set(id, item);
        }

        // --- totals + payment ---------------------------------------------------
        const total = input.lines.reduce((s, l) => s + l.unitCost * BigInt(l.quantity), 0n);
        const paid = input.paidAmount;
        if (total <= 0n || paid < 0n || paid > total) {
          throw new BadRequestError('The paid amount must be between 0 and the total', {
            code: ErrorCode.PURCHASE_PAID_INVALID,
            details: [{ path: 'paidAmount', message: str(total), rule: 'range' }],
          });
        }
        const debt = total - paid;
        const dueDate = debt > 0n ? (input.dueDate ?? null) : null;
        if (dueDate && dueDate < input.purchaseDate) {
          throw new BadRequestError('The due date cannot be before the purchase date', {
            details: [{ path: 'dueDate', message: 'before purchaseDate', rule: 'minPurchaseDate' }],
          });
        }

        const purchaseNo = await this.stock.nextNumber(organizationId, FinanceCounter.PURCHASE, tx);
        await this.repo.insertPurchase(
          {
            id: purchaseId,
            organizationId,
            purchaseNo,
            supplierId: supplier.id,
            supplierName: supplier.name,
            purchaseDate: input.purchaseDate,
            total,
            paidAmount: paid,
            dueDate,
            supplierInvoiceNo: input.supplierInvoiceNo?.trim() || null,
            note: input.note?.trim() || null,
            requestId: input.requestId,
            createdByUserId: actor.principal.userId,
            createdByName: author,
          },
          tx,
        );

        // --- stock in, line by line --------------------------------------------------
        const lines: PurchaseLineInsert[] = [];
        for (const [index, l] of input.lines.entries()) {
          const item = items.get(l.itemId)!;
          const batchNo = l.batchNo?.trim() || null;
          const expiry = l.expiryDate ?? null;
          if (expiry && expiry < input.purchaseDate) {
            throw new BadRequestError('The expiry date is before the purchase date', {
              details: [
                { path: `lines.${index}.expiryDate`, message: expiry, rule: 'minPurchaseDate' },
              ],
            });
          }
          const stockBefore = await this.itemStock(item.id, tx);
          // Re-read under the item lock: a concurrent purchase may have created it.
          let batch = await this.stock.findBatchByNo(item.id, batchNo, tx);
          let after: number;
          if (batch) {
            if (expiry && batch.expiry_date && batch.expiry_date !== expiry) {
              throw new ConflictError('This batch number already has a different expiry date', {
                code: ErrorCode.PURCHASE_BATCH_EXPIRY_MISMATCH,
                details: [
                  {
                    path: `lines.${index}.expiryDate`,
                    message: batch.expiry_date,
                    rule: 'batchExpiry',
                  },
                ],
              });
            }
            if (!locked.has(batch.id)) {
              const b = await this.stock.lockBatch(organizationId, batch.id, tx);
              if (b) locked.set(b.id, b);
            }
            // Current quantity: a line earlier in this purchase may have added to it.
            batch = (await tx('inventory_batches').where({ id: batch.id }).first()) as Batch;
            after = batch.quantity + l.quantity;
            await this.stock.setBatchQuantity(batch.id, after, tx);
          } else {
            batch = await this.stock.insertBatch(
              {
                organizationId,
                itemId: item.id,
                batchNo,
                expiryDate: expiry,
                quantity: l.quantity,
              },
              tx,
            );
            after = l.quantity;
          }
          await this.stock.insertMovement(
            {
              organizationId,
              itemId: item.id,
              batchId: batch.id,
              itemName: item.name,
              batchNo,
              kind: 'PURCHASE',
              quantityDelta: l.quantity,
              balanceAfter: after,
              purchaseId,
              createdByUserId: actor.principal.userId,
              createdByName: author,
            },
            tx,
          );
          const cost = weightedCost(
            stockBefore,
            item.purchase_price === null ? null : num(item.purchase_price),
            l.quantity,
            l.unitCost,
          );
          const updated = await this.stock.updateItem(item.id, { purchasePrice: cost }, tx);
          items.set(item.id, updated);
          lines.push({
            lineNo: index + 1,
            itemId: item.id,
            batchId: batch.id,
            name: item.name,
            unit: item.unit,
            batchNo,
            expiryDate: expiry ?? batch.expiry_date ?? null,
            quantity: l.quantity,
            unitCost: l.unitCost,
          });
        }
        await this.repo.insertLines(organizationId, purchaseId, lines, tx);

        // --- what is owed to the supplier ----------------------------------------------
        if (debt > 0n) {
          await this.repo.insertEntry(
            {
              organizationId,
              supplierId: supplier.id,
              type: 'PURCHASE',
              amount: debt,
              entryDate: input.purchaseDate,
              description: `شراء #${purchaseNo}`,
              purchaseId,
              requestId: randomUUID(),
              createdByUserId: actor.principal.userId,
              createdByName: author,
            },
            tx,
          );
        }

        await this.audit.record(
          {
            action: FinanceAuditAction.PURCHASE_CREATED,
            entityType: FinanceAuditEntity.PURCHASE,
            entityId: purchaseId,
            actorUserId: actor.principal.userId,
            metadata: {
              organizationId,
              purchaseNo,
              supplierId: supplier.id,
              total: str(total),
              paid: str(paid),
              debt: str(debt),
              lines: lines.length,
            },
            context: actor.context,
          },
          tx,
        );
      });
    } catch (err) {
      if (err instanceof ReplayedRequest || isUniqueViolation(err)) {
        const raced = await this.repo.findPurchaseByRequestId(organizationId, input.requestId);
        if (raced) return { purchase: await this.replayPurchase(raced, input), created: false };
      }
      throw err;
    }
    this.log.info({ organizationId, purchaseId }, 'purchase recorded');
    return { purchase: await this.getPurchase(organizationId, purchaseId), created: true };
  }

  private async replayPurchase(
    prior: PurchaseRow,
    input: CreatePurchaseInput,
  ): Promise<PurchaseDTO> {
    const total = input.lines.reduce((s, l) => s + l.unitCost * BigInt(l.quantity), 0n);
    if (prior.supplier_id !== input.supplierId || num(prior.total) !== total) throw this.reused();
    return this.toPurchaseDTO(prior);
  }

  private async itemStock(itemId: string, tx: Knex.Transaction): Promise<number> {
    const res = await tx.raw<{ rows: Array<{ q: number }> }>(
      'SELECT COALESCE(SUM(quantity), 0)::int AS q FROM inventory_batches WHERE item_id = ?',
      [itemId],
    );
    return Number(res.rows[0]?.q ?? 0);
  }

  // =====================================================================
  // purchase returns
  // =====================================================================

  async listReturns(
    organizationId: string,
    f: { purchaseId?: string; search?: string; page: number; pageSize: number },
  ): Promise<{ items: PurchaseReturnDTO[]; total: number }> {
    const { items, total } = await this.repo.listReturns(organizationId, f);
    const lines = await this.repo.listReturnLines(items.map((r) => r.id));
    return { items: items.map((r) => this.toReturnDTO(r, lines)), total };
  }

  async createReturn(
    organizationId: string,
    purchaseId: string,
    input: CreatePurchaseReturnInput,
    actor: SalesActor,
  ): Promise<{ purchase: PurchaseDTO; returnId: string; created: boolean }> {
    type Returned = { purchase: PurchaseDTO; returnId: string; created: boolean };
    const replay = async (r: PurchaseReturnRow): Promise<Returned> => {
      if (r.purchase_id !== purchaseId) throw this.reused();
      return {
        purchase: await this.getPurchase(organizationId, purchaseId),
        returnId: r.id,
        created: false,
      };
    };
    const prior = await this.repo.findReturnByRequestId(organizationId, input.requestId);
    if (prior) return replay(prior);

    const purchase = await this.repo.findPurchase(organizationId, purchaseId);
    if (!purchase) throw new NotFoundError('Purchase not found');
    const today = businessToday();
    if (input.returnDate > today) throw futureDate('returnDate');
    if (input.returnDate < purchase.purchase_date) {
      throw new BadRequestError('The return date is before the purchase date', {
        details: [{ path: 'returnDate', message: purchase.purchase_date, rule: 'minPurchaseDate' }],
      });
    }
    const author = await this.author(actor);
    const returnId = randomUUID();
    try {
      await this.db.transaction(async (tx) => {
        await this.lockRequest(tx, organizationId, input.requestId);
        if (await this.repo.findReturnByRequestId(organizationId, input.requestId, tx)) {
          throw new ReplayedRequest();
        }
        await this.repo.lockPurchase(organizationId, purchaseId, tx);
        await this.repo.lockSupplier(organizationId, purchase.supplier_id, tx);
        const lines = new Map((await this.repo.listLines([purchaseId], tx)).map((l) => [l.id, l]));

        // Validate every line first, then lock batches in a stable order.
        const picked: Array<{ line: PurchaseLineRow; quantity: number; index: number }> = [];
        for (const [index, l] of input.lines.entries()) {
          const line = lines.get(l.lineId);
          if (!line) {
            throw new NotFoundError('Purchase line not found', {
              details: [{ path: `lines.${index}.lineId`, message: l.lineId, rule: 'exists' }],
            });
          }
          const returnable = line.quantity - Number(line.returned_quantity ?? 0);
          if (l.quantity > returnable) {
            throw new ConflictError('More than what is still returnable on this line', {
              code: ErrorCode.PURCHASE_RETURN_EXCEEDS,
              details: [
                { path: `lines.${index}.quantity`, message: String(returnable), rule: 'max' },
              ],
            });
          }
          picked.push({ line, quantity: l.quantity, index });
        }
        const batchIds = [
          ...new Set(picked.map((p) => p.line.batch_id).filter(Boolean) as string[]),
        ].sort();
        const batches = new Map<
          string,
          NonNullable<Awaited<ReturnType<SalesRepository['lockBatch']>>>
        >();
        for (const id of batchIds) {
          const b = await this.stock.lockBatch(organizationId, id, tx);
          if (b) batches.set(id, b);
        }
        const left = new Map<string, number>();
        for (const p of picked) {
          const batch = p.line.batch_id ? batches.get(p.line.batch_id) : undefined;
          const available = batch ? (left.get(batch.id) ?? batch.quantity) : 0;
          if (!batch || p.quantity > available) {
            throw new ConflictError('Not enough stock left in this batch to return', {
              code: ErrorCode.INVENTORY_INSUFFICIENT_STOCK,
              details: [
                { path: `lines.${p.index}.quantity`, message: String(available), rule: 'stock' },
              ],
            });
          }
          left.set(batch.id, available - p.quantity);
        }

        const amounts = picked.map((p) => num(p.line.unit_cost) * BigInt(p.quantity));
        const total = amounts.reduce((s, a) => s + a, 0n);
        if (total <= 0n) {
          throw new BadRequestError('The return has no value', {
            details: [{ path: 'lines', message: '0', rule: 'positive' }],
          });
        }
        const balance = await this.repo.supplierBalance(purchase.supplier_id, tx);
        const debtCredit = balance > 0n ? (total < balance ? total : balance) : 0n;
        const returnNo = await this.stock.nextNumber(
          organizationId,
          FinanceCounter.PURCHASE_RETURN,
          tx,
        );

        await this.repo.insertReturn(
          {
            id: returnId,
            organizationId,
            returnNo,
            purchaseId,
            supplierId: purchase.supplier_id,
            returnDate: input.returnDate,
            reason: input.reason.trim(),
            total,
            debtCredit,
            requestId: input.requestId,
            createdByUserId: actor.principal.userId,
            createdByName: author,
            lines: picked.map((p, i) => ({
              purchaseLineId: p.line.id,
              quantity: p.quantity,
              amount: amounts[i]!,
            })),
          },
          tx,
        );

        const balanceAfter = new Map<string, number>();
        for (const p of picked) {
          const batch = batches.get(p.line.batch_id!)!;
          const after = (balanceAfter.get(batch.id) ?? batch.quantity) - p.quantity;
          balanceAfter.set(batch.id, after);
          await this.stock.setBatchQuantity(batch.id, after, tx);
          await this.stock.insertMovement(
            {
              organizationId,
              itemId: batch.item_id,
              batchId: batch.id,
              itemName: p.line.name,
              batchNo: batch.batch_no,
              kind: 'PURCHASE_RETURN',
              quantityDelta: -p.quantity,
              balanceAfter: after,
              purchaseId,
              purchaseReturnId: returnId,
              note: input.reason.trim(),
              createdByUserId: actor.principal.userId,
              createdByName: author,
            },
            tx,
          );
        }

        if (debtCredit > 0n) {
          await this.repo.insertEntry(
            {
              organizationId,
              supplierId: purchase.supplier_id,
              type: 'RETURN',
              amount: debtCredit,
              entryDate: input.returnDate,
              description: `مرتجع شراء #${purchase.purchase_no}`,
              purchaseReturnId: returnId,
              requestId: randomUUID(),
              createdByUserId: actor.principal.userId,
              createdByName: author,
            },
            tx,
          );
        }

        await this.audit.record(
          {
            action: FinanceAuditAction.PURCHASE_RETURN_CREATED,
            entityType: FinanceAuditEntity.PURCHASE_RETURN,
            entityId: returnId,
            actorUserId: actor.principal.userId,
            metadata: {
              organizationId,
              purchaseId,
              returnNo,
              total: str(total),
              debtCredit: str(debtCredit),
              refund: str(total - debtCredit),
            },
            context: actor.context,
          },
          tx,
        );
      });
    } catch (err) {
      if (err instanceof ReplayedRequest || isUniqueViolation(err)) {
        const raced = await this.repo.findReturnByRequestId(organizationId, input.requestId);
        if (raced) return replay(raced);
      }
      throw err;
    }
    return {
      purchase: await this.getPurchase(organizationId, purchaseId),
      returnId,
      created: true,
    };
  }

  // =====================================================================
  // expenses
  // =====================================================================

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
  ): Promise<{ items: ExpenseDTO[]; total: number; sum: string }> {
    const { items, total, sum } = await this.repo.listExpenses(organizationId, f);
    return { items: items.map((r) => this.toExpenseDTO(r)), total, sum };
  }

  async createExpense(
    organizationId: string,
    input: ExpenseInput,
    actor: SalesActor,
  ): Promise<{ expense: ExpenseDTO; created: boolean }> {
    const replay = (r: ExpenseRow): { expense: ExpenseDTO; created: boolean } => {
      if (num(r.amount) !== input.amount || r.category !== input.category) throw this.reused();
      return { expense: this.toExpenseDTO(r), created: false };
    };
    const prior = await this.repo.findExpenseByRequestId(organizationId, input.requestId);
    if (prior) return replay(prior);
    if (input.expenseDate > businessToday()) throw futureDate('expenseDate');
    const author = await this.author(actor);
    try {
      const id = await this.db.transaction(async (tx) => {
        const expenseId = await this.repo.insertExpense(
          {
            organizationId,
            expenseDate: input.expenseDate,
            category: input.category,
            description: input.description.trim(),
            amount: input.amount,
            note: input.note?.trim() || null,
            requestId: input.requestId,
            createdByUserId: actor.principal.userId,
            createdByName: author,
          },
          tx,
        );
        await this.audit.record(
          {
            action: FinanceAuditAction.EXPENSE_CREATED,
            entityType: FinanceAuditEntity.EXPENSE,
            entityId: expenseId,
            actorUserId: actor.principal.userId,
            metadata: { organizationId, category: input.category, amount: str(input.amount) },
            context: actor.context,
          },
          tx,
        );
        return expenseId;
      });
      const row = await this.repo.findExpense(organizationId, id);
      return { expense: this.toExpenseDTO(row!), created: true };
    } catch (err) {
      if (isUniqueViolation(err)) {
        const raced = await this.repo.findExpenseByRequestId(organizationId, input.requestId);
        if (raced) return replay(raced);
      }
      throw err;
    }
  }

  async deleteExpense(organizationId: string, expenseId: string, actor: SalesActor): Promise<void> {
    await this.db.transaction(async (tx) => {
      const row = await this.repo.findExpense(organizationId, expenseId, tx);
      if (!row || row.deleted_at) throw new NotFoundError('Expense not found');
      await this.repo.softDeleteExpense(organizationId, expenseId, actor.principal.userId, tx);
      await this.audit.record(
        {
          action: FinanceAuditAction.EXPENSE_DELETED,
          entityType: FinanceAuditEntity.EXPENSE,
          entityId: expenseId,
          actorUserId: actor.principal.userId,
          metadata: {
            organizationId,
            category: row.category,
            amount: row.amount,
            expenseDate: row.expense_date,
            description: row.description,
          },
          context: actor.context,
        },
        tx,
      );
    });
  }

  // =====================================================================
  // helpers
  // =====================================================================

  private async lockRequest(
    tx: Knex.Transaction,
    organizationId: string,
    requestId: string,
  ): Promise<void> {
    await tx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
      `finance:${organizationId}:${requestId}`,
    ]);
  }

  private reused(): ConflictError {
    return new ConflictError('This request id was already used for a different operation', {
      code: ErrorCode.FINANCE_REQUEST_REUSED,
    });
  }

  private toSupplierDTO(r: SupplierWithTotalsRow): SupplierDTO {
    return {
      id: r.id,
      name: r.name,
      phone: r.phone,
      notes: r.notes,
      archived: !!r.archived_at,
      balance: str(num(r.balance)),
      purchasesTotal: str(num(r.purchases_total)),
      purchasesCount: Number(r.purchases_count ?? 0),
      lastPurchaseDate: r.last_purchase_date,
      createdAt: r.created_at.toISOString(),
    };
  }

  private toEntryDTO(e: SupplierEntryRow): SupplierEntryDTO {
    return {
      id: e.id,
      type: e.type,
      amount: str(num(e.amount)),
      entryDate: e.entry_date,
      description: e.description,
      note: e.note,
      purchaseId: e.purchase_id,
      purchaseReturnId: e.purchase_return_id,
      createdByName: e.created_by_name,
      createdAt: e.created_at.toISOString(),
    };
  }

  private toPurchaseSummary(r: PurchaseRow): PurchaseSummaryDTO {
    return {
      id: r.id,
      purchaseNo: r.purchase_no,
      supplierId: r.supplier_id,
      supplierName: r.supplier_name,
      purchaseDate: r.purchase_date,
      total: str(num(r.total)),
      paidAmount: str(num(r.paid_amount)),
      debtAmount: str(num(r.debt_amount)),
      returnedTotal: str(num(r.returned_total)),
      dueDate: r.due_date,
      supplierInvoiceNo: r.supplier_invoice_no,
      createdByName: r.created_by_name,
      createdAt: r.created_at.toISOString(),
    };
  }

  private async toPurchaseDTO(r: PurchaseRow): Promise<PurchaseDTO> {
    const [lines, returns, supplier] = await Promise.all([
      this.repo.listLines([r.id]),
      this.repo.listReturns(r.organization_id, { purchaseId: r.id, page: 1, pageSize: 100 }),
      this.repo.supplierBalance(r.supplier_id),
    ]);
    const returnLines = await this.repo.listReturnLines(returns.items.map((x) => x.id));
    return {
      ...this.toPurchaseSummary(r),
      note: r.note,
      supplierBalance: str(supplier),
      lines: lines.map((l) => this.toLineDTO(l)),
      returns: returns.items.map((x) => this.toReturnDTO(x, returnLines)),
    };
  }

  private toLineDTO(l: PurchaseLineRow): PurchaseLineDTO {
    const returned = Number(l.returned_quantity ?? 0);
    return {
      id: l.id,
      lineNo: l.line_no,
      itemId: l.item_id,
      batchId: l.batch_id,
      name: l.name,
      unit: l.unit,
      batchNo: l.batch_no,
      expiryDate: l.expiry_date,
      quantity: l.quantity,
      unitCost: str(num(l.unit_cost)),
      lineTotal: str(num(l.line_total)),
      returnedQuantity: returned,
      returnableQuantity: Math.max(0, l.quantity - returned),
    };
  }

  private toReturnDTO(r: PurchaseReturnRow, lines: PurchaseReturnLineRow[]): PurchaseReturnDTO {
    return {
      id: r.id,
      returnNo: r.return_no,
      purchaseId: r.purchase_id,
      purchaseNo: r.purchase_no ?? 0,
      supplierId: r.supplier_id,
      supplierName: r.supplier_name ?? '',
      returnDate: r.return_date,
      reason: r.reason,
      total: str(num(r.total)),
      debtCredit: str(num(r.debt_credit)),
      refundAmount: str(num(r.refund_amount)),
      createdByName: r.created_by_name,
      createdAt: r.created_at.toISOString(),
      lines: lines
        .filter((l) => l.return_id === r.id)
        .map((l) => ({
          purchaseLineId: l.purchase_line_id,
          name: l.name,
          unit: l.unit,
          quantity: l.quantity,
          amount: str(num(l.amount)),
        })),
    };
  }

  private toExpenseDTO(r: ExpenseRow): ExpenseDTO {
    return {
      id: r.id,
      expenseDate: r.expense_date,
      category: r.category,
      description: r.description,
      amount: str(num(r.amount)),
      note: r.note,
      createdByName: r.created_by_name,
      createdAt: r.created_at.toISOString(),
    };
  }
}
