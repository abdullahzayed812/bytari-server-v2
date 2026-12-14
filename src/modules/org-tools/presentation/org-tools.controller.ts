import type { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { pageMeta } from '../../../shared/http/pagination.js';
import { sendSuccess } from '../../../shared/http/response.js';
import { validatedBody, validatedParams, validatedQuery } from '../../../shared/http/validate.js';
import { auditContextFromRequest } from '../../audit/audit-context.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import type { SalesActor } from '../../sales/application/inventory.service.js';
import type { OrgToolsService } from '../application/org-tools.service.js';
import type {
  ActivityQuery,
  CreateEntryBody,
  EntriesQuery,
  LogoUploadBody,
  PageQuery,
  ReceiptSettingsBody,
  SaveDoseBody,
  UpdateEntryBody,
} from './org-tools.schemas.js';

type OrgParams = { organizationId: string };
type CustomerParams = OrgParams & { clientId: string };
type EntryParams = CustomerParams & { entryId: string };

/** Thin HTTP adapter — every rule lives in {@link OrgToolsService}. */
export class OrgToolsController {
  constructor(private readonly tools: OrgToolsService) {}

  private actor(req: Request): SalesActor {
    return { principal: requireAuth(req), context: auditContextFromRequest(req) };
  }

  // --- dose calculator ----------------------------------------------------
  saveCalculation = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<SaveDoseBody>(req);
    const { calculation, created } = await this.tools.saveCalculation(
      organizationId,
      body,
      this.actor(req),
    );
    sendSuccess(res, calculation, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  listCalculations = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<PageQuery>(req);
    const { items, total } = await this.tools.listCalculations(organizationId, q.page, q.pageSize);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  // --- receipt settings ---------------------------------------------------
  getReceiptSettings = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    sendSuccess(res, await this.tools.getReceiptSettings(organizationId));
  };

  updateReceiptSettings = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<ReceiptSettingsBody>(req);
    sendSuccess(res, await this.tools.updateReceiptSettings(organizationId, body, this.actor(req)));
  };

  logoUpload = async (req: Request, res: Response): Promise<void> => {
    sendSuccess(
      res,
      await this.tools.requestLogoUpload(validatedBody<LogoUploadBody>(req)),
      StatusCodes.CREATED,
    );
  };

  // --- activity log -------------------------------------------------------
  activity = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<ActivityQuery>(req);
    const { items, total, actors } = await this.tools.activity(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, { ...pageMeta(q.page, q.pageSize, total), actors });
  };

  // --- office customer dates / notes --------------------------------------
  listEntries = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<CustomerParams>(req);
    const { kind } = validatedQuery<EntriesQuery>(req);
    sendSuccess(res, await this.tools.listEntries(organizationId, clientId, kind));
  };

  createEntry = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<CustomerParams>(req);
    const body = validatedBody<CreateEntryBody>(req);
    sendSuccess(
      res,
      await this.tools.createEntry(organizationId, clientId, body, this.actor(req)),
      StatusCodes.CREATED,
    );
  };

  updateEntry = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId, entryId } = validatedParams<EntryParams>(req);
    const body = validatedBody<UpdateEntryBody>(req);
    sendSuccess(
      res,
      await this.tools.updateEntry(organizationId, clientId, entryId, body, this.actor(req)),
    );
  };

  deleteEntry = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId, entryId } = validatedParams<EntryParams>(req);
    await this.tools.deleteEntry(organizationId, clientId, entryId, this.actor(req));
    res.status(StatusCodes.NO_CONTENT).end();
  };

  upcomingDates = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    sendSuccess(res, await this.tools.upcomingDates(organizationId));
  };
}
