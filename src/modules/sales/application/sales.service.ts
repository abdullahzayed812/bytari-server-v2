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
  /** The buyer (breeder / field / office customer); null = cash sale without a name. */
  clientId: string | null;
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

    const today = businessToday();
    if (input.saleDate > today) {
      throw new BadRequestError('The sale date cannot be in the future', {
        details: [{ path: 'saleDate', message: 'future', rule: 'maxToday' }],
      });
    }
    const org = await this.organizations.findById(organizationId);
    if (!org) throw new NotFoundError('Organization not found');
    const author =
      (await this.clients.userDisplayName(actor.principal.userId)) ?? actor.principal.userId;

    let client: ClinicClient | null = null;
    let customerName: string | null = null;
    if (input.clientId) {
      client = await this.clients.findInClinic(organizationId, input.clientId);
      customerName = await this.displayName(organizationId, client);
    }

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
        if (client) {
          await tx('clinic_clients')
            .where({ id: client.id, organization_id: organizationId })
            .forShare();
          client = await this.clients.findInClinic(organizationId, client.id);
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
        const stockInputs = input.lines
          .map((l, i) => ({ l, i }))
          .filter(
            (x): x is { l: Extract<SaleLineInput, { itemId: string }>; i: number } => !x.l.manual,
          );
        const order = [...new Set(stockInputs.map((x) => x.l.batchId))].sort();
        const batches = new Map<string, Awaited<ReturnType<SalesRepository['lockBatch']>>>();
        for (const id of order) batches.set(id, await this.repo.lockBatch(organizationId, id, tx));
        const items = new Map<string, Awaited<ReturnType<SalesRepository['lockItem']>>>();

        for (const [index, l] of input.lines.entries()) {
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
            items.set(l.itemId, await this.repo.lockItem(organizationId, l.itemId, tx));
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
        const paid = input.paidAmount;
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
        const dueDate = debt > 0n ? (input.dueDate ?? null) : null;
        if (dueDate && dueDate < input.saleDate) {
          throw new BadRequestError('The due date cannot be before the sale date', {
            details: [{ path: 'dueDate', message: 'before saleDate', rule: 'minSaleDate' }],
          });
        }
        const method: PaymentMethod = debt === 0n ? 'CASH' : paid === 0n ? 'CREDIT' : 'PARTIAL';

        const receiptNo = await this.repo.nextNumber(organizationId, DocumentCounter.RECEIPT, tx);

        // --- the debt: one CHARGE on the buyer's account -----------------------------
        let posted: { entry: EntryRow; client: ClinicClient } | null = null;
        if (debt > 0n && client) {
          posted = await this.accounts.postSourcedInTx(
            tx,
            organizationId,
            client.id,
            {
              type: 'CHARGE',
              amount: debt,
              entryDate: input.saleDate,
              dueDate,
              description: `وصل #${receiptNo}`,
              requestId: randomUUID(),
              source: { type: 'SALE', id: receiptId },
            },
            { actorUserId: actor.principal.userId, context: actor.context },
            author,
          );
        }

        await this.repo.insertReceipt(
          {
            id: receiptId,
            organizationId,
            receiptNo,
            clientId: client?.id ?? null,
            customerName,
            saleDate: input.saleDate,
            total,
            paidAmount: paid,
            paymentMethod: method,
            dueDate,
            note: input.note?.trim() || null,
            ledgerEntryId: posted?.entry.id ?? null,
            requestId: input.requestId,
            createdByUserId: actor.principal.userId,
            createdByName: author,
          },
          tx,
        );
        const inserted = await this.repo.insertLines(organizationId, receiptId, lines, tx);

        // --- stock out ---------------------------------------------------------------------
        const balance = new Map<string, number>();
        for (const op of stockOps) {
          const before = balance.get(op.batchId) ?? batches.get(op.batchId)!.quantity;
          const after = before - op.qty;
          balance.set(op.batchId, after);
          await this.repo.setBatchQuantity(op.batchId, after, tx);
          await this.repo.insertMovement(
            {
              organizationId,
              itemId: op.itemId,
              batchId: op.batchId,
              itemName: op.name,
              batchNo: op.batchNo,
              kind: 'SALE',
              quantityDelta: -op.qty,
              balanceAfter: after,
              receiptId,
              createdByUserId: actor.principal.userId,
              createdByName: author,
            },
            tx,
          );
        }

        // --- clinic dispensing records (breeder / field only) -------------------------
        if (
          org.type === 'CLINIC' &&
          client &&
          (client.kind === 'BREEDER' || client.kind === 'FIELD')
        ) {
          const sections = await this.clients.sectionsFor(client);
          for (const line of inserted) {
            const section = line.item_type ? DISPENSE_SECTION[line.item_type] : undefined;
            if (!section || line.is_manual) continue;
            await this.repo.insertDispenseRecord(
              {
                organizationId,
                clinicClientId: client.id,
                section,
                title: line.name,
                recordDate: input.saleDate,
                batchNo: line.batch_no,
                quantity: line.quantity,
                receiptLineId: line.id,
                shared: isSectionVisibleToClient(client.kind, sections, section),
                createdByUserId: actor.principal.userId,
                createdByName: author,
              },
              tx,
            );
          }
        }

        await this.audit.record(
          {
            action: SalesAuditAction.RECEIPT_CREATED,
            entityType: SalesAuditEntity.RECEIPT,
            entityId: receiptId,
            actorUserId: actor.principal.userId,
            metadata: {
              organizationId,
              receiptNo,
              clientId: client?.id ?? null,
              total: str(total),
              paid: str(paid),
              debt: str(debt),
              lines: lines.length,
            },
            context: actor.context,
          },
          tx,
        );
        return posted;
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
      remaining: str(r.ledger_entry_id ? (remaining.get(r.ledger_entry_id) ?? 0n) : 0n),
      returnedTotal: str(num(r.returned_total ?? 0)),
      paymentMethod: r.payment_method,
      dueDate: r.due_date,
      createdByName: r.created_by_name,
      createdAt: r.created_at.toISOString(),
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
