import { z } from 'zod';

import { paginationQuerySchema } from '../../../shared/http/pagination.js';
import {
  POST_BODY_MAX,
  POST_COMMENT_MAX,
  POST_FILTERS,
  POST_MEDIA_KINDS,
  POST_MEDIA_MAX,
  POST_STATUSES,
  POST_TITLE_MAX,
} from '../domain/organization-post.constants.js';

export const orgParamsSchema = z.object({ organizationId: z.string().uuid() });
export const postParamsSchema = orgParamsSchema.extend({ postId: z.string().uuid() });
export const commentParamsSchema = postParamsSchema.extend({ commentId: z.string().uuid() });

export const listPostsQuerySchema = paginationQuerySchema.extend({
  filter: z.enum(POST_FILTERS).default('ALL'),
  search: z.string().trim().max(100).optional(),
});
export type ListPostsQuery = z.infer<typeof listPostsQuerySchema>;

export const publicPostsQuerySchema = paginationQuerySchema;
export type PublicPostsQuery = z.infer<typeof publicPostsQuerySchema>;

const mediaRef = z
  .object({
    kind: z.enum(POST_MEDIA_KINDS),
    storageKey: z.string().trim().min(1).max(500),
    fileName: z.string().trim().min(1).max(255),
  })
  .strict();

const title = z.string().trim().max(POST_TITLE_MAX).nullable().optional();
const body = z.string().max(POST_BODY_MAX);

export const createPostBodySchema = z
  .object({
    title,
    body: body.default(''),
    status: z.enum(POST_STATUSES),
    media: z.array(mediaRef).max(POST_MEDIA_MAX).default([]),
  })
  .strict();
export type CreatePostBody = z.infer<typeof createPostBodySchema>;

export const updatePostBodySchema = z
  .object({
    title,
    body: body.optional(),
    status: z.enum(POST_STATUSES).optional(),
    media: z.array(mediaRef).max(POST_MEDIA_MAX).optional(),
  })
  .strict();
export type UpdatePostBody = z.infer<typeof updatePostBodySchema>;

export const pinPostBodySchema = z.object({ pinned: z.boolean() }).strict();
export type PinPostBody = z.infer<typeof pinPostBodySchema>;

export const mediaUploadBodySchema = z
  .object({
    kind: z.enum(POST_MEDIA_KINDS),
    filename: z.string().trim().min(1).max(255),
    mimeType: z.string().trim().min(1).max(120),
    size: z.number().int().positive(),
  })
  .strict();
export type MediaUploadBody = z.infer<typeof mediaUploadBodySchema>;

export const commentsQuerySchema = paginationQuerySchema;
export type CommentsQuery = z.infer<typeof commentsQuerySchema>;

export const createCommentBodySchema = z
  .object({ body: z.string().trim().min(1).max(POST_COMMENT_MAX) })
  .strict();
export type CreateCommentBody = z.infer<typeof createCommentBodySchema>;
