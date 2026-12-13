import type { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { pageMeta } from '../../../shared/http/pagination.js';
import { sendSuccess } from '../../../shared/http/response.js';
import { validatedBody, validatedParams, validatedQuery } from '../../../shared/http/validate.js';
import { auditContextFromRequest } from '../../audit/audit-context.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import type {
  ClientAccountActor,
  ClientAccountService,
} from '../application/client-account.service.js';
import type {
  AdjustmentBody,
  ChargeBody,
  DebtorsQuery,
  EntriesQuery,
  PaymentBody,
  ReverseBody,
  StatementQuery,
  ViewerPaymentsQuery,
} from './client-account.schemas.js';

type OrgParams = { organizationId: string };
type AccountParams = OrgParams & { clientId: string };
type EntryParams = AccountParams & { entryId: string };
type ViewerParams = { relationId: string };

/** Thin HTTP adapter — every rule lives in {@link ClientAccountService}. */
export class ClientAccountController {
  constructor(private readonly service: ClientAccountService) {}

  private actor(req: Request): ClientAccountActor {
    return { actorUserId: requireAuth(req).userId, context: auditContextFromRequest(req) };
  }

  // --- organization side ----------------------------------------------
  debtors = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<DebtorsQuery>(req);
    const { items, total } = await this.service.debtors(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  summary = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    sendSuccess(res, await this.service.summary(organizationId));
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<AccountParams>(req);
    sendSuccess(res, await this.service.getAccount(organizationId, clientId));
  };

  entries = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<AccountParams>(req);
    const q = validatedQuery<EntriesQuery>(req);
    const { items, total } = await this.service.listEntries(organizationId, clientId, q);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  entry = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId, entryId } = validatedParams<EntryParams>(req);
    sendSuccess(res, await this.service.getEntry(organizationId, clientId, entryId));
  };

  statement = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<AccountParams>(req);
    const q = validatedQuery<StatementQuery>(req);
    sendSuccess(res, await this.service.statement(organizationId, clientId, q));
  };

  charge = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<AccountParams>(req);
    const body = validatedBody<ChargeBody>(req);
    const { entry, created } = await this.service.postCharge(
      organizationId,
      clientId,
      body,
      this.actor(req),
    );
    sendSuccess(res, entry, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  payment = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<AccountParams>(req);
    const body = validatedBody<PaymentBody>(req);
    const { entry, created } = await this.service.postPayment(
      organizationId,
      clientId,
      body,
      this.actor(req),
    );
    sendSuccess(res, entry, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  adjustment = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<AccountParams>(req);
    const body = validatedBody<AdjustmentBody>(req);
    const { entry, created } = await this.service.postAdjustment(
      organizationId,
      clientId,
      body,
      this.actor(req),
    );
    sendSuccess(res, entry, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  reverse = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId, entryId } = validatedParams<EntryParams>(req);
    const body = validatedBody<ReverseBody>(req);
    const { entry, created } = await this.service.reverse(
      organizationId,
      clientId,
      entryId,
      body,
      this.actor(req),
    );
    sendSuccess(res, entry, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  // --- client side ----------------------------------------------------
  viewerAccount = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<ViewerParams>(req);
    sendSuccess(res, await this.service.viewerAccount(requireAuth(req).userId, relationId));
  };

  viewerPayments = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<ViewerParams>(req);
    const q = validatedQuery<ViewerPaymentsQuery>(req);
    const { items, total } = await this.service.viewerPayments(
      requireAuth(req).userId,
      relationId,
      q.page,
      q.pageSize,
    );
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  viewerStatement = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<ViewerParams>(req);
    const q = validatedQuery<StatementQuery>(req);
    sendSuccess(res, await this.service.viewerStatement(requireAuth(req).userId, relationId, q));
  };

  viewerRead = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<ViewerParams>(req);
    await this.service.viewerMarkRead(requireAuth(req).userId, relationId);
    sendSuccess(res, { ok: true });
  };
}
