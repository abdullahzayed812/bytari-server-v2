import { Router, type RequestHandler } from 'express';
import { asyncHandler } from '../../../shared/http/async-handler.js';
import { validate } from '../../../shared/http/validate.js';
import type { Container } from '../../../container.js';
import {
  createOrganizationMiddleware,
  requireOrganization,
} from '../../organizations/presentation/organization.middleware.js';
import { createOrganizationSubscriptionGuard } from '../../organizations/presentation/organization-subscription.middleware.js';
import { VeterinaryCarePolicy } from '../../veterinary-care/domain/veterinary-care.policy.js';
import { ClinicClientController } from './clinic-client.controller.js';
import {
  accountLookupBodySchema,
  breederLinkBodySchema,
  clientParamsSchema,
  createBreederBodySchema,
  farmLookupBodySchema,
  fieldLinkBodySchema,
  fieldManageBodySchema,
  listClientsQuerySchema,
  myRelationsQuerySchema,
  organizationIdParamSchema,
  photoUploadUrlBodySchema,
  relationIdParamSchema,
  respondBodySchema,
  saveSectionsBodySchema,
  sectionsQuerySchema,
  setPhotoBodySchema,
  updateClientBodySchema,
} from './clinic-client.schemas.js';

/** MUST run after `withOrganization` — non-CLINIC organizations get 400. */
const withClinic: RequestHandler = asyncHandler((req, _res, next) => {
  VeterinaryCarePolicy.assertVeterinaryOrgType(requireOrganization(req));
  next();
});

/**
 * `/organizations/:organizationId/clinic-clients*` — the clinic dashboard's
 * breeders + fields. Chain: authenticate → withOrganization → CLINIC only →
 * `authorizeOrg('clinic.client.read' | '.manage')` (ACTIVE org + member) →
 * clinic operability (an expired subscription locks owner and staff alike).
 */
export function createOrgClinicClientRouter(c: Container): Router {
  const ctrl = new ClinicClientController(c.clinicClientService, c.farmJoinService);
  const { withOrganization, authorizeOrg } = createOrganizationMiddleware({
    organizations: c.organizationRepository,
    authz: c.authorizationService,
  });
  const activeSubscription = createOrganizationSubscriptionGuard({
    subscriptions: c.farmSubscriptionRenewalRepository,
    authz: c.authorizationService,
  });
  const read = [
    withOrganization,
    withClinic,
    authorizeOrg('clinic.client.read'),
    activeSubscription,
  ];
  const manage = [
    withOrganization,
    withClinic,
    authorizeOrg('clinic.client.manage'),
    activeSubscription,
  ];
  const base = '/:organizationId/clinic-clients';

  const r = Router();
  r.use(c.authenticate);

  r.get(
    base,
    validate({ params: organizationIdParamSchema, query: listClientsQuerySchema }),
    ...read,
    asyncHandler(ctrl.list),
  );
  r.get(
    `${base}/section-defaults`,
    validate({ params: organizationIdParamSchema, query: sectionsQuerySchema }),
    ...read,
    asyncHandler(ctrl.getDefaultSections),
  );
  r.put(
    `${base}/sections`,
    validate({ params: organizationIdParamSchema, body: saveSectionsBodySchema }),
    ...manage,
    asyncHandler(ctrl.saveSections),
  );
  r.post(
    `${base}/breeders`,
    validate({ params: organizationIdParamSchema, body: createBreederBodySchema }),
    ...manage,
    asyncHandler(ctrl.createBreeder),
  );
  r.post(
    `${base}/account-lookup`,
    validate({ params: organizationIdParamSchema, body: accountLookupBodySchema }),
    ...manage,
    asyncHandler(ctrl.lookupAccount),
  );
  r.post(
    `${base}/farm-lookup`,
    validate({ params: organizationIdParamSchema, body: farmLookupBodySchema }),
    ...manage,
    asyncHandler(ctrl.lookupFarm),
  );
  r.post(
    `${base}/breeder-links`,
    validate({ params: organizationIdParamSchema, body: breederLinkBodySchema }),
    ...manage,
    asyncHandler(ctrl.requestBreederLink),
  );
  r.post(
    `${base}/fields`,
    validate({ params: organizationIdParamSchema, body: fieldLinkBodySchema }),
    ...manage,
    asyncHandler(ctrl.requestFieldLink),
  );
  r.get(
    `${base}/:clientId`,
    validate({ params: clientParamsSchema }),
    ...read,
    asyncHandler(ctrl.get),
  );
  r.patch(
    `${base}/:clientId`,
    validate({ params: clientParamsSchema, body: updateClientBodySchema }),
    ...manage,
    asyncHandler(ctrl.update),
  );
  r.post(
    `${base}/:clientId/cancel-link`,
    validate({ params: clientParamsSchema }),
    ...manage,
    asyncHandler(ctrl.cancelLink),
  );
  // "إدارة الحقل" — join the field's farm as VETERINARIAN (owner-allowed only).
  r.post(
    `${base}/:clientId/manage-field`,
    validate({ params: clientParamsSchema }),
    ...manage,
    asyncHandler(ctrl.manageField),
  );
  r.post(
    `${base}/:clientId/archive`,
    validate({ params: clientParamsSchema }),
    ...manage,
    asyncHandler(ctrl.archive),
  );
  r.post(
    `${base}/:clientId/restore`,
    validate({ params: clientParamsSchema }),
    ...manage,
    asyncHandler(ctrl.restore),
  );
  r.post(
    `${base}/:clientId/photo/upload-url`,
    validate({ params: clientParamsSchema, body: photoUploadUrlBodySchema }),
    ...manage,
    asyncHandler(ctrl.photoUploadUrl),
  );
  r.put(
    `${base}/:clientId/photo`,
    validate({ params: clientParamsSchema, body: setPhotoBodySchema }),
    ...manage,
    asyncHandler(ctrl.setPhoto),
  );
  return r;
}

/**
 * `/me/clinic-relations*` — the client's viewer: "عياداتي" (BREEDER, the
 * caller's own account) and "عيادات الحقل" (FIELD, farms the caller owns).
 * Authentication only; the relationship scope is enforced in the service and
 * an unrelated id 404s.
 */
export function createMyClinicRelationsRouter(c: Container): Router {
  const ctrl = new ClinicClientController(c.clinicClientService);
  const r = Router();
  r.use(c.authenticate);
  r.get('/', validate({ query: myRelationsQuerySchema }), asyncHandler(ctrl.listMine));
  r.get('/farms', asyncHandler(ctrl.listMyFarms));
  r.get('/:relationId', validate({ params: relationIdParamSchema }), asyncHandler(ctrl.getMine));
  r.post(
    '/:relationId/respond',
    validate({ params: relationIdParamSchema, body: respondBodySchema }),
    asyncHandler(ctrl.respond),
  );
  r.post(
    '/:relationId/leave',
    validate({ params: relationIdParamSchema }),
    asyncHandler(ctrl.leave),
  );
  // FIELD only, the farm's owner: allow / withdraw "إدارة الحقل" for this clinic.
  r.put(
    '/:relationId/field-manage',
    validate({ params: relationIdParamSchema, body: fieldManageBodySchema }),
    asyncHandler(ctrl.setFieldManage),
  );
  return r;
}
