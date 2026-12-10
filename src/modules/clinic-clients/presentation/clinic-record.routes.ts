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
import { ClinicMedicalPermission } from '../domain/clinic-record.constants.js';
import { ClinicRecordController } from './clinic-record.controller.js';
import {
  createRecordBodySchema,
  deleteRecordQuerySchema,
  labsQuerySchema,
  listRecordsQuerySchema,
  recordClientParamsSchema,
  recordOrgParamsSchema,
  recordParamsSchema,
  recordStatusBodySchema,
  recordUploadUrlBodySchema,
  updateRecordBodySchema,
  viewerRecordParamsSchema,
  viewerRelationParamsSchema,
  viewerSectionBodySchema,
} from './clinic-record.schemas.js';

const withClinic: RequestHandler = asyncHandler((req, _res, next) => {
  VeterinaryCarePolicy.assertVeterinaryOrgType(requireOrganization(req));
  next();
});

/**
 * Breeder / field medical records, clinic side:
 *   /organizations/:organizationId/clinic-clients/:clientId/records*
 *   /organizations/:organizationId/clinic-medical/{labs,due}
 * Chain: authenticate → validate → withOrganization → CLINIC only →
 * `clinic.client.read` + `clinic.medical.<verb>` → clinic operability. The
 * per-section permissions are checked in the service. No router-level
 * middleware: the router is mounted path-less under `/organizations`.
 */
export function createOrgClinicRecordRouter(c: Container): Router {
  const ctrl = new ClinicRecordController(c.clinicRecordService);
  const { withOrganization, authorizeOrg } = createOrganizationMiddleware({
    organizations: c.organizationRepository,
    authz: c.authorizationService,
  });
  const activeSubscription = createOrganizationSubscriptionGuard({
    subscriptions: c.farmSubscriptionRenewalRepository,
    authz: c.authorizationService,
  });
  const chain = (permission: string): RequestHandler[] => [
    withOrganization,
    withClinic,
    authorizeOrg('clinic.client.read'),
    authorizeOrg(permission),
    activeSubscription,
  ];
  const base = '/:organizationId/clinic-clients/:clientId/records';
  const r = Router();
  const auth = c.authenticate;

  r.get(
    '/:organizationId/clinic-medical/labs',
    auth,
    validate({ params: recordOrgParamsSchema, query: labsQuerySchema }),
    ...chain(ClinicMedicalPermission.READ),
    asyncHandler(ctrl.labs),
  );
  r.get(
    '/:organizationId/clinic-medical/due',
    auth,
    validate({ params: recordOrgParamsSchema }),
    ...chain(ClinicMedicalPermission.READ),
    asyncHandler(ctrl.due),
  );

  r.get(
    base,
    auth,
    validate({ params: recordClientParamsSchema, query: listRecordsQuerySchema }),
    ...chain(ClinicMedicalPermission.READ),
    asyncHandler(ctrl.list),
  );
  r.post(
    base,
    auth,
    validate({ params: recordClientParamsSchema, body: createRecordBodySchema }),
    ...chain(ClinicMedicalPermission.CREATE),
    asyncHandler(ctrl.create),
  );
  r.get(
    `${base}/animals`,
    auth,
    validate({ params: recordClientParamsSchema }),
    ...chain(ClinicMedicalPermission.READ),
    asyncHandler(ctrl.animals),
  );
  r.post(
    `${base}/upload-url`,
    auth,
    validate({ params: recordClientParamsSchema, body: recordUploadUrlBodySchema }),
    ...chain(ClinicMedicalPermission.READ),
    asyncHandler(ctrl.uploadUrl),
  );
  r.get(
    `${base}/:recordId`,
    auth,
    validate({ params: recordParamsSchema }),
    ...chain(ClinicMedicalPermission.READ),
    asyncHandler(ctrl.get),
  );
  r.patch(
    `${base}/:recordId`,
    auth,
    validate({ params: recordParamsSchema, body: updateRecordBodySchema }),
    ...chain(ClinicMedicalPermission.UPDATE),
    asyncHandler(ctrl.update),
  );
  r.post(
    `${base}/:recordId/status`,
    auth,
    validate({ params: recordParamsSchema, body: recordStatusBodySchema }),
    ...chain(ClinicMedicalPermission.UPDATE),
    asyncHandler(ctrl.setStatus),
  );
  r.delete(
    `${base}/:recordId`,
    auth,
    validate({ params: recordParamsSchema, query: deleteRecordQuerySchema }),
    ...chain(ClinicMedicalPermission.DELETE),
    asyncHandler(ctrl.remove),
  );
  r.get(
    `${base}/:recordId/attachment`,
    auth,
    validate({ params: recordParamsSchema }),
    ...chain(ClinicMedicalPermission.READ),
    asyncHandler(ctrl.attachment),
  );
  return r;
}

/**
 * The client viewer (read-only): `/me/clinic-relations/:relationId/records*`.
 * Authentication only; the service admits nothing but a current, accepted
 * relationship of the caller (former clients get a 404).
 */
export function createMyClinicRecordsRouter(c: Container): Router {
  const ctrl = new ClinicRecordController(c.clinicRecordService);
  const r = Router();
  const auth = c.authenticate;
  r.get(
    '/:relationId/records',
    auth,
    validate({ params: viewerRelationParamsSchema, query: listRecordsQuerySchema }),
    asyncHandler(ctrl.viewerList),
  );
  r.get(
    '/:relationId/records/counters',
    auth,
    validate({ params: viewerRelationParamsSchema }),
    asyncHandler(ctrl.viewerCounters),
  );
  r.post(
    '/:relationId/records/read',
    auth,
    validate({ params: viewerRelationParamsSchema, body: viewerSectionBodySchema }),
    asyncHandler(ctrl.viewerMarkRead),
  );
  r.get(
    '/:relationId/records/:recordId/attachment',
    auth,
    validate({ params: viewerRecordParamsSchema }),
    asyncHandler(ctrl.viewerAttachment),
  );
  return r;
}
