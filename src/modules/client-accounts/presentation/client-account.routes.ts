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
  ACCOUNT_ORGANIZATION_TYPES,
  ClientAccountPermission,
} from '../domain/client-account.constants.js';
import { ClientAccountController } from './client-account.controller.js';
import {
  accountParamsSchema,
  adjustmentBodySchema,
  chargeBodySchema,
  debtorsQuerySchema,
  entriesQuerySchema,
  entryParamsSchema,
  orgParamsSchema,
  paymentBodySchema,
  reverseBodySchema,
  statementQuerySchema,
  viewerParamsSchema,
  viewerPaymentsQuerySchema,
} from './client-account.schemas.js';

/** MUST run after `withOrganization` — only clinics and veterinary offices keep client accounts. */
const withAccountOrg: RequestHandler = asyncHandler((req, _res, next) => {
  const org = requireOrganization(req);
  if (!(ACCOUNT_ORGANIZATION_TYPES as readonly string[]).includes(org.type)) {
    throw new BadRequestError('Client accounts are only available for clinics and offices', {
      code: ErrorCode.ORGANIZATION_TYPE_NOT_SUPPORTED,
    });
  }
  next();
});

/**
 * `/organizations/:organizationId/client-accounts*` — the organization's
 * client accounts ("الديون", "تسجيل تسديد", "كشف الحساب"). Chain per route:
 * authenticate → validate → withOrganization → CLINIC | VETERINARY_OFFICE →
 * `authorizeOrg(<exact permission>)` (centralized AuthorizationService: role ∪
 * supervisor grants, OWNER / ADMIN override; ACTIVE org + member) → operability
 * (an expired subscription locks owner and staff alike). The service scopes
 * every query to the URL organization.
 */
export function createOrgClientAccountRouter(c: Container): Router {
  const ctrl = new ClientAccountController(c.clientAccountService);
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
    withAccountOrg,
    authorizeOrg(permission),
    activeSubscription,
  ];
  const base = '/:organizationId/client-accounts';

  // Authenticated per route (never `r.use`): a path-less `/organizations`
  // mount must not gate the public routes mounted after it.
  const r = Router();
  r.get(
    base,
    c.authenticate,
    validate({ params: orgParamsSchema, query: debtorsQuerySchema }),
    ...gate(ClientAccountPermission.READ),
    asyncHandler(ctrl.debtors),
  );
  r.get(
    `${base}/summary`,
    c.authenticate,
    validate({ params: orgParamsSchema }),
    ...gate(ClientAccountPermission.READ),
    asyncHandler(ctrl.summary),
  );
  r.get(
    `${base}/:clientId`,
    c.authenticate,
    validate({ params: accountParamsSchema }),
    ...gate(ClientAccountPermission.READ),
    asyncHandler(ctrl.get),
  );
  r.get(
    `${base}/:clientId/entries`,
    c.authenticate,
    validate({ params: accountParamsSchema, query: entriesQuerySchema }),
    ...gate(ClientAccountPermission.READ),
    asyncHandler(ctrl.entries),
  );
  r.get(
    `${base}/:clientId/entries/:entryId`,
    c.authenticate,
    validate({ params: entryParamsSchema }),
    ...gate(ClientAccountPermission.READ),
    asyncHandler(ctrl.entry),
  );
  r.get(
    `${base}/:clientId/statement`,
    c.authenticate,
    validate({ params: accountParamsSchema, query: statementQuerySchema }),
    ...gate(ClientAccountPermission.READ),
    asyncHandler(ctrl.statement),
  );
  r.post(
    `${base}/:clientId/charges`,
    c.authenticate,
    validate({ params: accountParamsSchema, body: chargeBodySchema }),
    ...gate(ClientAccountPermission.CHARGE),
    asyncHandler(ctrl.charge),
  );
  r.post(
    `${base}/:clientId/payments`,
    c.authenticate,
    validate({ params: accountParamsSchema, body: paymentBodySchema }),
    ...gate(ClientAccountPermission.PAYMENT),
    asyncHandler(ctrl.payment),
  );
  // "خصم / تسوية": a CREDIT that lowers the debt without money (never counted
  // as paid). Owner / explicit `client.account.reverse` grant only; bounded by
  // the locked balance (409); required internal reason; idempotent on
  // `requestId`; reversible like any entry.
  r.post(
    `${base}/:clientId/adjustments`,
    c.authenticate,
    validate({ params: accountParamsSchema, body: adjustmentBodySchema }),
    ...gate(ClientAccountPermission.ADJUST),
    asyncHandler(ctrl.adjustment),
  );
  r.post(
    `${base}/:clientId/entries/:entryId/reverse`,
    c.authenticate,
    validate({ params: entryParamsSchema, body: reverseBodySchema }),
    ...gate(ClientAccountPermission.REVERSE),
    asyncHandler(ctrl.reverse),
  );
  return r;
}

/**
 * `/me/client-accounts/:relationId*` — the client's own account in one
 * relationship (breeder "عياداتي", field owner "عيادات الحقل", office customer
 * "مكاتبي البيطرية"). Authentication only; the service enforces the current
 * accepted link, the active organization and the shared section — anything
 * else 404s.
 */
export function createMyClientAccountRouter(c: Container): Router {
  const ctrl = new ClientAccountController(c.clientAccountService);
  const r = Router();
  r.get(
    '/:relationId',
    c.authenticate,
    validate({ params: viewerParamsSchema }),
    asyncHandler(ctrl.viewerAccount),
  );
  r.get(
    '/:relationId/payments',
    c.authenticate,
    validate({ params: viewerParamsSchema, query: viewerPaymentsQuerySchema }),
    asyncHandler(ctrl.viewerPayments),
  );
  r.get(
    '/:relationId/statement',
    c.authenticate,
    validate({ params: viewerParamsSchema, query: statementQuerySchema }),
    asyncHandler(ctrl.viewerStatement),
  );
  r.post(
    '/:relationId/read',
    c.authenticate,
    validate({ params: viewerParamsSchema }),
    asyncHandler(ctrl.viewerRead),
  );
  return r;
}
