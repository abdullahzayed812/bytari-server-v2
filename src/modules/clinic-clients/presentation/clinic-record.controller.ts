import type { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { pageMeta } from '../../../shared/http/pagination.js';
import { sendSuccess } from '../../../shared/http/response.js';
import { validatedBody, validatedParams, validatedQuery } from '../../../shared/http/validate.js';
import { auditContextFromRequest } from '../../audit/audit-context.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import type {
  ClinicRecordActor,
  ClinicRecordService,
} from '../application/clinic-record.service.js';
import type {
  CreateRecordBody,
  DeleteRecordQuery,
  LabsQuery,
  ListRecordsQuery,
  RecordStatusBody,
  RecordUploadUrlBody,
  UpdateRecordBody,
  ViewerSectionBody,
} from './clinic-record.schemas.js';

type OrgParams = { organizationId: string };
type ClientParams = OrgParams & { clientId: string };
type RecordParams = ClientParams & { recordId: string };
type RelationParams = { relationId: string };
type ViewerRecordParams = RelationParams & { recordId: string };

/** Thin HTTP adapter — every rule lives in {@link ClinicRecordService}. */
export class ClinicRecordController {
  constructor(private readonly service: ClinicRecordService) {}

  private actor(req: Request): ClinicRecordActor {
    return { principal: requireAuth(req), context: auditContextFromRequest(req) };
  }

  // --- clinic side ----------------------------------------------------
  list = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    const q = validatedQuery<ListRecordsQuery>(req);
    const { items, total, stats } = await this.service.list(
      requireAuth(req),
      organizationId,
      clientId,
      q.section,
      q.page,
      q.pageSize,
    );
    sendSuccess(res, { items, stats }, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId, recordId } = validatedParams<RecordParams>(req);
    sendSuccess(res, await this.service.get(requireAuth(req), organizationId, clientId, recordId));
  };

  animals = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    sendSuccess(res, await this.service.animals(organizationId, clientId));
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    const body = validatedBody<CreateRecordBody>(req);
    const { record, created } = await this.service.create(
      organizationId,
      clientId,
      body,
      this.actor(req),
    );
    sendSuccess(res, record, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId, recordId } = validatedParams<RecordParams>(req);
    sendSuccess(
      res,
      await this.service.update(
        organizationId,
        clientId,
        recordId,
        validatedBody<UpdateRecordBody>(req),
        this.actor(req),
      ),
    );
  };

  setStatus = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId, recordId } = validatedParams<RecordParams>(req);
    sendSuccess(
      res,
      await this.service.setStatus(
        organizationId,
        clientId,
        recordId,
        validatedBody<RecordStatusBody>(req),
        this.actor(req),
      ),
    );
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId, recordId } = validatedParams<RecordParams>(req);
    const q = validatedQuery<DeleteRecordQuery>(req);
    await this.service.remove(
      organizationId,
      clientId,
      recordId,
      q.expectedVersion,
      this.actor(req),
    );
    res.status(StatusCodes.NO_CONTENT).end();
  };

  uploadUrl = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    sendSuccess(
      res,
      await this.service.requestAttachmentUpload(
        requireAuth(req),
        organizationId,
        clientId,
        validatedBody<RecordUploadUrlBody>(req),
      ),
    );
  };

  attachment = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId, recordId } = validatedParams<RecordParams>(req);
    res.setHeader('Cache-Control', 'no-store');
    sendSuccess(
      res,
      await this.service.attachmentUrl(requireAuth(req), organizationId, clientId, recordId),
    );
  };

  labs = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<LabsQuery>(req);
    const { items, total } = await this.service.labs(organizationId, {
      status: q.status,
      kind: q.kind,
      search: q.search,
      includeArchived: q.archived,
      page: q.page,
      pageSize: q.pageSize,
    });
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  due = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    sendSuccess(res, await this.service.due(organizationId));
  };

  // --- client viewer ----------------------------------------------------
  viewerList = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<RelationParams>(req);
    const q = validatedQuery<ListRecordsQuery>(req);
    const { items, total, stats } = await this.service.viewerList(
      requireAuth(req).userId,
      relationId,
      q.section,
      q.page,
      q.pageSize,
    );
    sendSuccess(res, { items, stats }, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  viewerCounters = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<RelationParams>(req);
    sendSuccess(res, await this.service.viewerCounters(requireAuth(req).userId, relationId));
  };

  viewerMarkRead = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<RelationParams>(req);
    const { section } = validatedBody<ViewerSectionBody>(req);
    await this.service.viewerMarkRead(requireAuth(req).userId, relationId, section);
    res.status(StatusCodes.NO_CONTENT).end();
  };

  viewerAttachment = async (req: Request, res: Response): Promise<void> => {
    const { relationId, recordId } = validatedParams<ViewerRecordParams>(req);
    res.setHeader('Cache-Control', 'no-store');
    sendSuccess(
      res,
      await this.service.viewerAttachmentUrl(requireAuth(req).userId, relationId, recordId),
    );
  };
}
