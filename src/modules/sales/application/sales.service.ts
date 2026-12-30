import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { Logger } from 'pino';
import { BadRequestError, ConflictError, NotFoundError } from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import { businessToday } from '../../../shared/time/business-date.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthPrincipal } from '../../authorization/authorization.types.js';
import type { ClientAccountService } from '../../client-accounts/application/client-account.service.js';
import type { EntryRow } from '../../client-accounts/domain/client-account.types.js';
import type { ClinicClientService } from '../../clinic-clients/application/clinic-client.service.js';
import { isSectionVisibleToClient } from '../../clinic-clients/domain/clinic-client.sections.js';
import type { ClinicClient } from '../../clinic-clients/domain/clinic-client.types.js';
import type { OrganizationRepository } from '../../organizations/infrastructure/organization.repository.js';
import {
  DISPENSE_SECTION,
  DocumentCounter,
  InventoryPermission,
  SalesAuditAction,
  SalesAuditEntity,
  type PaymentMethod,
  type ReceiptCurrency,
} from '../domain/sales.constants.js';
import type {
  ClientItemDTO,
  ReceiptDTO,
  ReceiptThemeDTO,
  ReceiptLineDTO,
  ReceiptLineRow,
  ReceiptRow,
  ReceiptSummaryDTO,
  ReturnDTO,
  ReturnLineRow,
  ReturnRow,
  ViewerItemDTO,
  ViewerReceiptDTO,
} from '../domain/sales.types.js';
import type { ReceiptLineInsert, SalesRepository } from '../infrastructure/sales.repository.js';
import { InventoryService, type Caps, type SalesActor } from './inventory.service.js';

export type SaleLineInput =
  | { manual?: false; itemId: string; batchId: string; quantity: number; unitPrice?: bigint }
  | { manual: true; name: string; unit?: string | null; quantity: number; unitPrice: bigint };

export interface CreateReceiptInput {
  requestId: string;
  /** The buyer (breeder / field / office customer); null = cash sale without an account. */
  clientId: string | null;
  /**
   * "بدون اسم" with a typed name: a customer who has no account here. Only
   * used when `clientId` is null; such a sale is paid in full (no debt
   * without an account).
   */
  customerName?: string | null;
  saleDate: string;
  lines: SaleLineInput[];
  paidAmount: bigint;
  dueDate?: string | null;
  note?: string | null;
}

export interface CreateReturnInput {
  requestId: string;
  returnDate: string;
  reason: string;
  lines: Array<{ lineId: string; quantity: number; restock: boolean }>;
}

const num = (v: string | number | null | undefined): bigint => {
  if (v === null || v === undefined) return 0n;
  const t = String(v);
  return BigInt(t.includes('.') ? t.slice(0, t.indexOf('.')) : t);
};
const str = (v: bigint): string => v.toString();

/** Thrown inside a transaction when a concurrent retry of the same request already committed. */
class ReplayedRequest extends Error {}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

/**
 * Sales receipts ("بيع جديد" / "الوصولات") and returns ("المرتجعات").
 *
 * One receipt = ONE transaction: the document number, every batch's stock
 * (row-locked, so two concurrent sales of the last units can't both pass), the
 * receipt + its snapshotted lines, the debt (one ledger CHARGE on the buyer's
 * account) and — in a clinic, for a breeder / field — one dispensing record
 * per medicine line ("تم الصرف — الإعطاء غير مؤكد"). Nothing is partially
 * saved. A retried submit (same `requestId`) returns the receipt it created.
 *
 * Cost (`unit_cost`) is snapshotted on every line but only ever returned to
 * callers holding `inventory.cost.read`, and never in the client's view.
 */
export class SalesService {
  private readonly log: Logger;

