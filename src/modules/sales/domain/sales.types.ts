import type { DoseConcUnit, DoseRule, DoseRuleIssue } from './dose.js';
import type { ItemType, MovementKind, PaymentMethod, ReceiptCurrency } from './sales.constants.js';

// ---------------------------------------------------------------------------
// rows (as `pg` returns them; numeric → string)
// ---------------------------------------------------------------------------

export interface ItemRow {
  id: string;
  organization_id: string;
  name: string;
  item_type: ItemType;
  unit: string;
  barcode: string | null;
  sale_price: string;
  purchase_price: string | null;
  low_stock_threshold: number | null;
  active_ingredient: string | null;
  company: string | null;
  concentration: string | null;
  package_size: string | null;
  notes: string | null;
  image_key: string | null;
  /** Slice C — the dose profile ("المعلومات الدوائية والجرعات"). */
  dose_concentration: string | null;
  dose_conc_unit: DoseConcUnit | null;
  dose_rules: DoseRule[];
  archived_at: Date | null;
  created_by_name: string;
  client_request_id: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

/** An item row + its stock aggregates (list / detail queries). */
export interface ItemWithStockRow extends ItemRow {
  total_quantity: number | string;
  batch_count: number | string;
  nearest_expiry: string | null;
  expired_quantity: number | string;
}

export interface BatchRow {
  id: string;
  organization_id: string;
  item_id: string;
  batch_no: string | null;
  expiry_date: string | null;
  quantity: number;
  created_at: Date;
  updated_at: Date;
}

export interface MovementRow {
  id: string;
  item_id: string | null;
  batch_id: string | null;
  item_name: string;
  batch_no: string | null;
  kind: MovementKind;
  quantity_delta: number;
  balance_after: number;
  receipt_id: string | null;
  return_id: string | null;
  note: string | null;
  created_by_name: string;
  created_at: Date;
  receipt_no?: number | null;
  return_no?: number | null;
  purchase_id?: string | null;
  purchase_return_id?: string | null;
  purchase_no?: number | null;
}

export interface ReceiptRow {
  id: string;
  organization_id: string;
  receipt_no: number;
  client_id: string | null;
  customer_name: string | null;
  sale_date: string;
  total: string;
  paid_amount: string;
  debt_amount: string;
  payment_method: PaymentMethod;
  due_date: string | null;
  note: string | null;
  ledger_entry_id: string | null;
  request_id: string;
  created_by_user_id: string | null;
  created_by_name: string;
  created_at: Date;
  currency: ReceiptCurrency;
  voided_at: Date | null;
  voided_by_user_id: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  void_credit: string | null;
  void_refund: string | null;
  void_ledger_entry_id: string | null;
  replaces_receipt_id: string | null;
  /** Aggregate: Σ return totals of this receipt. */
  returned_total?: string | null;
  /** Aggregate: the receipt this one replaced (its number). */
  replaces_receipt_no?: number | null;
  /** Aggregate: the corrected receipt that replaced this one. */
  replaced_by_receipt_id?: string | null;
  replaced_by_receipt_no?: number | null;
  line_count?: number | string;
}

export interface ReceiptLineRow {
  id: string;
  receipt_id: string;
  line_no: number;
  is_manual: boolean;
  item_id: string | null;
  batch_id: string | null;
  name: string;
  unit: string | null;
  item_type: ItemType | null;
  batch_no: string | null;
  expiry_date: string | null;
  quantity: number;
  unit_price: string;
  unit_cost: string | null;
  line_total: string;
  /** Aggregate: Σ already returned quantity. */
  returned_quantity?: number | string;
}

export interface ReturnRow {
  id: string;
  organization_id: string;
  return_no: number;
  receipt_id: string;
  client_id: string | null;
  return_date: string;
  reason: string;
  total: string;
  debt_credit: string;
  refund_amount: string;
  ledger_entry_id: string | null;
  request_id: string;
  created_by_name: string;
  created_at: Date;
  receipt_no?: number;
  customer_name?: string | null;
}

export interface ReturnLineRow {
  id: string;
  return_id: string;
  receipt_line_id: string;
  quantity: number;
  amount: string;
  restocked: boolean;
  name?: string;
  unit?: string | null;
}

// ---------------------------------------------------------------------------
// DTOs (amounts = whole-IQD decimal strings)
// ---------------------------------------------------------------------------

export interface BatchDTO {
  id: string;
  batchNo: string | null;
  expiryDate: string | null;
  quantity: number;
  expired: boolean;
  expiringSoon: boolean;
}

export interface ItemDTO {
  id: string;
  name: string;
  itemType: ItemType;
  unit: string;
  barcode: string | null;
  salePrice: string;
  /** Management only (`inventory.cost.read`); null otherwise. */
  purchasePrice: string | null;
  lowStockThreshold: number | null;
  activeIngredient: string | null;
  company: string | null;
  concentration: string | null;
  packageSize: string | null;
  notes: string | null;
  imageUrl: string | null;
  dose: ItemDoseDTO;
  archived: boolean;
  totalQuantity: number;
  batchCount: number;
  nearestExpiry: string | null;
  expiredQuantity: number;
  /** total ≤ the item's threshold (default 5, the design's "مخزون منخفض"). */
  lowStock: boolean;
  outOfStock: boolean;
  expiringSoon: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** One stored regimen + whether the calculator may use it (reviewed AND valid). */
export interface DoseRuleDTO extends DoseRule {
  /** The first problem (`validateDoseRule`), null when complete. */
  issue: DoseRuleIssue | null;
  usable: boolean;
}

export interface ItemDoseDTO {
  concentration: string | null;
  concUnit: DoseConcUnit | null;
  rules: DoseRuleDTO[];
}

export interface MovementDTO {
  id: string;
  kind: MovementKind;
  quantityDelta: number;
  balanceAfter: number;
  batchNo: string | null;
  receiptId: string | null;
  receiptNo: number | null;
  returnId: string | null;
  returnNo: number | null;
  /** Slice B — the purchase invoice behind a PURCHASE / PURCHASE_RETURN movement. */
  purchaseId: string | null;
  purchaseNo: number | null;
  note: string | null;
  createdByName: string;
  createdAt: string;
}

export interface ItemDetailDTO extends ItemDTO {
  batches: BatchDTO[];
  movements: MovementDTO[];
}

export interface ReceiptLineDTO {
  id: string;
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
  unitPrice: string;
  /** Management only; never in the client's view or the printed receipt. */
  unitCost: string | null;
  lineTotal: string;
  returnedQuantity: number;
  /** Still returnable (manual lines: 0 — a service is not returned). */
  returnableQuantity: number;
}

export interface ReceiptSummaryDTO {
  id: string;
  receiptNo: number;
  clientId: string | null;
  customerName: string | null;
  saleDate: string;
  total: string;
  paidAmount: string;
  debtAmount: string;
  /** What is still unpaid of this receipt's debt (FIFO over the account). */
  remaining: string;
  returnedTotal: string;
  paymentMethod: PaymentMethod;
  dueDate: string | null;
  createdByName: string;
  createdAt: string;
  /** "عملة الوصل" this receipt was issued in. */
  currency: ReceiptCurrency;
  /** Set once the receipt was deleted (voided) or corrected. */
  voided: ReceiptVoidDTO | null;
  /** "تعديل": the receipt this one corrects / the one that corrected it. */
  replaces: { id: string; receiptNo: number } | null;
  replacedBy: { id: string; receiptNo: number } | null;
}

export interface ReceiptVoidDTO {
  at: string;
  byName: string;
  reason: string;
  /** Debt credited back to the client's account. */
  debtCredit: string;
  /** What was paid and is owed back to the customer. */
  refund: string;
}

export interface ReturnLineDTO {
  receiptLineId: string;
  name: string;
  unit: string | null;
  quantity: number;
  amount: string;
  restocked: boolean;
}

export interface ReturnDTO {
  id: string;
  returnNo: number;
  receiptId: string;
  receiptNo: number;
  customerName: string | null;
  returnDate: string;
  reason: string;
  total: string;
  debtCredit: string;
  refundAmount: string;
  createdByName: string;
  createdAt: string;
  lines: ReturnLineDTO[];
}

export interface ReceiptDTO extends ReceiptSummaryDTO {
  note: string | null;
  lines: ReceiptLineDTO[];
  returns: ReturnDTO[];
}

/** One sold line of a client's "المواد" list. */
export interface ClientItemDTO {
  receiptId: string;
  receiptNo: number;
  saleDate: string;
  lineId: string;
  name: string;
  unit: string | null;
  quantity: number;
  returnedQuantity: number;
  unitPrice: string;
  lineTotal: string;
  /** Management only. */
  unitCost: string | null;
}

/** A material bought, as the client sees it ("المواد") — never the seller's cost. */
export type ViewerItemDTO = Omit<ClientItemDTO, 'unitCost'>;

/** A receipt as the client (breeder / field owner / office customer) sees it. */
/** The seller's receipt template (slice C "إعدادات الوصل"); `logoUrl` null → the org logo. */
export interface ReceiptThemeDTO {
  template: string;
  currency: ReceiptCurrency;
  lineColor: string;
  secondaryColor: string;
  softColor: string;
  bgColor: string;
  logoUrl: string | null;
  hasCustomLogo: boolean;
}

export interface ViewerReceiptDTO {
  id: string;
  receiptNo: number;
  saleDate: string;
  total: string;
  paidAmount: string;
  debtAmount: string;
  remaining: string;
  returnedTotal: string;
  paymentMethod: PaymentMethod;
  dueDate: string | null;
  customerName: string | null;
  currency: ReceiptCurrency;
  /** The seller deleted (voided) this receipt; kept so the client's history stays complete. */
  voidedAt: string | null;
  lines: Array<{
    name: string;
    unit: string | null;
    quantity: number;
    returnedQuantity: number;
    unitPrice: string;
    lineTotal: string;
  }>;
}
