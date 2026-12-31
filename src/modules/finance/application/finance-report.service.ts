import { businessToday } from '../../../shared/time/business-date.js';
import type { AuthPrincipal } from '../../authorization/authorization.types.js';
import { ClientAccountPermission } from '../../client-accounts/domain/client-account.constants.js';
import { addDays, InventoryService } from '../../sales/application/inventory.service.js';
import { InventoryPermission, SalePermission } from '../../sales/domain/sales.constants.js';
import type { OfficeEntryDTO } from '../../org-tools/domain/org-tools.types.js';
import {
  DUE_SOON_DAYS,
  ExpensePermission,
  JOURNAL_KINDS,
  PurchasePermission,
  SupplierPermission,
  TOP_ITEMS,
  type ExpenseCategory,
  type JournalKind,
} from '../domain/finance.constants.js';
import type {
  FinanceAlertDTO,
  FinanceAlertsDTO,
  FinanceReportDTO,
  JournalEntryDTO,
} from '../domain/finance.types.js';
import type {
  FinanceReportRepository,
  Period,
} from '../infrastructure/finance-report.repository.js';

/** The permission that shows each "السجلات" kind ("بحسب النوع المتاح"). */
const JOURNAL_PERMISSION: Record<JournalKind, string> = {
  SALE: SalePermission.READ,
  SALE_RETURN: SalePermission.READ,
  CLIENT_PAYMENT: ClientAccountPermission.READ,
  PURCHASE: PurchasePermission.READ,
  PURCHASE_RETURN: PurchasePermission.READ,
  SUPPLIER_PAYMENT: SupplierPermission.READ,
  EXPENSE: ExpensePermission.READ,
};

/** Holders of any of these see "السجلات" (each kind still filtered). */
export const JOURNAL_READ_PERMISSIONS = [...new Set(Object.values(JOURNAL_PERMISSION))];

const OFFICE_CUSTOMER_READ = 'office.customer.read';

const ALERT_ROWS = 100;

const num = (v: string | number | null | undefined): bigint => {
  if (v === null || v === undefined) return 0n;
  const t = String(v);
  return BigInt(t.includes('.') ? t.slice(0, t.indexOf('.')) : t);
};

/**
 * "التقارير" and "التنبيهات" — one server-side computation for every screen.
 *
 * Report: revenue is what was sold in the period (cash or debt) less sale
 * returns; cost is the cost snapshotted on each sold stock line less the cost
 * of restocked returns (an unrestocked return keeps its cost — the stock is
 * gone); profit = net sales − cost − expenses. Cash collected is never mixed
 * in. Current customer / supplier debt are all-period balances.
 *
 * Alerts are computed on request ("تنبيهات محلية عند فتح الصفحة") and every
 * group is filtered by the caller's own permissions.
 */
export class FinanceReportService {
  constructor(
    private readonly repo: FinanceReportRepository,
    private readonly inventory: InventoryService,
    /** Slice C: an office's upcoming customer dates (`OrgToolsService.upcomingDates`). */
    private readonly officeDates: (organizationId: string) => Promise<OfficeEntryDTO[]>,
  ) {}

  /** "السجلات": the movements the caller may read, newest first (`kind` narrows to one). */
  async journal(
    organizationId: string,
    principal: AuthPrincipal,
    q: { kind?: JournalKind; page: number; pageSize: number },
  ): Promise<{ items: JournalEntryDTO[]; total: number; kinds: JournalKind[] }> {
    const caps = await this.inventory.caps(principal, organizationId);
    const kinds = JOURNAL_KINDS.filter((k) => InventoryService.has(caps, JOURNAL_PERMISSION[k]));
    const wanted = q.kind ? kinds.filter((k) => k === q.kind) : kinds;
    const { items, total } = await this.repo.journal(organizationId, wanted, q.page, q.pageSize);
    return {
      kinds,
      total,
      items: items.map((r) => ({
        kind: r.kind,
        id: r.id,
        date: r.entry_date,
        number: r.doc_no === null ? null : Number(r.doc_no),
        party: r.party,
        description: r.description,
        amount: num(r.amount).toString(),
        refId: r.ref_id,
        reversed: r.reversed,
        createdByName: r.created_by_name,
        createdAt: r.created_at.toISOString(),
      })),
    };
  }

