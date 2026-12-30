/**
 * Inventory, sales receipts & returns (Clinic Dashboard V36 / Veterinary
 * Office Dashboard V47) — closed sets shared by the TypeScript code, the Zod
 * schemas and the CHECK constraints of `20261213020000_inventory_sales`.
 */

/**
 * The design's required "نوع المادة" (`doseTypes8`, same order):
 * دواء بيطري · لقاح · جرعة علاجية · فيتامينات · مكمل غذائي · مضاد طفيليات ·
 * معقمات ومطهرات · مستلزمات بيطرية · أعلاف · أخرى.
 */
export const ITEM_TYPES = [
  'VET_DRUG',
  'VACCINE',
  'THERAPEUTIC_DOSE',
  'VITAMINS',
  'SUPPLEMENT',
  'ANTIPARASITIC',
  'DISINFECTANT',
  'VET_SUPPLIES',
  'FEED',
  'OTHER',
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

/**
 * Clinic dispensing ("صرف تلقائي عند حفظ الوصل"): a vaccine sold to a breeder /
 * field becomes one `vacc` record; the medicine types become one `treat`
 * record; every other type is financial only. A sale is NOT an administration.
 */
export const DISPENSE_SECTION: Partial<Record<ItemType, 'vacc' | 'treat'>> = {
  VACCINE: 'vacc',
  VET_DRUG: 'treat',
  THERAPEUTIC_DOSE: 'treat',
  VITAMINS: 'treat',
  SUPPLEMENT: 'treat',
  ANTIPARASITIC: 'treat',
};

export const MOVEMENT_KINDS = [
  'OPENING',
  'NEW_BATCH',
  'SALE',
  'SALE_RETURN',
  'CORRECTION',
  // Finance slice B — stock in from a supplier, and back to them.
  'PURCHASE',
  'PURCHASE_RETURN',
  // A voided receipt ("حذف الوصل") puts its un-returned stock back.
  'SALE_VOID',
] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];

/**
 * Receipt currency ("عملة الوصل", إعدادات الوصل): Iraqi dinar, US dollar, or no
 * currency symbol. Snapshotted on every receipt; amounts stay whole units.
 */
export const RECEIPT_CURRENCIES = ['IQD', 'USD', 'NONE'] as const;
export type ReceiptCurrency = (typeof RECEIPT_CURRENCIES)[number];

export const PAYMENT_METHODS = ['CASH', 'PARTIAL', 'CREDIT'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Organizations that keep stock and issue receipts. */
export const SALES_ORGANIZATION_TYPES = ['CLINIC', 'VETERINARY_OFFICE'] as const;

/** Upper bounds (whole IQD / whole units). */
export const MAX_PRICE = 1_000_000_000n;
export const MAX_QUANTITY = 1_000_000;
export const MAX_RECEIPT_LINES = 100;
export const MAX_VOID_REASON = 500;

/** The design's "مخزون منخفض" line when an item sets no threshold of its own (`qty <= 5`). */
export const DEFAULT_LOW_STOCK_THRESHOLD = 5;

/** An expiry this close (days) counts as "صلاحية قريبة". */
export const EXPIRY_SOON_DAYS = 30;

export const InventoryPermission = {
  READ: 'inventory.item.read',
  MANAGE: 'inventory.item.manage',
  DELETE: 'inventory.item.delete',
  COST: 'inventory.cost.read',
  ADJUST: 'inventory.stock.adjust',
} as const;

export const SalePermission = {
  READ: 'sale.read',
  CREATE: 'sale.create',
  RETURN: 'sale.return',
  /** "تعديل الوصل" — void + reissue a corrected receipt (no role by default). */
  EDIT: 'sale.edit',
  /** "حذف الوصل" — void a receipt (no role by default). */
  DELETE: 'sale.delete',
} as const;

export const SalesAuditAction = {
  ITEM_CREATED: 'INVENTORY_ITEM_CREATED',
  ITEM_UPDATED: 'INVENTORY_ITEM_UPDATED',
  ITEM_ARCHIVED: 'INVENTORY_ITEM_ARCHIVED',
  ITEM_RESTORED: 'INVENTORY_ITEM_RESTORED',
  ITEM_DELETED: 'INVENTORY_ITEM_DELETED',
  BATCH_ADDED: 'INVENTORY_BATCH_ADDED',
  STOCK_CORRECTED: 'INVENTORY_STOCK_CORRECTED',
  RECEIPT_CREATED: 'SALES_RECEIPT_CREATED',
  RETURN_CREATED: 'SALES_RETURN_CREATED',
  RECEIPT_VOIDED: 'SALES_RECEIPT_VOIDED',
  RECEIPT_REISSUED: 'SALES_RECEIPT_REISSUED',
} as const;

export const SalesAuditEntity = {
  ITEM: 'INVENTORY_ITEM',
  RECEIPT: 'SALES_RECEIPT',
  RETURN: 'SALES_RETURN',
} as const;

/** Counter kinds of `org_document_counters`. */
export const DocumentCounter = { RECEIPT: 'SALE_RECEIPT', RETURN: 'SALE_RETURN' } as const;

export const ITEM_IMAGE_UPLOAD_TTL_SECONDS = 900;
export const ITEM_IMAGE_READ_TTL_SECONDS = 3600;
export const MAX_ITEM_IMAGE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_ITEM_IMAGE_MIME = ['image/png', 'image/jpeg', 'image/webp'] as const;
