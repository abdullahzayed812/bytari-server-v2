import type { ItemType } from '../../sales/domain/sales.constants.js';
import type { ExpenseCategory, JournalKind, SupplierEntryType } from './finance.constants.js';

// --- rows ---------------------------------------------------------------------

export interface SupplierRow {
  id: string;
  organization_id: string;
  name: string;
  phone: string | null;
  notes: string | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface SupplierWithTotalsRow extends SupplierRow {
  balance: string;
  purchases_total: string;
  purchases_count: string | number;
  last_purchase_date: string | null;
}

export interface SupplierEntryRow {
  id: string;
  organization_id: string;
  supplier_id: string;
  type: SupplierEntryType;
  amount: string;
  entry_date: string;
  description: string | null;
  note: string | null;
  purchase_id: string | null;
  purchase_return_id: string | null;
  request_id: string;
  created_by_name: string;
  created_at: Date;
}

export interface PurchaseRow {
  id: string;
  organization_id: string;
  purchase_no: number;
  supplier_id: string;
  supplier_name: string;
  purchase_date: string;
  total: string;
  paid_amount: string;
  debt_amount: string;
  due_date: string | null;
  supplier_invoice_no: string | null;
  note: string | null;
  request_id: string;
  created_by_name: string;
  created_at: Date;
  returned_total?: string;
}

export interface PurchaseLineRow {
  id: string;
  purchase_id: string;
  line_no: number;
  item_id: string | null;
  batch_id: string | null;
  name: string;
  unit: string | null;
  batch_no: string | null;
  expiry_date: string | null;
  quantity: number;
  unit_cost: string;
  line_total: string;
  returned_quantity?: string | number;
}

export interface PurchaseReturnRow {
  id: string;
  organization_id: string;
  return_no: number;
  purchase_id: string;
  supplier_id: string;
  return_date: string;
  reason: string;
  total: string;
  debt_credit: string;
  refund_amount: string;
  request_id: string;
  created_by_name: string;
  created_at: Date;
  purchase_no?: number;
  supplier_name?: string;
}

export interface PurchaseReturnLineRow {
  return_id: string;
  purchase_line_id: string;
  quantity: number;
  amount: string;
  name: string;
  unit: string | null;
}

export interface ExpenseRow {
  id: string;
  organization_id: string;
  expense_date: string;
  category: ExpenseCategory;
  description: string;
  amount: string;
  note: string | null;
  request_id: string;
  created_by_name: string;
  created_at: Date;
  deleted_at: Date | null;
}

// --- DTOs ---------------------------------------------------------------------

export interface SupplierDTO {
  id: string;
  name: string;
  phone: string | null;
  notes: string | null;
  archived: boolean;
  /** What the organization still owes this supplier (whole IQD). */
  balance: string;
  purchasesTotal: string;
  purchasesCount: number;
  lastPurchaseDate: string | null;
  createdAt: string;
}

export interface SupplierEntryDTO {
  id: string;
  type: SupplierEntryType;
  amount: string;
  entryDate: string;
  description: string | null;
  note: string | null;
  purchaseId: string | null;
  purchaseReturnId: string | null;
  createdByName: string;
  createdAt: string;
}

export interface SupplierDetailDTO extends SupplierDTO {
  entries: SupplierEntryDTO[];
}

export interface PurchaseSummaryDTO {
  id: string;
  purchaseNo: number;
  supplierId: string;
  supplierName: string;
  purchaseDate: string;
  total: string;
  paidAmount: string;
  debtAmount: string;
  returnedTotal: string;
  dueDate: string | null;
  supplierInvoiceNo: string | null;
  createdByName: string;
  createdAt: string;
}

export interface PurchaseLineDTO {
  id: string;
  lineNo: number;
  itemId: string | null;
  batchId: string | null;
  name: string;
  unit: string | null;
  batchNo: string | null;
  expiryDate: string | null;
  quantity: number;
  unitCost: string;
  lineTotal: string;
  returnedQuantity: number;
  returnableQuantity: number;
}

export interface PurchaseReturnDTO {
  id: string;
  returnNo: number;
  purchaseId: string;
  purchaseNo: number;
  supplierId: string;
  supplierName: string;
  returnDate: string;
  reason: string;
  total: string;
  debtCredit: string;
  refundAmount: string;
  createdByName: string;
  createdAt: string;
  lines: Array<{
    purchaseLineId: string;
    name: string;
    unit: string | null;
    quantity: number;
    amount: string;
  }>;
}

export interface PurchaseDTO extends PurchaseSummaryDTO {
  note: string | null;
  supplierBalance: string;
  lines: PurchaseLineDTO[];
  returns: PurchaseReturnDTO[];
}

export interface ExpenseDTO {
  id: string;
  expenseDate: string;
  category: ExpenseCategory;
  description: string;
  amount: string;
  note: string | null;
  createdByName: string;
  createdAt: string;
}

export interface FinanceReportDTO {
  from: string | null;
  to: string | null;
  receiptsCount: number;
  /** Receipts total in the period. */
  salesTotal: string;
  /** Sale returns recorded in the period. */
  salesReturns: string;
  /** salesTotal − salesReturns ("صافي الوصولات" / "صافي المبيعات"). */
  netSales: string;
  /** Snapshotted cost of the sold lines minus the cost of restocked returns. */
  costOfSales: string;
  /** Sold stock lines with no purchase price at sale time (their cost counts as 0). */
  uncostedLines: number;
  expenses: string;
  /** netSales − costOfSales − expenses ("صافي الربح التقديري"). */
  netProfit: string;
  purchasesTotal: string;
  purchaseReturns: string;
  /** All periods: what clients owe now ("الدين الحالي"). */
  customerDebt: string;
  /** All periods: what the organization owes its suppliers now. */
  supplierDebt: string;
  expensesByCategory: Array<{ category: ExpenseCategory; amount: string }>;
  topItems: Array<{ name: string; quantity: number; amount: string }>;
}

export type AlertKind = 'STOCK' | 'CLIENT_DUE' | 'SUPPLIER_DUE' | 'DATE';

export interface FinanceAlertDTO {
  kind: AlertKind;
  /** Stock: the item; client due: the receipt; supplier due: the supplier. */
  id: string;
  title: string;
  /** Stock flags: OUT | LOW | EXPIRING | EXPIRED. */
  flags: string[];
  quantity: number | null;
  date: string | null;
  amount: string | null;
  overdue: boolean;
  /** Client due: the client to open; stock: null. */
  clientId: string | null;
  receiptNo: number | null;
  itemType: ItemType | null;
  /** DATE (slice C, offices): the customer's name and the appointment time. */
  clientName?: string | null;
  time?: string | null;
  /** `KIND:id` — what "تحديد كمقروء" sends back. */
  key: string;
  /** Marked read by the caller, and unchanged since (same flags + date). */
  read: boolean;
}

export interface FinanceAlertsDTO {
  total: number;
  /** The caller's unread alerts — the dashboard badge. */
  unread: number;
  stock: FinanceAlertDTO[];
  clientDues: FinanceAlertDTO[];
  supplierDues: FinanceAlertDTO[];
  /** V47 `datesNext`: office customers' dates in the next 7 days / reminders due. */
  dates: FinanceAlertDTO[];
}

/** "السجلات" — one recorded money movement. */
export interface JournalEntryDTO {
  kind: JournalKind;
  id: string;
  date: string;
  /** Receipt / return / purchase number; null for payments and expenses. */
  number: number | null;
  /** Customer / supplier name; null for expenses. */
  party: string | null;
  description: string | null;
  amount: string;
  /** What the row opens: SALE → client, SALE_RETURN → receipt, PURCHASE(_RETURN) → purchase, payments → client / supplier. */
  refId: string | null;
  /** A customer payment that was later reversed. */
  reversed: boolean;
  createdByName: string;
  createdAt: string;
}
