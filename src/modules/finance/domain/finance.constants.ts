/**
 * Finance slice B — purchases ("المشتريات"), suppliers ("الموردون"),
 * expenses ("المصاريف"), reports ("التقارير") and the alerts centre
 * ("التنبيهات"), for clinics and veterinary offices.
 */
export const EXPENSE_CATEGORIES = [
  'RENT',
  'SALARIES',
  'UTILITIES',
  'TRANSPORT',
  'MAINTENANCE',
  'SUPPLIES',
  'MARKETING',
  'GOVERNMENT_FEES',
  'OTHER',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const SUPPLIER_ENTRY_TYPES = ['PURCHASE', 'PAYMENT', 'RETURN'] as const;
export type SupplierEntryType = (typeof SUPPLIER_ENTRY_TYPES)[number];

export const MAX_PURCHASE_LINES = 100;

/** "مواعيد التسديد" in the alerts centre: due within this many days (or overdue). */
export const DUE_SOON_DAYS = 7;

/** How many "المواد الأكثر مبيعاً" rows a report returns. */
export const TOP_ITEMS = 10;

export const SupplierPermission = {
  READ: 'supplier.read',
  MANAGE: 'supplier.manage',
  PAYMENT: 'supplier.payment',
} as const;

export const PurchasePermission = {
  READ: 'purchase.read',
  CREATE: 'purchase.create',
  RETURN: 'purchase.return',
} as const;

export const ExpensePermission = {
  READ: 'expense.read',
  MANAGE: 'expense.manage',
} as const;

export const ReportPermission = { READ: 'finance.report.read' } as const;

export const FinanceAuditAction = {
  SUPPLIER_CREATED: 'SUPPLIER_CREATED',
  SUPPLIER_UPDATED: 'SUPPLIER_UPDATED',
  SUPPLIER_ARCHIVED: 'SUPPLIER_ARCHIVED',
  SUPPLIER_RESTORED: 'SUPPLIER_RESTORED',
  SUPPLIER_PAYMENT: 'SUPPLIER_PAYMENT_RECORDED',
  PURCHASE_CREATED: 'PURCHASE_CREATED',
  PURCHASE_RETURN_CREATED: 'PURCHASE_RETURN_CREATED',
  EXPENSE_CREATED: 'EXPENSE_CREATED',
  EXPENSE_DELETED: 'EXPENSE_DELETED',
} as const;

export const FinanceAuditEntity = {
  SUPPLIER: 'SUPPLIER',
  PURCHASE: 'PURCHASE_INVOICE',
  PURCHASE_RETURN: 'PURCHASE_RETURN',
  EXPENSE: 'ORG_EXPENSE',
} as const;

export const FinanceCounter = { PURCHASE: 'PURCHASE', PURCHASE_RETURN: 'PURCHASE_RETURN' } as const;

/** "السجلات" (V47 `recordsPage`): the kinds of recorded money movement. */
export const JOURNAL_KINDS = [
  'SALE',
  'SALE_RETURN',
  'CLIENT_PAYMENT',
  'PURCHASE',
  'PURCHASE_RETURN',
  'SUPPLIER_PAYMENT',
  'EXPENSE',
] as const;
export type JournalKind = (typeof JOURNAL_KINDS)[number];