  async report(organizationId: string, period: Period): Promise<FinanceReportDTO> {
    const [t, byCategory, top, customerDebt, supplierDebt] = await Promise.all([
      this.repo.totals(organizationId, period),
      this.repo.expensesByCategory(organizationId, period),
      this.repo.topItems(organizationId, period, TOP_ITEMS),
      this.repo.customerDebt(organizationId),
      this.repo.supplierDebt(organizationId),
    ]);
    const netSales = num(t.sales_total) - num(t.sales_returns);
    const cost = num(t.cost_sold) - num(t.cost_restocked);
    const expenses = num(t.expenses);
    return {
      from: period.from,
      to: period.to,
      receiptsCount: Number(t.receipts_count),
      salesTotal: num(t.sales_total).toString(),
      salesReturns: num(t.sales_returns).toString(),
      netSales: netSales.toString(),
      costOfSales: cost.toString(),
      uncostedLines: Number(t.uncosted_lines),
      expenses: expenses.toString(),
      netProfit: (netSales - cost - expenses).toString(),
      purchasesTotal: num(t.purchases_total).toString(),
      purchaseReturns: num(t.purchase_returns).toString(),
      customerDebt: num(customerDebt).toString(),
      supplierDebt: num(supplierDebt).toString(),
      expensesByCategory: byCategory.map((c) => ({
        category: c.category as ExpenseCategory,
        amount: num(c.amount).toString(),
      })),
      topItems: top.map((x) => ({
        name: x.name,
        quantity: Number(x.quantity),
        amount: num(x.amount).toString(),
      })),
    };
  }