  constructor(
    private readonly db: Knex,
    private readonly repo: SalesRepository,
    private readonly inventory: InventoryService,
    private readonly accounts: ClientAccountService,
    private readonly clients: ClinicClientService,
    private readonly organizations: OrganizationRepository,
    private readonly audit: AuditService,
    /** Slice C "إعدادات الوصل": the seller's paper theme, shown to the client too. */
    private readonly receiptTheme: (organizationId: string) => Promise<ReceiptThemeDTO>,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'sales-service' });
  }

  // =====================================================================
  // receipts
  // =====================================================================

  async createReceipt(
    organizationId: string,
    input: CreateReceiptInput,
    actor: SalesActor,
  ): Promise<{ receipt: ReceiptDTO; created: boolean }> {
    const prior = await this.repo.findReceiptByRequestId(organizationId, input.requestId);
    if (prior) return { receipt: await this.replayReceipt(prior, input, actor), created: false };

    this.assertSaleDate(input.saleDate);
    const org = await this.organizations.findById(organizationId);
    if (!org) throw new NotFoundError('Organization not found');
    const author = await this.authorName(actor);
    const buyer = await this.buyer(organizationId, input);
    const currency = (await this.receiptTheme(organizationId)).currency;

    const receiptId = randomUUID();
    let ledger: { entry: EntryRow; client: ClinicClient } | null = null;
    try {
      ledger = await this.db.transaction(async (tx) => {
        // Serialize retries of the same submit before any stock check: the
        // second one then finds the first one's receipt instead of failing on
        // the stock the first one just took.
        await this.lockRequest(tx, organizationId, input.requestId);
        const raced = await this.repo.findReceiptByRequestId(organizationId, input.requestId, tx);
        if (raced) throw new ReplayedRequest();
        return this.issueInTx(tx, {
          organizationId,
          org,
          receiptId,
          input,
          client: buyer.client,
          customerName: buyer.customerName,
          actor,
          author,
          currency,
          replacesReceiptId: null,
        });
      });
    } catch (err) {
      if (isUniqueViolation(err) || err instanceof ReplayedRequest) {
        const again = await this.repo.findReceiptByRequestId(organizationId, input.requestId);
        if (again)
          return { receipt: await this.replayReceipt(again, input, actor), created: false };
      }
      throw err;
    }
    if (ledger) await this.accounts.publishSourcedEntry(ledger.client, ledger.entry);
    return {
      receipt: await this.getReceipt(organizationId, receiptId, actor.principal),
      created: true,
    };
  }

  /**
   * "حذف الوصل". A receipt is financial history, so it is never removed: it is
   * VOIDED once, in one transaction —
   *  - every un-returned stock quantity goes back to its batch (movement
   *    SALE_VOID; a batch deleted since is skipped — nothing to put it in);
   *  - the clinic dispensing records show the quantity as returned;
   *  - the receipt's outstanding debt (its charge minus what returns already
   *    credited) is credited by a sourced ledger ADJUSTMENT, capped at the
   *    account balance, exactly like a return;
   *  - the rest of the value still on the receipt was paid and is a refund.
   * A voided receipt takes no return, edit or second void.
   */
  async voidReceipt(
    organizationId: string,
    receiptId: string,
    input: { reason: string },
    actor: SalesActor,
  ): Promise<ReceiptDTO> {
    const author = await this.authorName(actor);
    const ledger = await this.db.transaction(async (tx) => {
      if (!(await this.repo.lockReceipt(organizationId, receiptId, tx))) {
        throw new NotFoundError('Receipt not found');
      }
      const receipt = (await this.repo.findReceipt(organizationId, receiptId, tx))!;
      if (receipt.voided_at) throw this.alreadyVoided();
      const value = num(receipt.total) - num(receipt.returned_total ?? 0);
      const result = await this.voidInTx(tx, receipt, input.reason, actor, author, (credit) =>
        value > credit ? value - credit : 0n,
      );
      await this.audit.record(
        {
          action: SalesAuditAction.RECEIPT_VOIDED,
          entityType: SalesAuditEntity.RECEIPT,
          entityId: receiptId,
          actorUserId: actor.principal.userId,
          metadata: {
            organizationId,
            receiptNo: receipt.receipt_no,
            clientId: receipt.client_id,
            total: str(num(receipt.total)),
            debtCredit: str(result.credit),
            refund: str(result.refund),
            restockedLines: result.restockedLines,
          },
          context: actor.context,
        },
        tx,
      );
      return result.posted;
    });
    if (ledger) await this.accounts.publishSourcedEntry(ledger.client, ledger.entry);
    return this.getReceipt(organizationId, receiptId, actor.principal);
  }

  /**
   * "تعديل الوصل". Receipt rows are immutable, so a correction is: void the
   * original and issue the corrected receipt, in ONE transaction (both or
   * neither). The original's stock comes back first, so the corrected one can
   * sell the same units; its debt is posted before the original's debt is
   * credited, so payments already received stay on the account and settle the
   * corrected debt instead of becoming a refund. The corrected receipt gets a
   * new number and points at the original (`replaces`); the original keeps
   * its number, marked as corrected. A receipt with returns cannot be
   * corrected (its returns would point at a voided receipt) — void it instead.
   */
  async reissueReceipt(
    organizationId: string,
    receiptId: string,
    input: CreateReceiptInput & { reason: string },
    actor: SalesActor,
  ): Promise<{ receipt: ReceiptDTO; created: boolean }> {
    const prior = await this.repo.findReceiptByRequestId(organizationId, input.requestId);
    if (prior) {
      if (prior.replaces_receipt_id !== receiptId) throw this.reused();
      return { receipt: await this.replayReceipt(prior, input, actor), created: false };
    }
    this.assertSaleDate(input.saleDate);
    const org = await this.organizations.findById(organizationId);
    if (!org) throw new NotFoundError('Organization not found');
    const author = await this.authorName(actor);
    const buyer = await this.buyer(organizationId, input);

    const newId = randomUUID();
    const posted: Array<{ entry: EntryRow; client: ClinicClient }> = [];
    try {
      await this.db.transaction(async (tx) => {
        await this.lockRequest(tx, organizationId, input.requestId);
        if (await this.repo.findReceiptByRequestId(organizationId, input.requestId, tx)) {
          throw new ReplayedRequest();
        }
        if (!(await this.repo.lockReceipt(organizationId, receiptId, tx))) {
          throw new NotFoundError('Receipt not found');
        }
        const original = (await this.repo.findReceipt(organizationId, receiptId, tx))!;
        if (original.voided_at) throw this.alreadyVoided();
        if (num(original.returned_total ?? 0) > 0n) {
          throw new ConflictError('This receipt has returns — it cannot be corrected', {
            code: ErrorCode.SALE_RECEIPT_HAS_RETURNS,
          });
        }
        // Lock every batch either receipt touches, in one stable order, before
        // anything moves (a concurrent sale locks the same way → no deadlock).
        const oldLines = await this.repo.listLines([receiptId], tx);
        const batchIds = new Set<string>();
        for (const l of oldLines) if (l.batch_id) batchIds.add(l.batch_id);
        for (const l of input.lines) if (!l.manual) batchIds.add(l.batchId);
        for (const id of [...batchIds].sort()) await this.repo.lockBatch(organizationId, id, tx);

        const restocked = await this.restockInTx(tx, original, oldLines, actor, author);
        const charge = await this.issueInTx(tx, {
          organizationId,
          org,
          receiptId: newId,
          input,
          client: buyer.client,
          customerName: buyer.customerName,
          actor,
          author,
          // A correction keeps the original's currency.
          currency: original.currency,
          replacesReceiptId: receiptId,
        });
        if (charge) posted.push(charge);
        const oldPaid = num(original.paid_amount);
        const credit = await this.creditInTx(tx, original, author, actor, input.reason);
        if (credit.posted) posted.push(credit.posted);
        const outstanding = num(original.debt_amount);
        const refund =
          (oldPaid > input.paidAmount ? oldPaid - input.paidAmount : 0n) +
          (outstanding > credit.amount ? outstanding - credit.amount : 0n);
        await this.repo.markVoided(
          receiptId,
          {
            byUserId: actor.principal.userId,
            byName: author,
            reason: input.reason.trim(),
            credit: credit.amount,
            refund,
            ledgerEntryId: credit.posted?.entry.id ?? null,
          },
          tx,
        );
        await this.audit.record(
          {
            action: SalesAuditAction.RECEIPT_REISSUED,
            entityType: SalesAuditEntity.RECEIPT,
            entityId: receiptId,
            actorUserId: actor.principal.userId,
            metadata: {
              organizationId,
              receiptNo: original.receipt_no,
              replacedByReceiptId: newId,
              oldTotal: str(num(original.total)),
              debtCredit: str(credit.amount),
              refund: str(refund),
              restockedLines: restocked,
            },
            context: actor.context,
          },
          tx,
        );
      });
    } catch (err) {
      if (isUniqueViolation(err) || err instanceof ReplayedRequest) {
        const again = await this.repo.findReceiptByRequestId(organizationId, input.requestId);
        if (again && again.replaces_receipt_id === receiptId) {
          return { receipt: await this.replayReceipt(again, input, actor), created: false };
        }
        if (again) throw this.reused();
      }
      throw err;
    }
    for (const p of posted) await this.accounts.publishSourcedEntry(p.client, p.entry);
    return {
      receipt: await this.getReceipt(organizationId, newId, actor.principal),
      created: true,
    };
  }

  /**
   * One receipt's rows, stock, debt and dispensing records inside the caller's
   * transaction (request lock already held). Returns the posted debt, if any.
   */
  private async issueInTx(
    tx: Knex.Transaction,
    ctx: {
      organizationId: string;
      org: { type: string };
      receiptId: string;
      input: CreateReceiptInput;
      client: ClinicClient | null;
      customerName: string | null;
      actor: SalesActor;
      author: string;
      currency: ReceiptCurrency;
      replacesReceiptId: string | null;
    },
  ): Promise<{ entry: EntryRow; client: ClinicClient } | null> {
    const today = businessToday();
    let client = ctx.client;
    if (client) {
      await tx('clinic_clients')
        .where({ id: client.id, organization_id: ctx.organizationId })
        .forShare();
      client = await this.clients.findInClinic(ctx.organizationId, client.id);
      this.assertOpenRelationship(client);
    }

    // --- stock lines: lock each batch (stable order → no deadlocks) --------
    const lines: ReceiptLineInsert[] = [];
    const stockOps: Array<{
      batchId: string;
      itemId: string;
      qty: number;
      name: string;
      batchNo: string | null;
    }> = [];
    const left = new Map<string, number>();
    const stockInputs = ctx.input.lines
      .map((l, i) => ({ l, i }))
      .filter(
        (x): x is { l: Extract<SaleLineInput, { itemId: string }>; i: number } => !x.l.manual,
      );
    const order = [...new Set(stockInputs.map((x) => x.l.batchId))].sort();
    const batches = new Map<string, Awaited<ReturnType<SalesRepository['lockBatch']>>>();
    for (const id of order) batches.set(id, await this.repo.lockBatch(ctx.organizationId, id, tx));
    const items = new Map<string, Awaited<ReturnType<SalesRepository['lockItem']>>>();

    for (const [index, l] of ctx.input.lines.entries()) {
      if (l.manual) {
        lines.push({
          lineNo: index + 1,
          manual: true,
          itemId: null,
          batchId: null,
          name: l.name.trim(),
          unit: l.unit?.trim() || null,
          itemType: null,
          batchNo: null,
          expiryDate: null,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          unitCost: null,
        });
        continue;
      }
      const batch = batches.get(l.batchId) ?? null;
      if (!batch || batch.item_id !== l.itemId) {
        throw new ConflictError('This batch is no longer in stock', {
          code: ErrorCode.INVENTORY_INSUFFICIENT_STOCK,
          details: [{ path: `lines.${index}`, message: '0', rule: 'stock' }],
        });
      }
      if (!items.has(l.itemId))
        items.set(l.itemId, await this.repo.lockItem(ctx.organizationId, l.itemId, tx));
      const item = items.get(l.itemId);
      if (!item) throw new NotFoundError('Item not found');
      if (item.archived_at) {
        throw new ConflictError('The item is archived — restore it first', {
          code: ErrorCode.INVENTORY_ITEM_ARCHIVED,
          details: [{ path: `lines.${index}`, message: item.name, rule: 'archived' }],
        });
      }
      if (batch.expiry_date && batch.expiry_date < today) {
        throw new ConflictError('This batch is expired', {
          code: ErrorCode.INVENTORY_BATCH_EXPIRED,
          details: [{ path: `lines.${index}`, message: batch.expiry_date, rule: 'expiry' }],
        });
      }
      const available = left.get(batch.id) ?? batch.quantity;
      if (l.quantity > available) {
        throw new ConflictError('Not enough stock in this batch', {
          code: ErrorCode.INVENTORY_INSUFFICIENT_STOCK,
          details: [{ path: `lines.${index}`, message: String(available), rule: 'stock' }],
        });
      }
      left.set(batch.id, available - l.quantity);
      lines.push({
        lineNo: index + 1,
        manual: false,
        itemId: item.id,
        batchId: batch.id,
        name: item.name,
        unit: item.unit,
        itemType: item.item_type,
        batchNo: batch.batch_no,
        expiryDate: batch.expiry_date,
        quantity: l.quantity,
        unitPrice: l.unitPrice ?? num(item.sale_price),
        unitCost: item.purchase_price === null ? null : num(item.purchase_price),
      });
      stockOps.push({
        batchId: batch.id,
        itemId: item.id,
        qty: l.quantity,
        name: item.name,
        batchNo: batch.batch_no,
      });
    }

    // --- totals + payment ------------------------------------------------------
    const total = lines.reduce((s, l) => s + l.unitPrice * BigInt(l.quantity), 0n);
    const paid = ctx.input.paidAmount;
    if (paid < 0n || paid > total) {
      throw new BadRequestError('The paid amount must be between 0 and the total', {
        code: ErrorCode.SALE_PAID_INVALID,
        details: [{ path: 'paidAmount', message: str(total), rule: 'range' }],
      });
    }
    const debt = total - paid;
    if (debt > 0n && !client) {
      throw new BadRequestError('A debt needs a named client', {
        code: ErrorCode.SALE_DEBT_NEEDS_CLIENT,
      });
    }
    const dueDate = debt > 0n ? (ctx.input.dueDate ?? null) : null;
    if (dueDate && dueDate < ctx.input.saleDate) {
      throw new BadRequestError('The due date cannot be before the sale date', {
        details: [{ path: 'dueDate', message: 'before saleDate', rule: 'minSaleDate' }],
      });
    }
    const method: PaymentMethod = debt === 0n ? 'CASH' : paid === 0n ? 'CREDIT' : 'PARTIAL';

    const receiptNo = await this.repo.nextNumber(ctx.organizationId, DocumentCounter.RECEIPT, tx);

    // --- the debt: one CHARGE on the buyer's account -----------------------------
    let posted: { entry: EntryRow; client: ClinicClient } | null = null;
    if (debt > 0n && client) {
      posted = await this.accounts.postSourcedInTx(
        tx,
        ctx.organizationId,
        client.id,
        {
          type: 'CHARGE',
          amount: debt,
          entryDate: ctx.input.saleDate,
          dueDate,
          description: `وصل #${receiptNo}`,
          requestId: randomUUID(),
          source: { type: 'SALE', id: ctx.receiptId },
        },
        { actorUserId: ctx.actor.principal.userId, context: ctx.actor.context },
        ctx.author,
      );
    }

    await this.repo.insertReceipt(
      {
        id: ctx.receiptId,
        organizationId: ctx.organizationId,
        receiptNo,
        clientId: client?.id ?? null,
        customerName: ctx.customerName,
        saleDate: ctx.input.saleDate,
        total,
        paidAmount: paid,
        paymentMethod: method,
        dueDate,
        note: ctx.input.note?.trim() || null,
        ledgerEntryId: posted?.entry.id ?? null,
        requestId: ctx.input.requestId,
        createdByUserId: ctx.actor.principal.userId,
        createdByName: ctx.author,
        currency: ctx.currency,
        replacesReceiptId: ctx.replacesReceiptId,
      },
      tx,
    );
    const inserted = await this.repo.insertLines(ctx.organizationId, ctx.receiptId, lines, tx);

    // --- stock out ---------------------------------------------------------------------
    const balance = new Map<string, number>();
    for (const op of stockOps) {
      const before = balance.get(op.batchId) ?? batches.get(op.batchId)!.quantity;
      const after = before - op.qty;
      balance.set(op.batchId, after);
      await this.repo.setBatchQuantity(op.batchId, after, tx);
      await this.repo.insertMovement(
        {
          organizationId: ctx.organizationId,
          itemId: op.itemId,
          batchId: op.batchId,
          itemName: op.name,
          batchNo: op.batchNo,
          kind: 'SALE',
          quantityDelta: -op.qty,
          balanceAfter: after,
          receiptId: ctx.receiptId,
          createdByUserId: ctx.actor.principal.userId,
          createdByName: ctx.author,
        },
        tx,
      );
    }

    // --- clinic dispensing records (breeder / field only) -------------------------
    if (
      ctx.org.type === 'CLINIC' &&
      client &&
      (client.kind === 'BREEDER' || client.kind === 'FIELD')
    ) {
      const sections = await this.clients.sectionsFor(client);
      for (const line of inserted) {
        const section = line.item_type ? DISPENSE_SECTION[line.item_type] : undefined;
        if (!section || line.is_manual) continue;
        await this.repo.insertDispenseRecord(
          {
            organizationId: ctx.organizationId,
            clinicClientId: client.id,
            section,
            title: line.name,
            recordDate: ctx.input.saleDate,
            batchNo: line.batch_no,
            quantity: line.quantity,
            receiptLineId: line.id,
            shared: isSectionVisibleToClient(client.kind, sections, section),
            createdByUserId: ctx.actor.principal.userId,
            createdByName: ctx.author,
          },
          tx,
        );
      }
    }

    await this.audit.record(
      {
        action: SalesAuditAction.RECEIPT_CREATED,
        entityType: SalesAuditEntity.RECEIPT,
        entityId: ctx.receiptId,
        actorUserId: ctx.actor.principal.userId,
        metadata: {
          organizationId: ctx.organizationId,
          receiptNo,
          clientId: client?.id ?? null,
          total: str(total),
          paid: str(paid),
          debt: str(debt),
          lines: lines.length,
          currency: ctx.currency,
          ...(ctx.customerName && !client ? { unnamedCustomer: true } : {}),
          ...(ctx.replacesReceiptId ? { replacesReceiptId: ctx.replacesReceiptId } : {}),
        },
        context: ctx.actor.context,
      },
      tx,
    );
    return posted;
  }

  /** Void bookkeeping shared by "حذف" (refund = what was paid on the value left). */
  private async voidInTx(
    tx: Knex.Transaction,
    receipt: ReceiptRow,
    reason: string,
    actor: SalesActor,
    author: string,
    refundFor: (credit: bigint) => bigint,
  ): Promise<{
    posted: { entry: EntryRow; client: ClinicClient } | null;
    credit: bigint;
    refund: bigint;
    restockedLines: number;
  }> {
    const lines = await this.repo.listLines([receipt.id], tx);
    const restockedLines = await this.restockInTx(tx, receipt, lines, actor, author);
    const credit = await this.creditInTx(tx, receipt, author, actor, reason);
    const refund = refundFor(credit.amount);
    await this.repo.markVoided(
      receipt.id,
      {
        byUserId: actor.principal.userId,
        byName: author,
        reason: reason.trim(),
        credit: credit.amount,
        refund,
        ledgerEntryId: credit.posted?.entry.id ?? null,
      },
      tx,
    );
    return { posted: credit.posted, credit: credit.amount, refund, restockedLines };
  }

  /**
   * Put every un-returned stock quantity of a voided receipt back on its batch
   * (sorted → stable lock order) and mark its dispensing records returned.
   * Returns how many lines went back to stock.
   */
  private async restockInTx(
    tx: Knex.Transaction,
    receipt: ReceiptRow,
    lines: ReceiptLineRow[],
    actor: SalesActor,
    author: string,
  ): Promise<number> {
    const open = lines
      .map((l) => ({ l, qty: l.quantity - Number(l.returned_quantity ?? 0) }))
      .filter((x) => !x.l.is_manual && x.qty > 0)
      .sort((a, b) => (a.l.batch_id ?? '').localeCompare(b.l.batch_id ?? ''));
    let restocked = 0;
    for (const { l, qty } of open) {
      // The dispensing record shows the quantity as returned (never deleted).
      await this.repo.addDispenseReturn(l.id, qty, actor.principal.userId, tx);
      const batch =
        l.batch_id && l.item_id
          ? await this.repo.lockBatch(receipt.organization_id, l.batch_id, tx)
          : null;
      if (!batch || !l.item_id) continue;
      const after = batch.quantity + qty;
      await this.repo.setBatchQuantity(batch.id, after, tx);
      await this.repo.insertMovement(
        {
          organizationId: receipt.organization_id,
          itemId: l.item_id,
          batchId: batch.id,
          itemName: l.name,
          batchNo: batch.batch_no,
          kind: 'SALE_VOID',
          quantityDelta: qty,
          balanceAfter: after,
          receiptId: receipt.id,
          createdByUserId: actor.principal.userId,
          createdByName: author,
        },
        tx,
      );
      restocked += 1;
    }
    return restocked;
  }

  /**
   * Credit what is still owed on a voided receipt: its charge minus what its
   * returns already credited, capped at the account balance (never a negative
   * balance — the excess was paid and is a refund).
   */
  private async creditInTx(
    tx: Knex.Transaction,
    receipt: ReceiptRow,
    author: string,
    actor: SalesActor,
    reason: string,
  ): Promise<{ amount: bigint; posted: { entry: EntryRow; client: ClinicClient } | null }> {
    if (!receipt.client_id || !receipt.ledger_entry_id) return { amount: 0n, posted: null };
    const returns = await this.repo.listReturns(receipt.organization_id, {
      receiptIds: [receipt.id],
      page: 1,
      pageSize: 100,
    });
    const credited = returns.items.reduce((a, r) => a + num(r.debt_credit), 0n);
    const debt = num(receipt.debt_amount);
    const outstanding = debt > credited ? debt - credited : 0n;
    if (outstanding === 0n) return { amount: 0n, posted: null };
    const balance = await this.accounts.balanceInTx(tx, receipt.organization_id, receipt.client_id);
    const amount = outstanding < balance ? outstanding : balance;
    if (amount === 0n) return { amount: 0n, posted: null };
    const posted = await this.accounts.postSourcedInTx(
      tx,
      receipt.organization_id,
      receipt.client_id,
      {
        type: 'ADJUSTMENT',
        amount,
        entryDate: businessToday(),
        description: `إلغاء وصل #${receipt.receipt_no}`,
        internalNote: reason.trim(),
        requestId: randomUUID(),
        source: { type: 'SALE_VOID', id: receipt.id },
      },
      { actorUserId: actor.principal.userId, context: actor.context },
      author,
    );
    return { amount, posted };
  }

  async listReceipts(
    organizationId: string,
    filter: Parameters<SalesRepository['listReceipts']>[1],
  ): Promise<{ items: ReceiptSummaryDTO[]; total: number }> {
    if (filter.clientId) await this.clients.findInClinic(organizationId, filter.clientId);
    const { items, total } = await this.repo.listReceipts(organizationId, filter);
    const remaining = await this.accounts.remainingOfCharges(
      items.map((r) => r.ledger_entry_id).filter((x): x is string => !!x),
    );
    return { items: items.map((r) => this.toSummary(r, remaining)), total };
  }

  async getReceipt(
    organizationId: string,
    receiptId: string,
    principal: AuthPrincipal,
  ): Promise<ReceiptDTO> {
    const caps = await this.inventory.caps(principal, organizationId);
    const r = await this.repo.findReceipt(organizationId, receiptId);
    if (!r) throw new NotFoundError('Receipt not found');
    return this.buildReceipt(r, caps);
  }

  /** "المواد" of one client: every stock line sold to them, newest first. */
  async clientItems(
    organizationId: string,
    clientId: string,
    principal: AuthPrincipal,
    page: number,
    pageSize: number,
  ): Promise<{ items: ClientItemDTO[]; total: number }> {
    await this.clients.findInClinic(organizationId, clientId);
    const caps = await this.inventory.caps(principal, organizationId);
    const showCost = InventoryService.has(caps, InventoryPermission.COST);
    const { items, total } = await this.repo.listClientLines(
      organizationId,
      clientId,
      page,
      pageSize,
    );
    return {
      items: items.map((l) => ({
        receiptId: l.receipt_id,
        receiptNo: l.receipt_no,
        saleDate: l.sale_date,
        lineId: l.id,
        name: l.name,
        unit: l.unit,
        quantity: l.quantity,
        returnedQuantity: Number(l.returned_quantity ?? 0),
        unitPrice: str(num(l.unit_price)),
        lineTotal: str(num(l.line_total)),
        unitCost: showCost && l.unit_cost !== null ? str(num(l.unit_cost)) : null,
      })),
      total,
    };
  }

  // =====================================================================
  // returns
  // =====================================================================

  async createReturn(
    organizationId: string,
    receiptId: string,
    input: CreateReturnInput,
    actor: SalesActor,
  ): Promise<{ receipt: ReceiptDTO; created: boolean }> {
    const prior = await this.repo.findReturnByRequestId(organizationId, input.requestId);
    if (prior) {
      if (prior.receipt_id !== receiptId) throw this.reused();
      return {
        receipt: await this.getReceipt(organizationId, receiptId, actor.principal),
        created: false,
      };
    }
    const today = businessToday();
    const author =
      (await this.clients.userDisplayName(actor.principal.userId)) ?? actor.principal.userId;
    const returnId = randomUUID();
    let ledger: { entry: EntryRow; client: ClinicClient } | null = null;
    try {
      ledger = await this.db.transaction(async (tx) => {
        await this.lockRequest(tx, organizationId, input.requestId);
        if (await this.repo.findReturnByRequestId(organizationId, input.requestId, tx)) {
          throw new ReplayedRequest();
        }
        if (!(await this.repo.lockReceipt(organizationId, receiptId, tx))) {
          throw new NotFoundError('Receipt not found');
        }
        const receipt = (await this.repo.findReceipt(organizationId, receiptId, tx))!;
        if (receipt.voided_at) throw this.alreadyVoided();
        if (input.returnDate > today || input.returnDate < receipt.sale_date) {
          throw new BadRequestError('The return date must be between the sale date and today', {
            details: [{ path: 'returnDate', message: receipt.sale_date, rule: 'range' }],
          });
        }
        const lines = await this.repo.listLines([receiptId], tx);
        const byId = new Map(lines.map((l) => [l.id, l]));
        const seen = new Set<string>();
        const picked: Array<{ line: ReceiptLineRow; qty: number; restock: boolean }> = [];
        for (const [i, x] of input.lines.entries()) {
          if (x.quantity === 0) continue;
          const line = byId.get(x.lineId);
          if (!line || seen.has(x.lineId)) {
            throw new BadRequestError('Unknown or repeated line', {
              details: [{ path: `lines.${i}.lineId`, message: 'invalid', rule: 'line' }],
            });
          }
          seen.add(x.lineId);
          const returnable = line.is_manual
            ? 0
            : line.quantity - Number(line.returned_quantity ?? 0);
          if (x.quantity > returnable) {
            throw new ConflictError('More than what is still returnable on this line', {
              code: ErrorCode.SALE_RETURN_EXCEEDS,
              details: [{ path: `lines.${i}.quantity`, message: String(returnable), rule: 'max' }],
            });
          }
          picked.push({ line, qty: x.quantity, restock: x.restock });
        }
        if (picked.length === 0) {
          throw new BadRequestError('Choose a quantity to return', {
            details: [{ path: 'lines', message: 'empty', rule: 'min' }],
          });
        }

        // --- restock valid stock (never a deleted item / batch, never an expired one) ----
        const restocked = new Map<string, boolean>();
        for (const p of [...picked].sort((a, b) =>
          (a.line.batch_id ?? '').localeCompare(b.line.batch_id ?? ''),
        )) {
          if (!p.restock) {
            restocked.set(p.line.id, false);
            continue;
          }
          const batch = p.line.batch_id
            ? await this.repo.lockBatch(organizationId, p.line.batch_id, tx)
            : null;
          if (!batch || !p.line.item_id) {
            throw new ConflictError('This item no longer exists — it cannot go back to stock', {
              code: ErrorCode.INVENTORY_INSUFFICIENT_STOCK,
              details: [{ path: 'lines', message: p.line.id, rule: 'restock' }],
            });
          }
          if (batch.expiry_date && batch.expiry_date < today) {
            throw new ConflictError('An expired batch cannot go back to stock', {
              code: ErrorCode.INVENTORY_BATCH_EXPIRED,
              details: [{ path: 'lines', message: p.line.id, rule: 'restock' }],
            });
          }
          const after = batch.quantity + p.qty;
          await this.repo.setBatchQuantity(batch.id, after, tx);
          await this.repo.insertMovement(
            {
              organizationId,
              itemId: p.line.item_id,
              batchId: batch.id,
              itemName: p.line.name,
              batchNo: batch.batch_no,
              kind: 'SALE_RETURN',
              quantityDelta: p.qty,
              balanceAfter: after,
              receiptId,
              returnId,
              createdByUserId: actor.principal.userId,
              createdByName: author,
            },
            tx,
          );
          restocked.set(p.line.id, true);
        }

        // --- money: lower the receipt's open debt first, refund the rest ---------------
        const total = picked.reduce((s, p) => s + num(p.line.unit_price) * BigInt(p.qty), 0n);
        let credit = 0n;
        if (receipt.ledger_entry_id && receipt.client_id) {
          const open =
            (await this.accounts.remainingOfCharges([receipt.ledger_entry_id], tx)).get(
              receipt.ledger_entry_id,
            ) ?? 0n;
          credit = total < open ? total : open;
        }
        const returnNo = await this.repo.nextNumber(organizationId, DocumentCounter.RETURN, tx);
        let posted: { entry: EntryRow; client: ClinicClient } | null = null;
        if (credit > 0n && receipt.client_id) {
          posted = await this.accounts.postSourcedInTx(
            tx,
            organizationId,
            receipt.client_id,
            {
              type: 'ADJUSTMENT',
              amount: credit,
              entryDate: input.returnDate,
              description: `مرتجع وصل #${receipt.receipt_no}`,
              internalNote: input.reason.trim(),
              requestId: randomUUID(),
              source: { type: 'SALE_RETURN', id: returnId },
            },
            { actorUserId: actor.principal.userId, context: actor.context },
            author,
          );
        }
        await this.repo.insertReturn(
          {
            id: returnId,
            organizationId,
            returnNo,
            receiptId,
            clientId: receipt.client_id,
            returnDate: input.returnDate,
            reason: input.reason.trim(),
            total,
            debtCredit: credit,
            refundAmount: total - credit,
            ledgerEntryId: posted?.entry.id ?? null,
            requestId: input.requestId,
            createdByUserId: actor.principal.userId,
            createdByName: author,
          },
          picked.map((p) => ({
            receiptLineId: p.line.id,
            quantity: p.qty,
            amount: num(p.line.unit_price) * BigInt(p.qty),
            restocked: restocked.get(p.line.id) ?? false,
          })),
          tx,
        );
        // The dispensing record of each line shows the returned part (never deleted).
        for (const p of picked) {
          await this.repo.addDispenseReturn(p.line.id, p.qty, actor.principal.userId, tx);
        }
        await this.audit.record(
          {
            action: SalesAuditAction.RETURN_CREATED,
            entityType: SalesAuditEntity.RETURN,
            entityId: returnId,
            actorUserId: actor.principal.userId,
            metadata: {
              organizationId,
              receiptId,
              returnNo,
              total: str(total),
              debtCredit: str(credit),
              refund: str(total - credit),
            },
            context: actor.context,
          },
          tx,
        );
        return posted;
      });
    } catch (err) {
      if (isUniqueViolation(err) || err instanceof ReplayedRequest) {
        const again = await this.repo.findReturnByRequestId(organizationId, input.requestId);
        if (again && again.receipt_id === receiptId) {
          return {
            receipt: await this.getReceipt(organizationId, receiptId, actor.principal),
            created: false,
          };
        }
        if (again) throw this.reused();
      }
      throw err;
    }
    if (ledger) await this.accounts.publishSourcedEntry(ledger.client, ledger.entry);
    return {
      receipt: await this.getReceipt(organizationId, receiptId, actor.principal),
      created: true,
    };
  }

  async listReturns(
    organizationId: string,
    filter: { search?: string; page: number; pageSize: number },
  ): Promise<{ items: ReturnDTO[]; total: number }> {
    const { items, total } = await this.repo.listReturns(organizationId, filter);
    const lines = await this.repo.listReturnLines(items.map((r) => r.id));
    return { items: items.map((r) => this.toReturnDTO(r, lines)), total };
  }

  // =====================================================================
  // client viewer (breeder / field owner / office customer)
  // =====================================================================

  async viewerReceipts(
    userId: string,
    relationId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: ViewerReceiptDTO[]; total: number; paper: ReceiptThemeDTO }> {
    const client = await this.viewerClient(userId, relationId, 'finreceipts');
    const paper = await this.receiptTheme(client.organizationId);
    const { items, total } = await this.repo.listReceipts(client.organizationId, {
      clientId: client.id,
      page,
      pageSize,
    });
    const visible = items.filter(
      (r) => !client.sharedHistoryFrom || r.created_at >= client.sharedHistoryFrom,
    );
    const lines = await this.repo.listLines(visible.map((r) => r.id));
    const remaining = await this.accounts.remainingOfCharges(
      visible.map((r) => r.ledger_entry_id).filter((x): x is string => !!x),
    );
    return {
      items: visible.map((r) => {
        const s = this.toSummary(r, remaining);
        return {
          id: s.id,
          receiptNo: s.receiptNo,
          saleDate: s.saleDate,
          total: s.total,
          paidAmount: s.paidAmount,
          debtAmount: s.debtAmount,
          remaining: s.remaining,
          returnedTotal: s.returnedTotal,
          paymentMethod: s.paymentMethod,
          dueDate: s.dueDate,
          customerName: s.customerName,
          currency: s.currency,
          voidedAt: s.voided?.at ?? null,
          lines: lines
            .filter((l) => l.receipt_id === r.id)
            .map((l) => ({
              name: l.name,
              unit: l.unit,
              quantity: l.quantity,
              returnedQuantity: Number(l.returned_quantity ?? 0),
              unitPrice: str(num(l.unit_price)),
              lineTotal: str(num(l.line_total)),
            })),
        };
      }),
      total,
      paper,
    };
  }

  // =====================================================================
  // helpers
  // =====================================================================

  /**
   * "المواد" in the client's own view of one relationship: every material line
   * of their receipts (newest first, manual lines excluded), with what was
   * returned. Needs the `finitems` section shared; hides receipts from before
   * a re-link (`sharedHistoryFrom`) and never exposes the seller's cost.
   */
  async viewerItems(
    userId: string,
    relationId: string,
    q: { page: number; pageSize: number; from?: string; to?: string },
  ): Promise<{ items: ViewerItemDTO[]; total: number }> {
    const client = await this.viewerClient(userId, relationId, 'finitems');
    const { items, total } = await this.repo.listClientLines(
      client.organizationId,
      client.id,
      q.page,
      q.pageSize,
      { since: client.sharedHistoryFrom, from: q.from, to: q.to },
    );
    return {
      items: items.map((l) => ({
        receiptId: l.receipt_id,
        receiptNo: l.receipt_no,
        saleDate: l.sale_date,
        lineId: l.id,
        name: l.name,
        unit: l.unit,
        quantity: l.quantity,
        returnedQuantity: Number(l.returned_quantity ?? 0),
        unitPrice: str(num(l.unit_price)),
        lineTotal: str(num(l.line_total)),
      })),
      total,
    };
  }

  private async viewerClient(
    userId: string,
    relationId: string,
    section: string,
  ): Promise<ClinicClient> {
    const { client, sections } = await this.clients.viewerAccess(userId, relationId);
    if (!sections.some((s) => s.key === section)) throw new NotFoundError('Section not shared');
    return client;
  }

  /** New receipts / sales only for an open relationship (not archived, not left / declined). */
  private assertOpenRelationship(c: ClinicClient): void {
    if (
      c.archivedAt ||
      c.linkStatus === 'LEFT' ||
      c.linkStatus === 'DECLINED' ||
      (c.kind === 'FIELD' && !c.firstLinkedAt)
    ) {
      throw new ConflictError('This client is archived or left — restore them first', {
        code: ErrorCode.CLIENT_ACCOUNT_CLOSED,
      });
    }
  }

  private async displayName(organizationId: string, client: ClinicClient): Promise<string> {
    if (client.kind !== 'FIELD') return client.displayName;
    try {
      return (await this.clients.get(organizationId, client.id)).displayName;
    } catch {
      return client.displayName;
    }
  }

  private assertSaleDate(saleDate: string): void {
    if (saleDate > businessToday()) {
      throw new BadRequestError('The sale date cannot be in the future', {
        details: [{ path: 'saleDate', message: 'future', rule: 'maxToday' }],
      });
    }
  }

  private async authorName(actor: SalesActor): Promise<string> {
    return (await this.clients.userDisplayName(actor.principal.userId)) ?? actor.principal.userId;
  }

  /** The buyer: a client of this organization, or a typed name ("بدون اسم"), or nobody. */
  private async buyer(
    organizationId: string,
    input: CreateReceiptInput,
  ): Promise<{ client: ClinicClient | null; customerName: string | null }> {
    if (input.clientId) {
      const client = await this.clients.findInClinic(organizationId, input.clientId);
      return { client, customerName: await this.displayName(organizationId, client) };
    }
    return { client: null, customerName: input.customerName?.trim() || null };
  }

  private alreadyVoided(): ConflictError {
    return new ConflictError('This receipt was deleted or corrected', {
      code: ErrorCode.SALE_RECEIPT_VOIDED,
    });
  }

  /** Transaction-scoped advisory lock on (organization, request id). */
  private async lockRequest(
    tx: Knex.Transaction,
    organizationId: string,
    requestId: string,
  ): Promise<void> {
    await tx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
      `sale:${organizationId}:${requestId}`,
    ]);
  }

  private reused(): ConflictError {
    return new ConflictError('This request id was already used for another operation', {
      code: ErrorCode.SALE_REQUEST_REUSED,
    });
  }

  private async replayReceipt(
    prior: ReceiptRow,
    input: CreateReceiptInput,
    actor: SalesActor,
  ): Promise<ReceiptDTO> {
    if ((prior.client_id ?? null) !== (input.clientId ?? null)) throw this.reused();
    return this.getReceipt(prior.organization_id, prior.id, actor.principal);
  }

  private async buildReceipt(r: ReceiptRow, caps: Caps): Promise<ReceiptDTO> {
    const showCost = InventoryService.has(caps, InventoryPermission.COST);
    const [lines, returns, remaining] = await Promise.all([
      this.repo.listLines([r.id]),
      this.repo.listReturns(r.organization_id, { receiptIds: [r.id], page: 1, pageSize: 100 }),
      this.accounts.remainingOfCharges(r.ledger_entry_id ? [r.ledger_entry_id] : []),
    ]);
    const returnLines = await this.repo.listReturnLines(returns.items.map((x) => x.id));
    return {
      ...this.toSummary(r, remaining),
      note: r.note,
      lines: lines.map((l) => this.toLineDTO(l, showCost)),
      returns: returns.items.map((x) => this.toReturnDTO(x, returnLines)),
    };
  }

  private toSummary(r: ReceiptRow, remaining: Map<string, bigint>): ReceiptSummaryDTO {
    return {
      id: r.id,
      receiptNo: r.receipt_no,
      clientId: r.client_id,
      customerName: r.customer_name,
      saleDate: r.sale_date,
      total: str(num(r.total)),
      paidAmount: str(num(r.paid_amount)),
      debtAmount: str(num(r.debt_amount)),
      // A voided receipt owes nothing (its debt was credited or refunded).
      remaining: str(
        r.ledger_entry_id && !r.voided_at ? (remaining.get(r.ledger_entry_id) ?? 0n) : 0n,
      ),
      returnedTotal: str(num(r.returned_total ?? 0)),
      paymentMethod: r.payment_method,
      dueDate: r.due_date,
      createdByName: r.created_by_name,
      createdAt: r.created_at.toISOString(),
      currency: r.currency ?? 'IQD',
      voided: r.voided_at
        ? {
            at: r.voided_at.toISOString(),
            byName: r.voided_by_name ?? '',
            reason: r.void_reason ?? '',
            debtCredit: str(num(r.void_credit)),
            refund: str(num(r.void_refund)),
          }
        : null,
      replaces:
        r.replaces_receipt_id && r.replaces_receipt_no != null
          ? { id: r.replaces_receipt_id, receiptNo: Number(r.replaces_receipt_no) }
          : null,
      replacedBy:
        r.replaced_by_receipt_id && r.replaced_by_receipt_no != null
          ? { id: r.replaced_by_receipt_id, receiptNo: Number(r.replaced_by_receipt_no) }
          : null,
    };
  }

  private toLineDTO(l: ReceiptLineRow, showCost: boolean): ReceiptLineDTO {
    const returned = Number(l.returned_quantity ?? 0);
    return {
      id: l.id,
      lineNo: l.line_no,
      manual: l.is_manual,
      itemId: l.item_id,
      batchId: l.batch_id,
      name: l.name,
      unit: l.unit,
      itemType: l.item_type,
      batchNo: l.batch_no,
      expiryDate: l.expiry_date,
      quantity: l.quantity,
      unitPrice: str(num(l.unit_price)),
      unitCost: showCost && l.unit_cost !== null ? str(num(l.unit_cost)) : null,
      lineTotal: str(num(l.line_total)),
      returnedQuantity: returned,
      returnableQuantity: l.is_manual ? 0 : Math.max(0, l.quantity - returned),
    };
  }

  private toReturnDTO(r: ReturnRow, lines: ReturnLineRow[]): ReturnDTO {
    return {
      id: r.id,
      returnNo: r.return_no,
      receiptId: r.receipt_id,
      receiptNo: r.receipt_no ?? 0,
      customerName: r.customer_name ?? null,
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
          receiptLineId: l.receipt_line_id,
          name: l.name ?? '',
          unit: l.unit ?? null,
          quantity: l.quantity,
          amount: str(num(l.amount)),
          restocked: l.restocked,
        })),
    };
  }
}
