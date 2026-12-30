import { Router, type RequestHandler } from 'express';
import { BadRequestError } from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import { asyncHandler } from '../../../shared/http/async-handler.js';
import { validate } from '../../../shared/http/validate.js';
import type { Container } from '../../../container.js';
import {
  createOrganizationMiddleware,
  requireOrganization,
} from '../../organizations/presentation/organization.middleware.js';
import { createOrganizationSubscriptionGuard } from '../../organizations/presentation/organization-subscription.middleware.js';
import {
  InventoryPermission,
  SalePermission,
  SALES_ORGANIZATION_TYPES,
} from '../domain/sales.constants.js';
import { SalesController } from './sales.controller.js';
import {
  addBatchBodySchema,
  batchParamsSchema,
  clientParamsSchema,
  correctStockBodySchema,
  createItemBodySchema,
  createReceiptBodySchema,
  createReturnBodySchema,
  imageUploadBodySchema,
  itemParamsSchema,
  itemsQuerySchema,
  orgParamsSchema,
  pageQuerySchema,
  receiptParamsSchema,
  receiptsQuerySchema,
  reissueReceiptBodySchema,
  returnsQuerySchema,
  sellableQuerySchema,
  updateItemBodySchema,
  viewerItemsQuerySchema,
  viewerParamsSchema,
  voidReceiptBodySchema,
} from './sales.schemas.js';

/** MUST run after `withOrganization` — only clinics and veterinary offices keep stock and receipts. */
export const withSalesOrg: RequestHandler = asyncHandler((req, _res, next) => {
  const org = requireOrganization(req);
  if (!(SALES_ORGANIZATION_TYPES as readonly string[]).includes(org.type)) {
    throw new BadRequestError('Inventory and sales are only available for clinics and offices', {
      code: ErrorCode.ORGANIZATION_TYPE_NOT_SUPPORTED,
    });
  }
  next();
});

/**
 * `/organizations/:organizationId/inventory*` and `/sales*` — the private
 * stock ("المواد والمخزون"), receipts ("بيع جديد" / "الوصولات") and returns.
 * Chain per route: authenticate → validate → withOrganization → CLINIC |
 * VETERINARY_OFFICE → `authorizeOrg(<exact permission>)` → operability (an
 * expired subscription locks owner and staff alike). The services scope every
 * query to the URL organization.
 */
