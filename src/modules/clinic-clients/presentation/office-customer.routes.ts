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
import { ClinicClientController } from './clinic-client.controller.js';
import {
  accountLookupBodySchema,
  clientParamsSchema,
  createCustomerBodySchema,
  customerLinkBodySchema,
  listCustomersQuerySchema,
  organizationIdParamSchema,
  saveCustomerSectionsBodySchema,
  updateCustomerBodySchema,
} from './clinic-client.schemas.js';

/** MUST run after `withOrganization` — only a VETERINARY_OFFICE has customers. */
const withOffice: RequestHandler = asyncHandler((req, _res, next) => {
  if (requireOrganization(req).type !== 'VETERINARY_OFFICE') {
    throw new BadRequestError('Customers are only available for veterinary offices', {
      code: ErrorCode.ORGANIZATION_TYPE_NOT_SUPPORTED,
    });
  }
  next();
});

/**
 * `/organizations/:organizationId/office-customers*` — Veterinary Office
 * Dashboard V47 "الزبائن". The same relationship model (and service) as a
 * clinic's breeders, with kind CUSTOMER: a manual (virtual) customer usable at
 * once, linked to an app account only after that user accepts.
 *
 * Chain: authenticate → withOrganization → VETERINARY_OFFICE only →
 * `authorizeOrg('office.customer.read' | '.manage')` → operability. Every
 * service read / write is also scoped to `organization_id`, so another
 * office's customer id 404s.
 */
export function createOfficeCustomerRouter(c: Container): Router {
  const ctrl = new ClinicClientController(c.clinicClientService);
  const { withOrganization, authorizeOrg } = createOrganizationMiddleware({
    organizations: c.organizationRepository,
    authz: c.authorizationService,
  });
  const activeSubscription = createOrganizationSubscriptionGuard({
    subscriptions: c.farmSubscriptionRenewalRepository,
    authz: c.authorizationService,
  });
  // Authenticated per route (never `r.use`): a path-less `/organizations`
  // mount must not gate the public routes mounted after it.
  const read = [
    withOrganization,
    withOffice,
    authorizeOrg('office.customer.read'),
    activeSubscription,
  ];
  const manage = [
    withOrganization,
    withOffice,
    authorizeOrg('office.customer.manage'),
    activeSubscription,
  ];
  const base = '/:organizationId/office-customers';

  const r = Router();
  r.get(
    base,
    c.authenticate,
    validate({ params: organizationIdParamSchema, query: listCustomersQuerySchema }),
    ...read,
    asyncHandler(ctrl.listCustomers),
  );
  r.get(
    `${base}/counts`,
    c.authenticate,
    validate({ params: organizationIdParamSchema }),
    ...read,
    asyncHandler(ctrl.customerCounts),
  );
  // "تخصيص الأيقونات" — the same section settings as a clinic's breeders,
  // kind fixed to CUSTOMER (one / all / future / all+future).
  r.get(
    `${base}/section-defaults`,
    c.authenticate,
    validate({ params: organizationIdParamSchema }),
    ...read,
    asyncHandler(ctrl.customerSectionDefaults),
  );
  r.put(
    `${base}/sections`,
    c.authenticate,
    validate({ params: organizationIdParamSchema, body: saveCustomerSectionsBodySchema }),
    ...manage,
    asyncHandler(ctrl.saveSections),
  );
  r.post(
    base,
    c.authenticate,
    validate({ params: organizationIdParamSchema, body: createCustomerBodySchema }),
    ...manage,
    asyncHandler(ctrl.createCustomer),
  );
  r.post(
    `${base}/account-lookup`,
    c.authenticate,
    validate({ params: organizationIdParamSchema, body: accountLookupBodySchema }),
    ...manage,
    asyncHandler(ctrl.lookupAccount),
  );
  r.post(
    `${base}/links`,
    c.authenticate,
    validate({ params: organizationIdParamSchema, body: customerLinkBodySchema }),
    ...manage,
    asyncHandler(ctrl.requestCustomerLink),
  );
  r.get(
    `${base}/:clientId`,
    c.authenticate,
    validate({ params: clientParamsSchema }),
    ...read,
    asyncHandler(ctrl.get),
  );
  r.patch(
    `${base}/:clientId`,
    c.authenticate,
    validate({ params: clientParamsSchema, body: updateCustomerBodySchema }),
    ...manage,
    asyncHandler(ctrl.update),
  );
  r.post(
    `${base}/:clientId/cancel-link`,
    c.authenticate,
    validate({ params: clientParamsSchema }),
    ...manage,
    asyncHandler(ctrl.cancelLink),
  );
  r.post(
    `${base}/:clientId/archive`,
    c.authenticate,
    validate({ params: clientParamsSchema }),
    ...manage,
    asyncHandler(ctrl.archive),
  );
  r.post(
    `${base}/:clientId/restore`,
    c.authenticate,
    validate({ params: clientParamsSchema }),
    ...manage,
    asyncHandler(ctrl.restore),
  );
  return r;
}
