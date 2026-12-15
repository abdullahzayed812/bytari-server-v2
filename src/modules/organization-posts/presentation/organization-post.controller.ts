import type { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';

import { pageMeta } from '../../../shared/http/pagination.js';
import { sendSuccess } from '../../../shared/http/response.js';
import { validatedBody, validatedParams, validatedQuery } from '../../../shared/http/validate.js';
import { auditContextFromRequest } from '../../audit/audit-context.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import type {
  OrganizationPostService,
  PostActor,
} from '../application/organization-post.service.js';
import type {
  CreatePostBody,
  ListPostsQuery,
  MediaUploadBody,
  PinPostBody,
  PublicPostsQuery,
  UpdatePostBody,
} from './organization-post.schemas.js';

type OrgParams = { organizationId: string };
type PostParams = OrgParams & { postId: string };

/** Thin HTTP adapter — every rule lives in {@link OrganizationPostService}. */
export class OrganizationPostController {
  constructor(private readonly posts: OrganizationPostService) {}

  private actor(req: Request): PostActor {
    return { principal: requireAuth(req), context: auditContextFromRequest(req) };
  }

  list = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<ListPostsQuery>(req);
    const { items, total, stats } = await this.posts.list(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, { ...pageMeta(q.page, q.pageSize, total), stats });
  };

  get = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, postId } = validatedParams<PostParams>(req);
    sendSuccess(res, await this.posts.get(organizationId, postId));
  };

  create = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<CreatePostBody>(req);
    sendSuccess(
      res,
      await this.posts.create(organizationId, body, this.actor(req)),
      StatusCodes.CREATED,
    );
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, postId } = validatedParams<PostParams>(req);
    const body = validatedBody<UpdatePostBody>(req);
    sendSuccess(res, await this.posts.update(organizationId, postId, body, this.actor(req)));
  };

  pin = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, postId } = validatedParams<PostParams>(req);
    const { pinned } = validatedBody<PinPostBody>(req);
    sendSuccess(res, await this.posts.setPinned(organizationId, postId, pinned, this.actor(req)));
  };

  remove = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, postId } = validatedParams<PostParams>(req);
    await this.posts.remove(organizationId, postId, this.actor(req));
    sendSuccess(res, { id: postId, deleted: true });
  };

  mediaUpload = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<MediaUploadBody>(req);
    sendSuccess(res, await this.posts.presignMedia(organizationId, body), StatusCodes.CREATED);
  };

  publicList = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<PublicPostsQuery>(req);
    const { items, total } = await this.posts.publicList(organizationId, q.page, q.pageSize);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  publicGet = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, postId } = validatedParams<PostParams>(req);
    sendSuccess(res, await this.posts.publicGet(organizationId, postId));
  };
}