export function createOrgSalesRouter(c: Container): Router {
  const ctrl = new SalesController(c.inventoryService, c.salesService);
  const { withOrganization, authorizeOrg } = createOrganizationMiddleware({
    organizations: c.organizationRepository,
    authz: c.authorizationService,
  });
  const activeSubscription = createOrganizationSubscriptionGuard({
    subscriptions: c.farmSubscriptionRenewalRepository,
    authz: c.authorizationService,
  });
  const gate = (permission: string): RequestHandler[] => [
    withOrganization,
    withSalesOrg,
    authorizeOrg(permission),
    activeSubscription,
  ];
  const inv = '/:organizationId/inventory/items';
  const sales = '/:organizationId/sales';

  // Authenticated per route (never `r.use`): a path-less `/organizations`
  // mount must not gate the public routes mounted after it.
  const r = Router();
  r.get(
    inv,
    c.authenticate,
    validate({ params: orgParamsSchema, query: itemsQuerySchema }),
    ...gate(InventoryPermission.READ),
    asyncHandler(ctrl.listItems),
  );
  r.post(
    inv,
    c.authenticate,
    validate({ params: orgParamsSchema, body: createItemBodySchema }),
    ...gate(InventoryPermission.MANAGE),
    asyncHandler(ctrl.createItem),
  );
  r.post(
    `${inv}/image-upload`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: imageUploadBodySchema }),
    ...gate(InventoryPermission.MANAGE),
    asyncHandler(ctrl.imageUpload),
  );
  r.get(
    `${inv}/:itemId`,
    c.authenticate,
    validate({ params: itemParamsSchema }),
    ...gate(InventoryPermission.READ),
    asyncHandler(ctrl.getItem),
  );
  r.patch(
    `${inv}/:itemId`,
    c.authenticate,
    validate({ params: itemParamsSchema, body: updateItemBodySchema }),
    ...gate(InventoryPermission.MANAGE),
    asyncHandler(ctrl.updateItem),
  );
  r.post(
    `${inv}/:itemId/batches`,
    c.authenticate,
    validate({ params: itemParamsSchema, body: addBatchBodySchema }),
    ...gate(InventoryPermission.MANAGE),
    asyncHandler(ctrl.addBatch),
  );
  r.patch(
    `${inv}/:itemId/batches/:batchId`,
    c.authenticate,
    validate({ params: batchParamsSchema, body: correctStockBodySchema }),
    ...gate(InventoryPermission.ADJUST),
    asyncHandler(ctrl.correctStock),
  );
  r.post(
    `${inv}/:itemId/archive`,
    c.authenticate,
    validate({ params: itemParamsSchema }),
    ...gate(InventoryPermission.MANAGE),
    asyncHandler(ctrl.archiveItem),
  );
  r.post(
    `${inv}/:itemId/restore`,
    c.authenticate,
    validate({ params: itemParamsSchema }),
    ...gate(InventoryPermission.MANAGE),
    asyncHandler(ctrl.restoreItem),
  );
  r.delete(
    `${inv}/:itemId`,
    c.authenticate,
    validate({ params: itemParamsSchema }),
    ...gate(InventoryPermission.DELETE),
    asyncHandler(ctrl.deleteItem),
  );

  r.get(
    `${sales}/sellable-items`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: sellableQuerySchema }),
    ...gate(SalePermission.CREATE),
    asyncHandler(ctrl.sellable),
  );
  r.get(
    `${sales}/receipts`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: receiptsQuerySchema }),
    ...gate(SalePermission.READ),
    asyncHandler(ctrl.listReceipts),
  );
  r.post(
    `${sales}/receipts`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: createReceiptBodySchema }),
    ...gate(SalePermission.CREATE),
    asyncHandler(ctrl.createReceipt),
  );
  r.get(
    `${sales}/receipts/:receiptId`,
    c.authenticate,
    validate({ params: receiptParamsSchema }),
    ...gate(SalePermission.READ),
    asyncHandler(ctrl.getReceipt),
  );
  // "تعديل الوصل" / "حذف الوصل" — never an UPDATE / DELETE of the receipt: a
  // void (+ a corrected receipt), history kept. Owner / explicit grant only.
  r.post(
    `${sales}/receipts/:receiptId/reissue`,
    c.authenticate,
    validate({ params: receiptParamsSchema, body: reissueReceiptBodySchema }),
    ...gate(SalePermission.EDIT),
    asyncHandler(ctrl.reissueReceipt),
  );
  r.post(
    `${sales}/receipts/:receiptId/void`,
    c.authenticate,
    validate({ params: receiptParamsSchema, body: voidReceiptBodySchema }),
    ...gate(SalePermission.DELETE),
    asyncHandler(ctrl.voidReceipt),
  );
  r.post(
    `${sales}/receipts/:receiptId/returns`,
    c.authenticate,
    validate({ params: receiptParamsSchema, body: createReturnBodySchema }),
    ...gate(SalePermission.RETURN),
    asyncHandler(ctrl.createReturn),
  );
  r.get(
    `${sales}/returns`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: returnsQuerySchema }),
    ...gate(SalePermission.READ),
    asyncHandler(ctrl.listReturns),
  );
  r.get(
    `${sales}/clients/:clientId/items`,
    c.authenticate,
    validate({ params: clientParamsSchema, query: pageQuerySchema }),
    ...gate(SalePermission.READ),
    asyncHandler(ctrl.clientItems),
  );
  return r;
}

/**
 * `/me/client-sales/:relationId/receipts` — the client's own receipts in one
 * relationship ("الوصولات"). Authentication only; the service enforces the
 * current accepted link, the active organization and the shared section.
 */
export function createMySalesRouter(c: Container): Router {
  const ctrl = new SalesController(c.inventoryService, c.salesService);
  const r = Router();
  r.get(
    '/:relationId/receipts',
    c.authenticate,
    validate({ params: viewerParamsSchema, query: pageQuerySchema }),
    asyncHandler(ctrl.viewerReceipts),
  );
  // "المواد" — the client's material lines in this relationship (section `finitems`).
  r.get(
    '/:relationId/items',
    c.authenticate,
    validate({ params: viewerParamsSchema, query: viewerItemsQuerySchema }),
    asyncHandler(ctrl.viewerItems),
  );
  return r;
}