  async alerts(
    organizationId: string,
    principal: AuthPrincipal,
    organizationType: string,
  ): Promise<FinanceAlertsDTO> {
    const caps = await this.inventory.caps(principal, organizationId);
    const today = businessToday();
    const until = addDays(today, DUE_SOON_DAYS);

    const stock: RawAlert[] = [];
    if (InventoryService.has(caps, InventoryPermission.READ)) {
      const { items } = await this.inventory.list(organizationId, principal, {
        status: 'alerts',
        page: 1,
        pageSize: ALERT_ROWS,
      });
      for (const i of items) {
        const flags: string[] = [];
        if (i.outOfStock) flags.push('OUT');
        else if (i.lowStock) flags.push('LOW');
        if (i.expiredQuantity > 0) flags.push('EXPIRED');
        else if (i.expiringSoon) flags.push('EXPIRING');
        if (flags.length === 0) continue;
        stock.push({
          kind: 'STOCK',
          id: i.id,
          title: i.name,
          flags,
          quantity: i.totalQuantity,
          date: i.nearestExpiry,
          amount: null,
          overdue: i.expiredQuantity > 0,
          clientId: null,
          receiptNo: null,
          itemType: i.itemType,
        });
      }
    }

    const clientDues: RawAlert[] = [];
    if (InventoryService.has(caps, ClientAccountPermission.READ)) {
      for (const d of await this.repo.clientDues(organizationId, until, ALERT_ROWS)) {
        clientDues.push({
          kind: 'CLIENT_DUE',
          id: d.receipt_id ?? d.entry_id,
          title: d.client_name,
          flags: d.due_date < today ? ['OVERDUE'] : ['DUE_SOON'],
          quantity: null,
          date: d.due_date,
          amount: num(d.remaining).toString(),
          overdue: d.due_date < today,
          clientId: d.client_id,
          receiptNo: d.receipt_no,
          itemType: null,
        });
      }
    }

    const supplierDues: RawAlert[] = [];
    if (InventoryService.has(caps, SupplierPermission.READ)) {
      for (const d of await this.repo.supplierDues(organizationId, until, ALERT_ROWS)) {
        supplierDues.push({
          kind: 'SUPPLIER_DUE',
          id: d.supplier_id,
          // One alert per unpaid purchase: `id` (the supplier) can repeat.
          keyId: d.purchase_id,
          title: d.supplier_name,
          flags: d.due_date < today ? ['OVERDUE'] : ['DUE_SOON'],
          quantity: null,
          date: d.due_date,
          amount: num(d.remaining).toString(),
          overdue: d.due_date < today,
          clientId: null,
          receiptNo: d.purchase_no,
          itemType: null,
        });
      }
    }

    const dates: RawAlert[] = [];
    if (
      organizationType === 'VETERINARY_OFFICE' &&
      InventoryService.has(caps, OFFICE_CUSTOMER_READ)
    ) {
      for (const d of await this.officeDates(organizationId)) {
        dates.push({
          kind: 'DATE',
          id: d.id,
          title: d.title,
          flags: [d.date === today ? 'TODAY' : d.reminderDue ? 'REMINDER_DUE' : 'UPCOMING'],
          quantity: null,
          date: d.date,
          amount: null,
          overdue: false,
          clientId: d.clientId,
          receiptNo: null,
          itemType: null,
          clientName: d.clientName ?? null,
          time: d.time,
        });
      }
    }

    const reads = await this.repo.alertReads(organizationId, principal.userId);
    const decorate = (list: RawAlert[]): FinanceAlertDTO[] =>
      list.map(({ keyId, ...a }) => {
        const key = alertKey({ kind: a.kind, id: keyId ?? a.id });
        return { ...a, key, read: reads.get(key) === alertFingerprint(a) };
      });
    const groups = {
      stock: decorate(stock),
      clientDues: decorate(clientDues),
      supplierDues: decorate(supplierDues),
      dates: decorate(dates),
    };
    const all = [...groups.stock, ...groups.clientDues, ...groups.supplierDues, ...groups.dates];
    return {
      total: all.length,
      unread: all.filter((a) => !a.read).length,
      ...groups,
    };
  }

  /**
   * "تحديد كمقروء" / "تحديد الكل كمقروء": recomputes the caller's own alerts
   * (so only alerts they can see are marked, at their CURRENT fingerprint) and
   * records the marks. `keys` absent = every alert shown. Unknown keys (an
   * alert that cleared meanwhile) are ignored. Returns the refreshed centre.
   */
  async markAlertsRead(
    organizationId: string,
    principal: AuthPrincipal,
    organizationType: string,
    keys: string[] | null,
  ): Promise<FinanceAlertsDTO> {
    const current = await this.alerts(organizationId, principal, organizationType);
    const all = [
      ...current.stock,
      ...current.clientDues,
      ...current.supplierDues,
      ...current.dates,
    ];
    const wanted = keys ? new Set(keys) : null;
    const marks = all
      .filter((a) => !wanted || wanted.has(a.key))
      .map((a) => ({ key: a.key, fingerprint: alertFingerprint(a) }));
    await this.repo.markAlertsRead(organizationId, principal.userId, marks, wanted === null);
    return this.alerts(organizationId, principal, organizationType);
  }
}

type RawAlert = Omit<FinanceAlertDTO, 'key' | 'read'> & {
  /** What identifies the alert when `id` alone is not unique. */
  keyId?: string;
};

/** Stable identity of a computed alert. */
export const alertKey = (a: Pick<FinanceAlertDTO, 'kind' | 'id'>): string => `${a.kind}:${a.id}`;

/**
 * What a "read" mark is bound to: the alert's condition (flags) and its date.
 * Low → out, due soon → overdue, or a new expiry / due date makes it unread.
 */
export const alertFingerprint = (a: Pick<FinanceAlertDTO, 'flags' | 'date'>): string =>
  `${[...a.flags].sort().join(',')}|${a.date ?? ''}`.slice(0, 200);
