import { Router, type RequestHandler } from 'express';
import { BadRequestError } from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import { asyncHandler } from '../../../shared/http/async-handler.js';
import { validate } from '../../../shared/http/validate.js';
import type { Container } from '../../../container.js';
import { ClientAccountPermission } from '../../client-accounts/domain/client-account.constants.js';
import { createAnyOrgPermissionGuard } from '../../finance/presentation/finance.routes.js';
import {
  createOrganizationMiddleware,
  requireOrganization,
} from '../../organizations/presentation/organization.middleware.js';
import { createOrganizationSubscriptionGuard } from '../../organizations/presentation/organization-subscription.middleware.js';
import { InventoryPermission, SalePermission } from '../../sales/domain/sales.constants.js';
import { withSalesOrg } from '../../sales/presentation/sales.routes.js';
import {
  OfficeCustomerPermission,
  OrgActivityPermission,
  ReceiptSettingsPermission,
} from '../domain/org-tools.constants.js';
import { OrgToolsController } from './org-tools.controller.js';
import {
  activityQuerySchema,
  createEntryBodySchema,
  customerParamsSchema,
  entriesQuerySchema,
  entryParamsSchema,
  logoUploadBodySchema,
  orgParamsSchema,
  pageQuerySchema,
  receiptSettingsBodySchema,
  saveDoseBodySchema,
  updateEntryBodySchema,
} from './org-tools.schemas.js';

/** MUST run after `withOrganization`. */
const onlyType = (type: string, what: string): RequestHandler =>
  asyncHandler((req, _res, next) => {
    if (requireOrganization(req).type !== type) {
      throw new BadRequestError(`${what} is only available for ${type.toLowerCase()}`, {
        code: ErrorCode.ORGANIZATION_TYPE_NOT_SUPPORTED,
      });
    }
    next();
  });
/** Clinic Dashboard V36 only — the V47 office spec has "لا حاسبة جرعات". */
const withClinic = onlyType('CLINIC', 'The dose calculator');
const withOffice = onlyType('VETERINARY_OFFICE', 'Customer dates and notes');

/** Whoever issues, reads or prints receipts sees the template they are printed with. */
const RECEIPT_THEME_READERS = [
  SalePermission.READ,
  SalePermission.CREATE,
  ClientAccountPermission.READ,
  ReceiptSettingsPermission.MANAGE,
];

/**
 * Slice C org tools (clinics + veterinary offices):
 *
 *  - `dose-calculations`            — V36 "حاسبة الجرعات" history (CLINIC, `inventory.item.read`)
 *  - `receipt-settings`             — "إعدادات الوصل" (read: any receipt reader; write: `receipt.settings.manage`)
 *  - `activity`                     — "سجل النشاط" (`org.activity.read`)
 *  - `office-customers/:id/entries` — V47 customer "المواعيد والتذكيرات" / "الملاحظات" (OFFICE)
 *  - `office-dates`                 — V47 "المواعيد والتذكيرات" (OFFICE, `office.customer.read`)
 *
 * Chain per route: authenticate → validate → withOrganization → type →
 * permission → operability. The service scopes every query to the URL org.
 */
export function createOrgToolsRouter(c: Container): Router {
  const ctrl = new OrgToolsController(c.orgToolsService);
  const { withOrganization, authorizeOrg } = createOrganizationMiddleware({
    organizations: c.organizationRepository,
    authz: c.authorizationService,
  });
  const activeSubscription = createOrganizationSubscriptionGuard({
    subscriptions: c.farmSubscriptionRenewalRepository,
    authz: c.authorizationService,
  });
  const anyOf = createAnyOrgPermissionGuard(c);
  const gate = (permission: string, ...extra: RequestHandler[]): RequestHandler[] => [
    withOrganization,
    withSalesOrg,
    ...extra,
    authorizeOrg(permission),
    activeSubscription,
  ];
  const base = '/:organizationId';
  const entries = `${base}/office-customers/:clientId/entries`;

  // Authenticated per route (never `r.use`): a path-less `/organizations`
  // mount must not gate the public routes mounted after it.
  const r = Router();

  // --- dose calculator ----------------------------------------------------------
  r.get(
    `${base}/dose-calculations`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: pageQuerySchema }),
    ...gate(InventoryPermission.READ, withClinic),
    asyncHandler(ctrl.listCalculations),
  );
  r.post(
    `${base}/dose-calculations`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: saveDoseBodySchema }),
    ...gate(InventoryPermission.READ, withClinic),
    asyncHandler(ctrl.saveCalculation),
  );

  // --- receipt settings -----------------------------------------------------------
  r.get(
    `${base}/receipt-settings`,
    c.authenticate,
    validate({ params: orgParamsSchema }),
    withOrganization,
    withSalesOrg,
    anyOf(RECEIPT_THEME_READERS),
    activeSubscription,
    asyncHandler(ctrl.getReceiptSettings),
  );
  r.put(
    `${base}/receipt-settings`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: receiptSettingsBodySchema }),
    ...gate(ReceiptSettingsPermission.MANAGE),
    asyncHandler(ctrl.updateReceiptSettings),
  );
  r.post(
    `${base}/receipt-settings/logo-upload-url`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: logoUploadBodySchema }),
    ...gate(ReceiptSettingsPermission.MANAGE),
    asyncHandler(ctrl.logoUpload),
  );

  // --- activity log ---------------------------------------------------------------
  r.get(
    `${base}/activity`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: activityQuerySchema }),
    ...gate(OrgActivityPermission.READ),
    asyncHandler(ctrl.activity),
  );

  // --- office customer dates / notes ------------------------------------------------
  r.get(
    `${base}/office-dates`,
    c.authenticate,
    validate({ params: orgParamsSchema }),
    ...gate(OfficeCustomerPermission.READ, withOffice),
    asyncHandler(ctrl.upcomingDates),
  );
  r.get(
    entries,
    c.authenticate,
    validate({ params: customerParamsSchema, query: entriesQuerySchema }),
    ...gate(OfficeCustomerPermission.READ, withOffice),
    asyncHandler(ctrl.listEntries),
  );
  r.post(
    entries,
    c.authenticate,
    validate({ params: customerParamsSchema, body: createEntryBodySchema }),
    ...gate(OfficeCustomerPermission.MANAGE, withOffice),
    asyncHandler(ctrl.createEntry),
  );
  r.patch(
    `${entries}/:entryId`,
    c.authenticate,
    validate({ params: entryParamsSchema, body: updateEntryBodySchema }),
    ...gate(OfficeCustomerPermission.MANAGE, withOffice),
    asyncHandler(ctrl.updateEntry),
  );
  r.delete(
    `${entries}/:entryId`,
    c.authenticate,
    validate({ params: entryParamsSchema }),
    ...gate(OfficeCustomerPermission.MANAGE, withOffice),
    asyncHandler(ctrl.deleteEntry),
  );
  return r;
}
