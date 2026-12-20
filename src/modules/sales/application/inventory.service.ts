import type { Knex } from 'knex';
import type { Logger } from 'pino';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import { buildObjectKey, StoragePrefix, type ObjectStorage } from '../../../infra/storage/index.js';
import { deleteReplacedObjects } from '../../../shared/storage/replaced-objects.js';
import { businessToday } from '../../../shared/time/business-date.js';
import type { AuditContext } from '../../audit/audit.types.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthPrincipal } from '../../authorization/authorization.types.js';
import type { AuthorizationService } from '../../authorization/authorization.service.js';
import {
  ALLOWED_ITEM_IMAGE_MIME,
  DEFAULT_LOW_STOCK_THRESHOLD,
  EXPIRY_SOON_DAYS,
  InventoryPermission,
  ITEM_IMAGE_READ_TTL_SECONDS,
  ITEM_IMAGE_UPLOAD_TTL_SECONDS,
  MAX_ITEM_IMAGE_BYTES,
  SalesAuditAction,
  SalesAuditEntity,
  type ItemType,
} from '../domain/sales.constants.js';
import {
  doseNumber,
  validateDoseRule,
  type DoseConcUnit,
  type DoseProfile,
  type DoseRule,
} from '../domain/dose.js';
import type {
  BatchDTO,
  BatchRow,
  ItemDoseDTO,
  ItemDetailDTO,
  ItemDTO,
  ItemRow,
  ItemWithStockRow,
  MovementDTO,
  MovementRow,
} from '../domain/sales.types.js';
import type {
  ItemListFilter,
  ItemPatch,
  SalesRepository,
} from '../infrastructure/sales.repository.js';

export interface SalesActor {
  principal: AuthPrincipal;
  context?: AuditContext;
}

/** The caller's org permissions ('ALL' = owner / ADMIN). */
export type Caps = 'ALL' | ReadonlySet<string>;

export interface ItemFields {
  name: string;
  itemType: ItemType;
  unit: string;
  barcode?: string | null;
  salePrice: bigint;
  purchasePrice?: bigint | null;
  lowStockThreshold?: number | null;
  activeIngredient?: string | null;
  company?: string | null;
  concentration?: string | null;
  packageSize?: string | null;
  notes?: string | null;
  imageKey?: string | null;
  dose?: DoseProfileInput;
}

export interface DoseProfileInput {
  concentration?: string | null;
  concUnit?: DoseConcUnit | null;
  rules: DoseRule[];
}

/**
 * The stored dose profile: the concentration as a plain number, and every
 * rule's "reviewed" tick kept only when the rule is complete for this item
 * (the design's `doseReadProduct8`) — a draft can be saved, never used.
 */
export function normalizeDoseProfile(
  dose: DoseProfileInput,
  item: { itemType: string; activeIngredient: string | null },
): { doseConcentration: string | null; doseConcUnit: DoseConcUnit | null; doseRules: DoseRule[] } {
  const n = doseNumber(dose.concentration);
  const profile: DoseProfile = {
    itemType: item.itemType,
    activeIngredient: item.activeIngredient,
    concentration: n === null ? null : String(n),
    concUnit: dose.concUnit ?? null,
  };
  return {
    doseConcentration: profile.concentration,
    doseConcUnit: profile.concUnit,
    doseRules: dose.rules.map((r) => ({
      ...r,
      reviewed: r.reviewed && validateDoseRule(r, profile) === null,
    })),
  };
}

export interface CreateItemInput extends ItemFields {
  /** The opening batch ("الكمية الحالية" + "رقم التشغيلة" + "تاريخ الانتهاء"). */
  batch: { batchNo: string | null; expiryDate: string | null; quantity: number };
  clientRequestId?: string | null;
}

export type UpdateItemInput = Partial<ItemFields> & { expectedVersion?: number };

const MOVEMENTS_SHOWN = 30;

export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

/**
 * The organization's PRIVATE stock ("المواد والمخزون"): items, their batches
 * and the append-only movement journal. Separate from the public store
 * catalogue. Routes have already authorized the exact operation; this service
 * scopes every read / write to the URL organization and applies the
 * finer-grained rules (cost visibility, stock correction, permanent delete).
 */
export class InventoryService {
  private readonly log: Logger;

