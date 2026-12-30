import { Router, type RequestHandler } from 'express';
import { ForbiddenError } from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import { asyncHandler } from '../../../shared/http/async-handler.js';
import { validate } from '../../../shared/http/validate.js';
import type { Container } from '../../../container.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import { ClientAccountPermission } from '../../client-accounts/domain/client-account.constants.js';
import {
  createOrganizationMiddleware,
  requireOrganization,
} from '../../organizations/presentation/organization.middleware.js';
import { createOrganizationSubscriptionGuard } from '../../organizations/presentation/organization-subscription.middleware.js';
import { InventoryPermission } from '../../sales/domain/sales.constants.js';
import { withSalesOrg } from '../../sales/presentation/sales.routes.js';
import {
  ExpensePermission,
  PurchasePermission,
  ReportPermission,
  SupplierPermission,
} from '../domain/finance.constants.js';
import { JOURNAL_READ_PERMISSIONS } from '../application/finance-report.service.js';
import { FinanceController } from './finance.controller.js';
import {
  createExpenseBodySchema,
  createPurchaseBodySchema,
  createPurchaseReturnBodySchema,
  createSupplierBodySchema,
  expenseParamsSchema,
  expensesQuerySchema,
  journalQuerySchema,
  markAlertsReadBodySchema,
  orgParamsSchema,
  purchaseParamsSchema,
  purchaseReturnsQuerySchema,
  purchasesQuerySchema,
  reportQuerySchema,
  supplierParamsSchema,
  supplierPaymentBodySchema,
  suppliersQuerySchema,
  updateSupplierBodySchema,
} from './finance.schemas.js';

/** Permissions whose holders see at least one group of "التنبيهات". */
const ALERT_PERMISSIONS = [
  InventoryPermission.READ,
  ClientAccountPermission.READ,
  SupplierPermission.READ,
  // Slice C: an office's customer dates ("المواعيد والتذكيرات").
  'office.customer.read',
];

/**
 * Any one of `permissions` (same ACTIVE-organization rule as `authorizeOrg`).
 * MUST run after `withOrganization`. Shared by the finance and org-tools routes.
 */
export function createAnyOrgPermissionGuard(
  c: Container,
): (permissions: readonly string[]) => RequestHandler {
  return (permissions) =>
    asyncHandler(async (req, _res, next) => {
      const principal = requireAuth(req);
      const org = requireOrganization(req);
      if (!c.authorizationService.isAdmin(principal) && org.status !== 'ACTIVE') {
        throw new ForbiddenError(
          `Organization is ${org.status.toLowerCase()} — operations are restricted`,
          { code: ErrorCode.ORGANIZATION_NOT_ACTIVE },
        );
      }
      for (const p of permissions) {
        if (await c.authorizationService.canInOrganization(principal, p, org.id)) return next();
      }
      throw new ForbiddenError('Missing required organization permission', {
        code: ErrorCode.PERMISSION_DENIED,
      });
    });
}

/**
 * `/organizations/:organizationId/{suppliers,purchases,purchase-returns,
 * expenses,finance}*` — finance slice B for clinics and veterinary offices.
 * Chain per route: authenticate → validate → withOrganization → CLINIC |
 * VETERINARY_OFFICE → `authorizeOrg(<exact permission>)` → operability.
 */
