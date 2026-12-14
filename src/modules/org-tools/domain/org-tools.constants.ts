/**
 * Slice C tools for clinics and veterinary offices (Clinic Dashboard V36 /
 * Veterinary Office Dashboard V47): dose-calculation history, receipt
 * template settings, the staff activity log and the office customers'
 * "المواعيد والتذكيرات" / "الملاحظات".
 */

export const OrgActivityPermission = { READ: 'org.activity.read' } as const;
export const ReceiptSettingsPermission = { MANAGE: 'receipt.settings.manage' } as const;
/** The office customers' permissions (V47 "الزبائن"), reused for their dates / notes. */
export const OfficeCustomerPermission = {
  READ: 'office.customer.read',
  MANAGE: 'office.customer.manage',
} as const;

/** Receipt templates (the design's `receiptTemplates` + this app's original look). */
export const RECEIPT_TEMPLATES = ['DEFAULT', 'CLASSIC', 'MINT', 'ROSE', 'GOLD', 'CUSTOM'] as const;
export type ReceiptTemplate = (typeof RECEIPT_TEMPLATES)[number];

export interface ReceiptColors {
  /** `--rline`: borders and titles. */
  lineColor: string;
  /** `--rblue`: secondary text / lines. */
  secondaryColor: string;
  /** `--rsoft`: soft fills (table head). */
  softColor: string;
  /** `--rbg`: the paper. */
  bgColor: string;
}

export const RECEIPT_PRESETS: Record<Exclude<ReceiptTemplate, 'CUSTOM'>, ReceiptColors> = {
  DEFAULT: {
    lineColor: '#15727f',
    secondaryColor: '#7b867f',
    softColor: '#e1f6f7',
    bgColor: '#fffdf7',
  },
  CLASSIC: {
    lineColor: '#8b434c',
    secondaryColor: '#354d69',
    softColor: '#f6efe2',
    bgColor: '#fbfaf6',
  },
  MINT: {
    lineColor: '#2f6f61',
    secondaryColor: '#35586b',
    softColor: '#e8f5ef',
    bgColor: '#f8fcfa',
  },
  ROSE: {
    lineColor: '#9b5363',
    secondaryColor: '#45576c',
    softColor: '#f8ecef',
    bgColor: '#fffafb',
  },
  GOLD: {
    lineColor: '#8a6133',
    secondaryColor: '#4b596a',
    softColor: '#f8f0dc',
    bgColor: '#fffdf8',
  },
};

export const OFFICE_ENTRY_KINDS = ['DATE', 'NOTE'] as const;
export type OfficeEntryKind = (typeof OFFICE_ENTRY_KINDS)[number];

/** "المواعيد والتذكيرات": dates in the next 7 days, or whose reminder day has come. */
export const OFFICE_DATES_WINDOW_DAYS = 7;

/** Metadata keys an activity row may show (amounts / numbers / names — never ids or secrets). */
export const ACTIVITY_DETAIL_KEYS = [
  'receiptNo',
  'returnNo',
  'purchaseNo',
  'name',
  'title',
  'total',
  'amount',
  'quantity',
  'itemType',
  'section',
  'status',
  'category',
  'kind',
] as const;

export const OrgToolsAuditAction = {
  RECEIPT_SETTINGS_UPDATED: 'RECEIPT_SETTINGS_UPDATED',
  OFFICE_CUSTOMER_ENTRY_CREATED: 'OFFICE_CUSTOMER_ENTRY_CREATED',
  OFFICE_CUSTOMER_ENTRY_UPDATED: 'OFFICE_CUSTOMER_ENTRY_UPDATED',
  OFFICE_CUSTOMER_ENTRY_DELETED: 'OFFICE_CUSTOMER_ENTRY_DELETED',
} as const;

export const OrgToolsAuditEntity = {
  RECEIPT_SETTINGS: 'RECEIPT_SETTINGS',
  OFFICE_CUSTOMER_ENTRY: 'OFFICE_CUSTOMER_ENTRY',
} as const;