  constructor(
    private readonly db: Knex,
    private readonly repo: SalesRepository,
    private readonly authz: AuthorizationService,
    private readonly storage: ObjectStorage,
    private readonly audit: AuditService,
    private readonly userName: (userId: string) => Promise<string | null>,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'inventory-service' });
  }

  // =====================================================================
  // permissions
  // =====================================================================

  async caps(principal: AuthPrincipal, organizationId: string): Promise<Caps> {
    if (this.authz.isAdmin(principal)) return 'ALL';
    const ctx = await this.authz.getOrganizationMembershipContext(principal.userId, organizationId);
    if (!ctx) return new Set();
    if (ctx.isOwner) return 'ALL';
    return new Set(ctx.permissions);
  }

  static has(caps: Caps, permission: string): boolean {
    return caps === 'ALL' || caps.has(permission);
  }

  private require(caps: Caps, permission: string): void {
    if (!InventoryService.has(caps, permission)) {
      throw new ForbiddenError(`Missing required organization permission: ${permission}`, {
        code: ErrorCode.PERMISSION_DENIED,
      });
    }
  }

  // =====================================================================
  // reads
  // =====================================================================

  async list(
    organizationId: string,
    principal: AuthPrincipal,
    filter: Omit<ItemListFilter, 'today' | 'soon'>,
  ): Promise<{ items: ItemDTO[]; total: number }> {
    const caps = await this.caps(principal, organizationId);
    const today = businessToday();
    const { items, total } = await this.repo.listItems(organizationId, {
      ...filter,
      today,
      soon: addDays(today, EXPIRY_SOON_DAYS),
    });
    const out = await Promise.all(items.map((r) => this.toItemDTO(r, caps, today)));
    return { items: out, total };
  }

  async get(
    organizationId: string,
    itemId: string,
    principal: AuthPrincipal,
  ): Promise<ItemDetailDTO> {
    const caps = await this.caps(principal, organizationId);
    const today = businessToday();
    const row = await this.repo.findItem(organizationId, itemId, today);
    if (!row) throw new NotFoundError('Item not found');
    const [batches, movements] = await Promise.all([
      this.repo.listBatches(itemId),
      this.repo.listMovements(itemId, MOVEMENTS_SHOWN),
    ]);
    return {
      ...(await this.toItemDTO(row, caps, today)),
      batches: batches.map((b) => this.toBatchDTO(b, today)),
      movements: movements.map((m) => this.toMovementDTO(m)),
    };
  }

  /**
   * The sale screen's item search ("بحث المادة / الباركود"): sellable items
   * (an exact barcode first) with their sellable batches, FEFO. Gated by
   * `sale.create`, so a seller needs no inventory permission; the cost is
   * still shown only with `inventory.cost.read`.
   */
  async sellable(
    organizationId: string,
    principal: AuthPrincipal,
    search: string | undefined,
    page: number,
    pageSize: number,
  ): Promise<{ items: Array<ItemDTO & { batches: BatchDTO[] }>; total: number }> {
    const caps = await this.caps(principal, organizationId);
    const today = businessToday();
    const { items, total } = await this.repo.listItems(organizationId, {
      search,
      status: 'sellable',
      today,
      soon: addDays(today, EXPIRY_SOON_DAYS),
      page,
      pageSize,
    });
    const batches = await this.repo.listSellableBatches(
      items.map((i) => i.id),
      today,
    );
    return {
      items: await Promise.all(
        items.map(async (i) => ({
          ...(await this.toItemDTO(i, caps, today)),
          batches: batches.filter((b) => b.item_id === i.id).map((b) => this.toBatchDTO(b, today)),
        })),
      ),
      total,
    };
  }

  // =====================================================================
  // writes
  // =====================================================================

  async create(
    organizationId: string,
    input: CreateItemInput,
    actor: SalesActor,
  ): Promise<{ item: ItemDetailDTO; created: boolean }> {
    const caps = await this.caps(actor.principal, organizationId);
    if (input.purchasePrice !== undefined && input.purchasePrice !== null) {
      this.require(caps, InventoryPermission.COST);
    }
    if (input.clientRequestId) {
      const prior = await this.repo.findItemByRequestId(organizationId, input.clientRequestId);
      if (prior) {
        return { item: await this.get(organizationId, prior.id, actor.principal), created: false };
      }
    }
    if (input.imageKey) await this.assertUploadedImage(input.imageKey);
    const author = await this.authorName(actor);
    let itemId: string;
    try {
      itemId = await this.db.transaction(async (tx) => {
        await this.assertBarcodeFree(organizationId, input.barcode ?? null, null, tx);
        const item = await this.repo.insertItem(
          {
            organizationId,
            name: input.name.trim(),
            itemType: input.itemType,
            unit: input.unit.trim(),
            barcode: input.barcode?.trim() || null,
            salePrice: input.salePrice,
            purchasePrice: input.purchasePrice ?? null,
            lowStockThreshold: input.lowStockThreshold ?? null,
            activeIngredient: input.activeIngredient?.trim() || null,
            company: input.company?.trim() || null,
            concentration: input.concentration?.trim() || null,
            packageSize: input.packageSize?.trim() || null,
            notes: input.notes?.trim() || null,
            imageKey: input.imageKey ?? null,
            ...(input.dose
              ? normalizeDoseProfile(input.dose, {
                  itemType: input.itemType,
                  activeIngredient: input.activeIngredient?.trim() || null,
                })
              : { doseConcentration: null, doseConcUnit: null, doseRules: [] }),
            createdByUserId: actor.principal.userId,
            createdByName: author,
            clientRequestId: input.clientRequestId ?? null,
          },
          tx,
        );
        const batch = await this.repo.insertBatch(
          {
            organizationId,
            itemId: item.id,
            batchNo: input.batch.batchNo?.trim() || null,
            expiryDate: input.batch.expiryDate,
            quantity: input.batch.quantity,
          },
          tx,
        );
        await this.repo.insertMovement(
          {
            organizationId,
            itemId: item.id,
            batchId: batch.id,
            itemName: item.name,
            batchNo: batch.batch_no,
            kind: 'OPENING',
            quantityDelta: input.batch.quantity,
            balanceAfter: input.batch.quantity,
            createdByUserId: actor.principal.userId,
            createdByName: author,
          },
          tx,
        );
        await this.recordAudit(tx, SalesAuditAction.ITEM_CREATED, item.id, actor, organizationId, {
          itemType: item.item_type,
          openingQuantity: input.batch.quantity,
        });
        return item.id;
      });
    } catch (err) {
      if (isUniqueViolation(err) && input.clientRequestId) {
        const prior = await this.repo.findItemByRequestId(organizationId, input.clientRequestId);
        if (prior) {
          return {
            item: await this.get(organizationId, prior.id, actor.principal),
            created: false,
          };
        }
      }
      throw err;
    }
    return { item: await this.get(organizationId, itemId, actor.principal), created: true };
  }

  async update(
    organizationId: string,
    itemId: string,
    input: UpdateItemInput,
    actor: SalesActor,
  ): Promise<ItemDetailDTO> {
    const caps = await this.caps(actor.principal, organizationId);
    if (input.purchasePrice !== undefined) this.require(caps, InventoryPermission.COST);
    if (input.imageKey) await this.assertUploadedImage(input.imageKey);
    let previousImage: string | null = null;
    await this.db.transaction(async (tx) => {
      const item = await this.mustLock(organizationId, itemId, tx);
      if (input.expectedVersion !== undefined && input.expectedVersion !== item.version) {
        throw new ConflictError('The item was changed meanwhile — reload and retry', {
          code: ErrorCode.INVENTORY_VERSION_CONFLICT,
        });
      }
      if (input.barcode !== undefined) {
        await this.assertBarcodeFree(organizationId, input.barcode ?? null, itemId, tx);
      }
      const patch: ItemPatch = {};
      if (input.name !== undefined) patch.name = input.name.trim();
      if (input.itemType !== undefined) patch.itemType = input.itemType;
      if (input.unit !== undefined) patch.unit = input.unit.trim();
      if (input.barcode !== undefined) patch.barcode = input.barcode?.trim() || null;
      if (input.salePrice !== undefined) patch.salePrice = input.salePrice;
      if (input.purchasePrice !== undefined) patch.purchasePrice = input.purchasePrice;
      if (input.lowStockThreshold !== undefined) patch.lowStockThreshold = input.lowStockThreshold;
      for (const k of [
        'activeIngredient',
        'company',
        'concentration',
        'packageSize',
        'notes',
      ] as const) {
        if (input[k] !== undefined) patch[k] = input[k]?.trim() || null;
      }
      if (input.imageKey !== undefined) {
        previousImage = item.image_key;
        patch.imageKey = input.imageKey;
      }
      if (input.dose !== undefined) {
        Object.assign(
          patch,
          normalizeDoseProfile(input.dose, {
            itemType: patch.itemType ?? item.item_type,
            activeIngredient:
              patch.activeIngredient !== undefined
                ? patch.activeIngredient
                : item.active_ingredient,
          }),
        );
      }
      await this.repo.updateItem(itemId, patch, tx);
      await this.recordAudit(tx, SalesAuditAction.ITEM_UPDATED, itemId, actor, organizationId, {
        fields: Object.keys(patch),
      });
    });
    if (input.imageKey !== undefined) {
      await deleteReplacedObjects(
        this.storage,
        this.log,
        [previousImage],
        [input.imageKey ?? null],
        {
          inventoryItemId: itemId,
        },
      );
    }
    return this.get(organizationId, itemId, actor.principal);
  }

  /** "تشغيلة جديدة" — a new batch with its own number / expiry; never touches other batches. */
  async addBatch(
    organizationId: string,
    itemId: string,
    input: { batchNo: string | null; expiryDate: string | null; quantity: number },
    actor: SalesActor,
  ): Promise<ItemDetailDTO> {
    const author = await this.authorName(actor);
    await this.db.transaction(async (tx) => {
      const item = await this.mustLock(organizationId, itemId, tx);
      this.assertNotArchived(item);
      const batchNo = input.batchNo?.trim() || null;
      if (await this.repo.findBatchByNo(itemId, batchNo, tx)) {
        throw new ConflictError('This batch number already exists for the item', {
          code: ErrorCode.INVENTORY_BATCH_EXISTS,
        });
      }
      const batch = await this.repo.insertBatch(
        { organizationId, itemId, batchNo, expiryDate: input.expiryDate, quantity: input.quantity },
        tx,
      );
      if (input.quantity > 0) {
        await this.repo.insertMovement(
          {
            organizationId,
            itemId,
            batchId: batch.id,
            itemName: item.name,
            batchNo,
            kind: 'NEW_BATCH',
            quantityDelta: input.quantity,
            balanceAfter: input.quantity,
            createdByUserId: actor.principal.userId,
            createdByName: author,
          },
          tx,
        );
      }
      await this.recordAudit(tx, SalesAuditAction.BATCH_ADDED, itemId, actor, organizationId, {
        batchId: batch.id,
        quantity: input.quantity,
      });
    });
    return this.get(organizationId, itemId, actor.principal);
  }

  /** Stock count correction of one batch (owner / explicit grant). The reason is required. */
  async correctStock(
    organizationId: string,
    itemId: string,
    batchId: string,
    input: { quantity: number; reason: string },
    actor: SalesActor,
  ): Promise<ItemDetailDTO> {
    const author = await this.authorName(actor);
    await this.db.transaction(async (tx) => {
      const item = await this.mustLock(organizationId, itemId, tx);
      const batch = await this.repo.lockBatch(organizationId, batchId, tx);
      if (!batch || batch.item_id !== item.id) throw new NotFoundError('Batch not found');
      const delta = input.quantity - batch.quantity;
      if (delta === 0) return;
      await this.repo.setBatchQuantity(batch.id, input.quantity, tx);
      await this.repo.insertMovement(
        {
          organizationId,
          itemId,
          batchId,
          itemName: item.name,
          batchNo: batch.batch_no,
          kind: 'CORRECTION',
          quantityDelta: delta,
          balanceAfter: input.quantity,
          note: input.reason.trim(),
          createdByUserId: actor.principal.userId,
          createdByName: author,
        },
        tx,
      );
      await this.recordAudit(tx, SalesAuditAction.STOCK_CORRECTED, itemId, actor, organizationId, {
        batchId,
        before: batch.quantity,
        after: input.quantity,
      });
    });
    return this.get(organizationId, itemId, actor.principal);
  }

  async archive(organizationId: string, itemId: string, actor: SalesActor): Promise<ItemDetailDTO> {
    await this.db.transaction(async (tx) => {
      const item = await this.mustLock(organizationId, itemId, tx);
      if (item.archived_at) return;
      await this.repo.setArchived(itemId, true, actor.principal.userId, tx);
      await this.recordAudit(tx, SalesAuditAction.ITEM_ARCHIVED, itemId, actor, organizationId);
    });
    return this.get(organizationId, itemId, actor.principal);
  }

  async restore(organizationId: string, itemId: string, actor: SalesActor): Promise<ItemDetailDTO> {
    await this.db.transaction(async (tx) => {
      const item = await this.mustLock(organizationId, itemId, tx);
      if (!item.archived_at) return;
      await this.repo.setArchived(itemId, false, actor.principal.userId, tx);
      await this.recordAudit(tx, SalesAuditAction.ITEM_RESTORED, itemId, actor, organizationId);
    });
    return this.get(organizationId, itemId, actor.principal);
  }

  /**
   * "حذف نهائي" — only an archived item. Its batches go; receipts keep their
   * snapshot lines and the movement journal keeps its rows (item id → NULL).
   */
  async remove(organizationId: string, itemId: string, actor: SalesActor): Promise<void> {
    let imageKey: string | null = null;
    await this.db.transaction(async (tx) => {
      const item = await this.mustLock(organizationId, itemId, tx);
      if (!item.archived_at) {
        throw new ConflictError('Archive the item before deleting it permanently', {
          code: ErrorCode.INVENTORY_ITEM_NOT_ARCHIVED,
        });
      }
      imageKey = item.image_key;
      await this.recordAudit(tx, SalesAuditAction.ITEM_DELETED, itemId, actor, organizationId, {
        name: item.name,
        hadReceipts: await this.repo.itemHasReceipts(itemId, tx),
      });
      await this.repo.deleteItem(itemId, tx);
    });
    await deleteReplacedObjects(this.storage, this.log, [imageKey], [], {
      inventoryItemId: itemId,
    });
  }

  // --- image --------------------------------------------------------------

  async requestImageUpload(input: { filename: string; mimeType: string; size: number }): Promise<{
    storageKey: string;
    uploadUrl: string;
    method: 'PUT';
    headers: Record<string, string>;
    expiresInSeconds: number;
  }> {
    this.assertImage(input.mimeType, input.size);
    const storageKey = buildObjectKey(StoragePrefix.organizationFiles, input.filename);
    const uploadUrl = await this.storage.getSignedUrl(storageKey, {
      operation: 'put',
      expiresIn: ITEM_IMAGE_UPLOAD_TTL_SECONDS,
      contentType: input.mimeType,
    });
    return {
      storageKey,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': input.mimeType },
      expiresInSeconds: ITEM_IMAGE_UPLOAD_TTL_SECONDS,
    };
  }

  // =====================================================================
  // helpers
  // =====================================================================

  private async mustLock(
    organizationId: string,
    itemId: string,
    tx: Knex.Transaction,
  ): Promise<ItemRow> {
    const item = await this.repo.lockItem(organizationId, itemId, tx);
    if (!item) throw new NotFoundError('Item not found');
    return item;
  }

  private assertNotArchived(item: ItemRow): void {
    if (item.archived_at) {
      throw new ConflictError('The item is archived — restore it first', {
        code: ErrorCode.INVENTORY_ITEM_ARCHIVED,
      });
    }
  }

  /** One barcode names one item of the organization (its batches share it). */
  private async assertBarcodeFree(
    organizationId: string,
    barcode: string | null,
    exceptId: string | null,
    tx: Knex.Transaction,
  ): Promise<void> {
    const code = barcode?.trim();
    if (!code) return;
    const other = await this.repo.findOtherByBarcode(organizationId, code, exceptId, tx);
    if (other) {
      throw new ConflictError('This barcode belongs to another item — add a batch to it instead', {
        code: ErrorCode.INVENTORY_BARCODE_TAKEN,
        details: [{ path: 'barcode', message: other.id, rule: 'unique' }],
      });
    }
  }

  private assertImage(mimeType: string, size: number): void {
    if (!Number.isInteger(size) || size <= 0 || size > MAX_ITEM_IMAGE_BYTES) {
      throw new BadRequestError(`image exceeds the ${MAX_ITEM_IMAGE_BYTES}-byte limit`, {
        code: ErrorCode.FILE_TOO_LARGE,
      });
    }
    if (!(ALLOWED_ITEM_IMAGE_MIME as readonly string[]).includes(mimeType)) {
      throw new BadRequestError(`MIME type "${mimeType}" is not allowed`, {
        code: ErrorCode.UNSUPPORTED_FILE_TYPE,
      });
    }
  }

  /** An uploaded organization image (also the receipt logo of slice C). */
  async assertUploadedImage(storageKey: string): Promise<void> {
    if (!storageKey.startsWith(`${StoragePrefix.organizationFiles}/`)) {
      throw new BadRequestError('storage key does not belong to organization uploads', {
        code: ErrorCode.STORAGE_KEY_MISMATCH,
      });
    }
    const head = await this.storage.head(storageKey);
    if (!head) {
      throw new BadRequestError('no uploaded object exists at that storage key', {
        code: ErrorCode.STORAGE_OBJECT_MISSING,
      });
    }
    this.assertImage(head.contentType ?? '', head.size);
  }

  /** A readable URL of an organization image (public or signed). */
  async imageUrl(key: string | null): Promise<string | null> {
    return this.readUrl(key);
  }

  private async readUrl(key: string | null): Promise<string | null> {
    if (!key) return null;
    try {
      return (
        this.storage.getPublicUrl(key) ??
        (await this.storage.getSignedUrl(key, {
          operation: 'get',
          expiresIn: ITEM_IMAGE_READ_TTL_SECONDS,
        }))
      );
    } catch (err) {
      this.log.warn({ err, key }, 'could not build an item image URL');
      return null;
    }
  }

  private async authorName(actor: SalesActor): Promise<string> {
    return (await this.userName(actor.principal.userId)) ?? actor.principal.userId;
  }

  private async recordAudit(
    tx: Knex.Transaction,
    action: string,
    itemId: string,
    actor: SalesActor,
    organizationId: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.audit.record(
      {
        action,
        entityType: SalesAuditEntity.ITEM,
        entityId: itemId,
        actorUserId: actor.principal.userId,
        metadata: { organizationId, ...extra },
        context: actor.context,
      },
      tx,
    );
  }

  async toItemDTO(r: ItemWithStockRow, caps: Caps, today: string): Promise<ItemDTO> {
    const total = Number(r.total_quantity ?? 0);
    const soon = addDays(today, EXPIRY_SOON_DAYS);
    return {
      id: r.id,
      name: r.name,
      itemType: r.item_type,
      unit: r.unit,
      barcode: r.barcode,
      salePrice: String(r.sale_price).split('.')[0]!,
      purchasePrice:
        InventoryService.has(caps, InventoryPermission.COST) && r.purchase_price !== null
          ? String(r.purchase_price).split('.')[0]!
          : null,
      lowStockThreshold: r.low_stock_threshold,
      activeIngredient: r.active_ingredient,
      company: r.company,
      concentration: r.concentration,
      packageSize: r.package_size,
      notes: r.notes,
      imageUrl: await this.readUrl(r.image_key),
      dose: toDoseDTO(r),
      archived: !!r.archived_at,
      totalQuantity: total,
      batchCount: Number(r.batch_count ?? 0),
      nearestExpiry: r.nearest_expiry,
      expiredQuantity: Number(r.expired_quantity ?? 0),
      lowStock: total <= (r.low_stock_threshold ?? DEFAULT_LOW_STOCK_THRESHOLD),
      outOfStock: total === 0,
      expiringSoon: r.nearest_expiry !== null && r.nearest_expiry <= soon,
      version: r.version,
      createdAt: r.created_at.toISOString(),
      updatedAt: r.updated_at.toISOString(),
    };
  }

  toBatchDTO(b: BatchRow, today: string): BatchDTO {
    const soon = addDays(today, EXPIRY_SOON_DAYS);
    return {
      id: b.id,
      batchNo: b.batch_no,
      expiryDate: b.expiry_date,
      quantity: b.quantity,
      expired: b.expiry_date !== null && b.expiry_date < today,
      expiringSoon: b.expiry_date !== null && b.expiry_date >= today && b.expiry_date <= soon,
    };
  }

  private toMovementDTO(m: MovementRow): MovementDTO {
    return {
      id: m.id,
      kind: m.kind,
      quantityDelta: m.quantity_delta,
      balanceAfter: m.balance_after,
      batchNo: m.batch_no,
      receiptId: m.receipt_id,
      receiptNo: m.receipt_no ?? null,
      returnId: m.return_id,
      returnNo: m.return_no ?? null,
      purchaseId: m.purchase_id ?? null,
      purchaseNo: m.purchase_no ?? null,
      note: m.note,
      createdByName: m.created_by_name,
      createdAt: m.created_at.toISOString(),
    };
  }
}

/** The item's dose profile with each rule's validity (the calculator offers `usable` rules only). */
export function toDoseDTO(r: ItemRow): ItemDoseDTO {
  const concentration = r.dose_concentration === null ? null : String(Number(r.dose_concentration));
  const profile: DoseProfile = {
    itemType: r.item_type,
    activeIngredient: r.active_ingredient,
    concentration,
    concUnit: r.dose_conc_unit,
  };
  return {
    concentration,
    concUnit: r.dose_conc_unit,
    rules: (r.dose_rules ?? []).map((rule) => {
      const issue = validateDoseRule(rule, profile);
      return { ...rule, issue, usable: rule.reviewed && issue === null };
    }),
  };
}
