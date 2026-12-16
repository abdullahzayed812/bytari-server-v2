import type { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { pageMeta } from '../../../shared/http/pagination.js';
import { sendSuccess } from '../../../shared/http/response.js';
import { validatedBody, validatedParams, validatedQuery } from '../../../shared/http/validate.js';
import { auditContextFromRequest } from '../../audit/audit-context.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import type { FarmJoinService } from '../../farms/application/farm-join.service.js';
import type {
  ClinicClientActor,
  ClinicClientService,
} from '../application/clinic-client.service.js';
import type {
  AccountLookupBody,
  BreederLinkBody,
  CustomerLinkBody,
  CreateBreederBody,
  CreateCustomerBody,
  ListCustomersQuery,
  FarmLookupBody,
  FieldLinkBody,
  FieldManageBody,
  ListClientsQuery,
  MyRelationsQuery,
  PhotoUploadUrlBody,
  RespondBody,
  SaveSectionsBody,
  SectionsQuery,
  SetPhotoBody,
  UpdateClientBody,
} from './clinic-client.schemas.js';

type OrgParams = { organizationId: string };
type ClientParams = OrgParams & { clientId: string };

/** Thin HTTP adapter — every rule lives in {@link ClinicClientService}. */
export class ClinicClientController {
  constructor(
    private readonly service: ClinicClientService,
    /** Only the "إدارة الحقل" route needs it. */
    private readonly farmJoin?: FarmJoinService,
  ) {}

  private actor(req: Request): ClinicClientActor {
    return { actorUserId: requireAuth(req).userId, context: auditContextFromRequest(req) };
  }

  // --- clinic side ----------------------------------------------------
  list = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<ListClientsQuery>(req);
    const { items, total } = await this.service.list(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    sendSuccess(res, await this.service.get(organizationId, clientId));
  };

  createBreeder = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<CreateBreederBody>(req);
    sendSuccess(
      res,
      await this.service.createBreeder(organizationId, body, this.actor(req)),
      StatusCodes.CREATED,
    );
  };

  lookupAccount = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const { query } = validatedBody<AccountLookupBody>(req);
    sendSuccess(res, await this.service.lookupAccount(organizationId, query));
  };

  lookupFarm = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const { farmCode } = validatedBody<FarmLookupBody>(req);
    sendSuccess(res, await this.service.lookupFarm(organizationId, farmCode));
  };

  requestBreederLink = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<BreederLinkBody>(req);
    sendSuccess(res, await this.service.requestBreederLink(organizationId, body, this.actor(req)));
  };

  requestFieldLink = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<FieldLinkBody>(req);
    sendSuccess(res, await this.service.requestFieldLink(organizationId, body, this.actor(req)));
  };

  cancelLink = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    sendSuccess(
      res,
      await this.service.cancelLinkRequest(organizationId, clientId, this.actor(req)),
    );
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    const body = validatedBody<UpdateClientBody>(req);
    sendSuccess(res, await this.service.update(organizationId, clientId, body, this.actor(req)));
  };

  archive = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    sendSuccess(res, await this.service.archive(organizationId, clientId, this.actor(req)));
  };

  restore = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    sendSuccess(res, await this.service.restore(organizationId, clientId, this.actor(req)));
  };

  getDefaultSections = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const { kind } = validatedQuery<SectionsQuery>(req);
    sendSuccess(res, await this.service.getDefaultSections(organizationId, kind));
  };

  customerSectionDefaults = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    sendSuccess(res, await this.service.getDefaultSections(organizationId, 'CUSTOMER'));
  };

  saveSections = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<SaveSectionsBody>(req);
    sendSuccess(res, await this.service.saveSections(organizationId, body, this.actor(req)));
  };

  photoUploadUrl = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    const body = validatedBody<PhotoUploadUrlBody>(req);
    sendSuccess(res, await this.service.requestPhotoUpload(organizationId, clientId, body));
  };

  setPhoto = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    const body = validatedBody<SetPhotoBody>(req);
    sendSuccess(res, await this.service.setPhoto(organizationId, clientId, body, this.actor(req)));
  };

  // --- office side (V47 customers) ------------------------------------
  listCustomers = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<ListCustomersQuery>(req);
    const { items, total } = await this.service.list(organizationId, { ...q, kind: 'CUSTOMER' });
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  customerCounts = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const c = await this.service.counts(organizationId);
    sendSuccess(res, {
      active: c.customers,
      linked: c.linkedCustomers,
      archived: c.archivedCustomers,
    });
  };

  createCustomer = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<CreateCustomerBody>(req);
    sendSuccess(
      res,
      await this.service.createCustomer(organizationId, body, this.actor(req)),
      StatusCodes.CREATED,
    );
  };

  requestCustomerLink = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<CustomerLinkBody>(req);
    sendSuccess(res, await this.service.requestCustomerLink(organizationId, body, this.actor(req)));
  };

  // --- client side ----------------------------------------------------
  listMine = async (req: Request, res: Response): Promise<void> => {
    const q = validatedQuery<MyRelationsQuery>(req);
    sendSuccess(res, await this.service.listMyRelations(requireAuth(req).userId, q.kind, q.farmId));
  };

  listMyFarms = async (req: Request, res: Response): Promise<void> => {
    sendSuccess(res, await this.service.listMyFarms(requireAuth(req).userId));
  };

  getMine = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<{ relationId: string }>(req);
    sendSuccess(res, await this.service.getMyRelation(requireAuth(req).userId, relationId));
  };

  respond = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<{ relationId: string }>(req);
    const { accept } = validatedBody<RespondBody>(req);
    const actor = this.actor(req);
    sendSuccess(res, await this.service.respond(actor.actorUserId, relationId, accept, actor));
  };

  leave = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<{ relationId: string }>(req);
    const actor = this.actor(req);
    sendSuccess(res, await this.service.leave(actor.actorUserId, relationId, actor));
  };

  setFieldManage = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<{ relationId: string }>(req);
    const { allowed } = validatedBody<FieldManageBody>(req);
    const actor = this.actor(req);
    sendSuccess(
      res,
      await this.service.setFieldManageAllowed(actor.actorUserId, relationId, allowed, actor),
    );
  };

  /**
   * "إدارة الحقل" from the clinic's field file: an approved veterinarian of the
   * clinic joins the farm as VETERINARIAN — only while the farm owner allows
   * it (re-checked under a row lock inside the join transaction).
   */
  manageField = async (req: Request, res: Response): Promise<void> => {
    if (!this.farmJoin) throw new Error('ClinicClientController built without FarmJoinService');
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    const target = await this.service.fieldManageTarget(organizationId, clientId);
    const { membership, alreadyMember } = await this.farmJoin.joinAsVeterinarian(
      target.farmOrganizationId,
      this.actor(req),
      {
        via: 'clinic_field',
        clinicClientId: clientId,
        clinicOrganizationId: organizationId,
        guard: target.guard,
      },
    );
    sendSuccess(res, {
      farmOrganizationId: target.farmOrganizationId,
      species: target.species,
      roleKey: membership.roleKey,
      alreadyMember,
    });
  };
}