export function createOrgFinanceRouter(c: Container): Router {
  const ctrl = new FinanceController(c.financeService, c.financeReportService);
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
  const anyOf = createAnyOrgPermissionGuard(c);

  const base = '/:organizationId';
  const r = Router();

  // --- suppliers -----------------------------------------------------------
  r.get(
    `${base}/suppliers`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: suppliersQuerySchema }),
    ...gate(SupplierPermission.READ),
    asyncHandler(ctrl.listSuppliers),
  );
  r.post(
    `${base}/suppliers`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: createSupplierBodySchema }),
    ...gate(SupplierPermission.MANAGE),
    asyncHandler(ctrl.createSupplier),
  );
  r.get(
    `${base}/suppliers/:supplierId`,
    c.authenticate,
    validate({ params: supplierParamsSchema }),
    ...gate(SupplierPermission.READ),
    asyncHandler(ctrl.getSupplier),
  );
  r.patch(
    `${base}/suppliers/:supplierId`,
    c.authenticate,
    validate({ params: supplierParamsSchema, body: updateSupplierBodySchema }),
    ...gate(SupplierPermission.MANAGE),
    asyncHandler(ctrl.updateSupplier),
  );
  r.post(
    `${base}/suppliers/:supplierId/payments`,
    c.authenticate,
    validate({ params: supplierParamsSchema, body: supplierPaymentBodySchema }),
    ...gate(SupplierPermission.PAYMENT),
    asyncHandler(ctrl.paySupplier),
  );

  // --- purchases -------------------------------------------------------------
  r.get(
    `${base}/purchases`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: purchasesQuerySchema }),
    ...gate(PurchasePermission.READ),
    asyncHandler(ctrl.listPurchases),
  );
  r.post(
    `${base}/purchases`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: createPurchaseBodySchema }),
    ...gate(PurchasePermission.CREATE),
    asyncHandler(ctrl.createPurchase),
  );
  r.get(
    `${base}/purchases/:purchaseId`,
    c.authenticate,
    validate({ params: purchaseParamsSchema }),
    ...gate(PurchasePermission.READ),
    asyncHandler(ctrl.getPurchase),
  );
  r.post(
    `${base}/purchases/:purchaseId/returns`,
    c.authenticate,
    validate({ params: purchaseParamsSchema, body: createPurchaseReturnBodySchema }),
    ...gate(PurchasePermission.RETURN),
    asyncHandler(ctrl.createPurchaseReturn),
  );
  r.get(
    `${base}/purchase-returns`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: purchaseReturnsQuerySchema }),
    ...gate(PurchasePermission.READ),
    asyncHandler(ctrl.listPurchaseReturns),
  );

  // --- expenses -----------------------------------------------------------------
  r.get(
    `${base}/expenses`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: expensesQuerySchema }),
    ...gate(ExpensePermission.READ),
    asyncHandler(ctrl.listExpenses),
  );
  r.post(
    `${base}/expenses`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: createExpenseBodySchema }),
    ...gate(ExpensePermission.MANAGE),
    asyncHandler(ctrl.createExpense),
  );
  r.delete(
    `${base}/expenses/:expenseId`,
    c.authenticate,
    validate({ params: expenseParamsSchema }),
    ...gate(ExpensePermission.MANAGE),
    asyncHandler(ctrl.deleteExpense),
  );

  // --- reports + alerts -----------------------------------------------------------
  r.get(
    `${base}/finance/reports`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: reportQuerySchema }),
    ...gate(ReportPermission.READ),
    asyncHandler(ctrl.report),
  );
  r.get(
    `${base}/finance/alerts`,
    c.authenticate,
    validate({ params: orgParamsSchema }),
    withOrganization,
    withSalesOrg,
    anyOf(ALERT_PERMISSIONS),
    activeSubscription,
    asyncHandler(ctrl.alerts),
  );
  // "تحديد كمقروء" / "تحديد الكل كمقروء" — the caller's own read marks.
  r.post(
    `${base}/finance/alerts/read`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: markAlertsReadBodySchema }),
    withOrganization,
    withSalesOrg,
    anyOf(ALERT_PERMISSIONS),
    activeSubscription,
    asyncHandler(ctrl.markAlertsRead),
  );
  // "السجلات" — each movement kind filtered by its own read permission.
  r.get(
    `${base}/finance/journal`,
    c.authenticate,
    validate({ params: orgParamsSchema, query: journalQuerySchema }),
    withOrganization,
    withSalesOrg,
    anyOf(JOURNAL_READ_PERMISSIONS),
    activeSubscription,
    asyncHandler(ctrl.journal),
  );
  return r;
}
