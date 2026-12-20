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
  OrganizationPostPermission,
  POST_ORGANIZATION_TYPES,
} from '../domain/organization-post.constants.js';
import { OrganizationPostController } from './organization-post.controller.js';
import {
  commentParamsSchema,
  commentsQuerySchema,
  createCommentBodySchema,
  createPostBodySchema,
  listPostsQuerySchema,
  mediaUploadBodySchema,
  orgParamsSchema,
  pinPostBodySchema,
  postParamsSchema,
  publicPostsQuerySchema,
  updatePostBodySchema,
} from './organization-post.schemas.js';

/** MUST run after `withOrganization` — only clinics have posts (V36). */
const withPostOrg: RequestHandler = asyncHandler((req, _res, next) => {
  if (!(POST_ORGANIZATION_TYPES as readonly string[]).includes(requireOrganization(req).type)) {
    throw new BadRequestError('Posts are only available for clinics', {
      code: ErrorCode.ORGANIZATION_TYPE_NOT_SUPPORTED,
    });
  }
  next();
});

/**
 * Clinic posts:
 *
 *  - `/:organizationId/posts*`        — V36 "إدارة المنشورات" (CLINIC,
 *    `organization.post.manage`, operational clinic): list with stats + the
 *    الكل / المنشورة / المسودات / المثبتة filter, create, edit, publish, pin,
 *    delete, media upload URL.
 *  - `/:organizationId/public-posts*` — the public clinic profile: published
 *    posts of an ACTIVE, non-expired clinic, for any signed-in user (same
 *    audience as `GET /organizations/discover/:id`). Opening one counts a view.
 *
 * Authenticated per route (never `r.use`): a path-less `/organizations`
 * mount must not gate the routes mounted after it.
 */
export function createOrganizationPostRouter(c: Container): Router {
  const ctrl = new OrganizationPostController(c.organizationPostService);
  const { withOrganization, authorizeOrg } = createOrganizationMiddleware({
    organizations: c.organizationRepository,
    authz: c.authorizationService,
  });
  const activeSubscription = createOrganizationSubscriptionGuard({
    subscriptions: c.farmSubscriptionRenewalRepository,
    authz: c.authorizationService,
  });
  const manage: RequestHandler[] = [
    withOrganization,
    withPostOrg,
    authorizeOrg(OrganizationPostPermission.MANAGE),
    activeSubscription,
  ];
  const base = '/:organizationId/posts';
  const pub = '/:organizationId/public-posts';

  const r = Router();
  r.get(
    base,
    c.authenticate,
    validate({ params: orgParamsSchema, query: listPostsQuerySchema }),
    ...manage,
    asyncHandler(ctrl.list),
  );
  r.post(
    base,
    c.authenticate,
    validate({ params: orgParamsSchema, body: createPostBodySchema }),
    ...manage,
    asyncHandler(ctrl.create),
  );
  r.post(
    `${base}/media-upload-url`,
    c.authenticate,
    validate({ params: orgParamsSchema, body: mediaUploadBodySchema }),
    ...manage,
    asyncHandler(ctrl.mediaUpload),
  );
  r.get(
    `${base}/:postId`,
    c.authenticate,
    validate({ params: postParamsSchema }),
    ...manage,
    asyncHandler(ctrl.get),
  );
  r.patch(
    `${base}/:postId`,
    c.authenticate,
    validate({ params: postParamsSchema, body: updatePostBodySchema }),
    ...manage,
    asyncHandler(ctrl.update),
  );
  r.post(
    `${base}/:postId/pin`,
    c.authenticate,
    validate({ params: postParamsSchema, body: pinPostBodySchema }),
    ...manage,
    asyncHandler(ctrl.pin),
  );
  r.delete(
    `${base}/:postId`,
    c.authenticate,
    validate({ params: postParamsSchema }),
    ...manage,
    asyncHandler(ctrl.remove),
  );
  // "إدارة التعليقات": the clinic reads, deletes and replies to comments on its own posts.
  r.get(
    `${base}/:postId/comments`,
    c.authenticate,
    validate({ params: postParamsSchema, query: commentsQuerySchema }),
    ...manage,
    asyncHandler(ctrl.manageComments),
  );
  r.delete(
    `${base}/:postId/comments/:commentId`,
    c.authenticate,
    validate({ params: commentParamsSchema }),
    ...manage,
    asyncHandler(ctrl.moderateComment),
  );
  // "الرد" — the clinic answers a comment under its own name. The clinic is
  // the URL organization (authorized above); the body carries text only.
  r.post(
    `${base}/:postId/comments/:commentId/replies`,
    c.authenticate,
    validate({ params: commentParamsSchema, body: createCommentBodySchema }),
    ...manage,
    asyncHandler(ctrl.replyAsOrganization),
  );

  r.get(
    pub,
    c.authenticate,
    validate({ params: orgParamsSchema, query: publicPostsQuerySchema }),
    asyncHandler(ctrl.publicList),
  );
  r.get(
    `${pub}/:postId`,
    c.authenticate,
    validate({ params: postParamsSchema }),
    asyncHandler(ctrl.publicGet),
  );
  // Any signed-in user, on a published post of a public clinic.
  r.post(
    `${pub}/:postId/like`,
    c.authenticate,
    validate({ params: postParamsSchema }),
    asyncHandler(ctrl.like),
  );
  r.delete(
    `${pub}/:postId/like`,
    c.authenticate,
    validate({ params: postParamsSchema }),
    asyncHandler(ctrl.unlike),
  );
  r.get(
    `${pub}/:postId/comments`,
    c.authenticate,
    validate({ params: postParamsSchema, query: commentsQuerySchema }),
    asyncHandler(ctrl.publicComments),
  );
  r.post(
    `${pub}/:postId/comments`,
    c.authenticate,
    validate({ params: postParamsSchema, body: createCommentBodySchema }),
    asyncHandler(ctrl.addComment),
  );
  // The author's own comment only (someone else's → 404).
  r.delete(
    `${pub}/:postId/comments/:commentId`,
    c.authenticate,
    validate({ params: commentParamsSchema }),
    asyncHandler(ctrl.deleteOwnComment),
  );
  return r;
}
