import type { Knex } from 'knex';
import type { Logger } from 'pino';

import { buildObjectKey, StoragePrefix, type ObjectStorage } from '../../../infra/storage/index.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import type { EventBus } from '../../../shared/events/index.js';
import { deleteReplacedObjects } from '../../../shared/storage/replaced-objects.js';
import type { AuditContext } from '../../audit/audit.types.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { AuthPrincipal } from '../../authorization/authorization.types.js';
import { safeFileName } from '../../chat/application/chat-attachment-media.js';
import type { OrganizationRepository } from '../../organizations/infrastructure/organization.repository.js';
import {
  OrganizationPostAuditAction,
  OrganizationPostAuditEntity,
  OrganizationPostEvent,
  POST_MEDIA_MAX,
  POST_MEDIA_MAX_BYTES,
  POST_MEDIA_MIME,
  POST_MEDIA_UPLOAD_TTL_SECONDS,
  POST_MEDIA_URL_TTL_SECONDS,
  POST_ORGANIZATION_TYPES,
  type PostFilter,
  type PostMediaKind,
  type PostStatus,
} from '../domain/organization-post.constants.js';
import type {
  PostAuthorDTO,
  PostCommentDTO,
  PostDTO,
  PostEngagement,
  PostMediaDTO,
  PostMediaInput,
  PostMediaRow,
  PostRow,
  PostStatsDTO,
} from '../domain/organization-post.types.js';
import type {
  OrganizationPostRepository,
  PostCommentWithAuthor,
  PostFields,
} from '../infrastructure/organization-post.repository.js';

export interface PostActor {
  principal: AuthPrincipal;
  context?: AuditContext;
}

/** One attachment as the client sends it: a freshly uploaded key, or one the post already has. */
export interface PostMediaRef {
  kind: PostMediaKind;
  storageKey: string;
  fileName: string;
}

export interface CreatePostInput {
  title?: string | null;
  body?: string;
  status: PostStatus;
  media?: PostMediaRef[];
}

export interface UpdatePostInput {
  title?: string | null;
  body?: string;
  status?: PostStatus;
  /** Replaced as a whole when present (order = display order). */
  media?: PostMediaRef[];
}

export interface PostMediaPresign {
  storageKey: string;
  uploadUrl: string;
  method: 'PUT';
  headers: Record<string, string>;
  expiresInSeconds: number;
}

/**
 * Clinic posts (V36 "إدارة المنشورات" + the public clinic profile feed).
 *
 * Management routes have already authorized `organization.post.manage` on an
 * operational CLINIC; every query here is still scoped to the URL organization,
 * so another clinic's post id is a 404. Public reads show PUBLISHED posts of an
 * ACTIVE, non-expired clinic only. Media live in private storage under
 * `organization-posts/<organizationId>/…` and are served as short-lived signed
 * URLs; a key minted for one clinic can never be attached by another.
 */
export class OrganizationPostService {
  private readonly log: Logger;

  constructor(
    private readonly db: Knex,
    private readonly repo: OrganizationPostRepository,
    private readonly organizations: OrganizationRepository,
    private readonly storage: ObjectStorage,
    private readonly audit: AuditService,
    private readonly events: EventBus,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'organization-post-service' });
  }

  // =====================================================================
  // media
  // =====================================================================

  private prefix(organizationId: string): string {
    return `${StoragePrefix.organizationPosts}/${organizationId}`;
  }

  private assertAllowed(kind: PostMediaKind, mimeType: string, size: number): void {
    if (!Number.isInteger(size) || size <= 0) {
      throw new BadRequestError('size must be a positive integer number of bytes');
    }
    if (size > POST_MEDIA_MAX_BYTES[kind]) {
      throw new BadRequestError(
        `${kind.toLowerCase()} exceeds the ${POST_MEDIA_MAX_BYTES[kind]}-byte limit`,
        { code: ErrorCode.FILE_TOO_LARGE },
      );
    }
    if (!POST_MEDIA_MIME[kind].includes(mimeType)) {
      throw new BadRequestError(`MIME type "${mimeType}" is not allowed for a ${kind} attachment`, {
        code: ErrorCode.UNSUPPORTED_FILE_TYPE,
      });
    }
  }

  /** Step 1 of attaching a file: a presigned PUT scoped to this clinic. */
  async presignMedia(
    organizationId: string,
    input: { kind: PostMediaKind; filename: string; mimeType: string; size: number },
  ): Promise<PostMediaPresign> {
    this.assertAllowed(input.kind, input.mimeType, input.size);
    const storageKey = buildObjectKey(this.prefix(organizationId), safeFileName(input.filename));
    const uploadUrl = await this.storage.getSignedUrl(storageKey, {
      operation: 'put',
      expiresIn: POST_MEDIA_UPLOAD_TTL_SECONDS,
      contentType: input.mimeType,
    });
    return {
      storageKey,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': input.mimeType },
      expiresInSeconds: POST_MEDIA_UPLOAD_TTL_SECONDS,
    };
  }

  /**
   * The post's new attachment list: kept ones are re-used as stored; new ones
   * must be this clinic's uploads, really exist, have an allowed (sniffed)
   * type and size, and not belong to another post.
   */
  private async resolveMedia(
    organizationId: string,
    postId: string | null,
    refs: PostMediaRef[],
    current: PostMediaRow[],
  ): Promise<PostMediaInput[]> {
    if (refs.length > POST_MEDIA_MAX) {
      throw new BadRequestError(`A post holds at most ${POST_MEDIA_MAX} attachments`, {
        code: ErrorCode.ORGANIZATION_POST_MEDIA_INVALID,
      });
    }
    const keys = new Set<string>();
    const byKey = new Map(current.map((m) => [m.storage_key, m]));
    const out: PostMediaInput[] = [];
    for (const ref of refs) {
      if (keys.has(ref.storageKey)) {
        throw new BadRequestError('The same attachment was sent twice', {
          code: ErrorCode.ORGANIZATION_POST_MEDIA_INVALID,
        });
      }
      keys.add(ref.storageKey);
      const kept = byKey.get(ref.storageKey);
      if (kept) {
        out.push({
          kind: kept.kind,
          storageKey: kept.storage_key,
          fileName: kept.file_name,
          mimeType: kept.mime_type,
          sizeBytes: Number(kept.size_bytes),
        });
        continue;
      }
      if (!ref.storageKey.startsWith(`${this.prefix(organizationId)}/`)) {
        throw new BadRequestError('storage key does not belong to this organization', {
          code: ErrorCode.STORAGE_KEY_MISMATCH,
        });
      }
      const head = await this.storage.head(ref.storageKey);
      if (!head) {
        throw new BadRequestError('no uploaded object exists at that storage key', {
          code: ErrorCode.STORAGE_OBJECT_MISSING,
        });
      }
      const realMime = (head.contentType ?? '').toLowerCase().split(';')[0]!.trim();
      this.assertAllowed(ref.kind, realMime, head.size);
      if (await this.repo.keyUsedElsewhere(ref.storageKey, postId)) {
        throw new ConflictError('this attachment is already linked to another post');
      }
      out.push({
        kind: ref.kind,
        storageKey: ref.storageKey,
        fileName: safeFileName(ref.fileName),
        mimeType: realMime,
        sizeBytes: head.size,
      });
    }
    return out;
  }

  private async mediaDTO(m: PostMediaRow): Promise<PostMediaDTO> {
    const url = await this.storage.getSignedUrl(m.storage_key, {
      operation: 'get',
      expiresIn: POST_MEDIA_URL_TTL_SECONDS,
    });
    return {
      storageKey: m.storage_key,
      kind: m.kind,
      fileName: m.file_name,
      mimeType: m.mime_type,
      sizeBytes: Number(m.size_bytes),
      url,
    };
  }

  // =====================================================================
  // DTOs
  // =====================================================================

  private async author(organizationId: string): Promise<PostAuthorDTO> {
    const org = await this.organizations.findById(organizationId);
    const row = org ? await this.organizations.findProfileRow(org.type, organizationId) : undefined;
    const key = row?.logo_key ?? null;
    const logoUrl = key
      ? (this.storage.getPublicUrl(key) ??
        (await this.storage.getSignedUrl(key, {
          operation: 'get',
          expiresIn: POST_MEDIA_URL_TTL_SECONDS,
        })))
      : null;
    return { organizationId, name: org?.name ?? '', logoUrl };
  }

  /** `viewerUserId` only decides `likedByMe` (management reads pass null). */
  private async toDTOs(rows: PostRow[], viewerUserId: string | null = null): Promise<PostDTO[]> {
    if (rows.length === 0) return [];
    const author = await this.author(rows[0]!.organization_id);
    const ids = rows.map((r) => r.id);
    const [media, engagement] = await Promise.all([
      this.repo.listMedia(ids),
      this.repo.engagement(ids, viewerUserId),
    ]);
    const none: PostEngagement = { likeCount: 0, commentCount: 0, likedByMe: false };
    return Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        organizationId: r.organization_id,
        author,
        title: r.title,
        body: r.body,
        status: r.status,
        pinned: r.pinned,
        viewCount: r.view_count,
        publishedAt: r.published_at ? r.published_at.toISOString() : null,
        createdAt: r.created_at.toISOString(),
        updatedAt: r.updated_at.toISOString(),
        media: await Promise.all(
          media.filter((m) => m.post_id === r.id).map((m) => this.mediaDTO(m)),
        ),
        ...(engagement.get(r.id) ?? none),
      })),
    );
  }

  private async one(row: PostRow, viewerUserId: string | null = null): Promise<PostDTO> {
    return (await this.toDTOs([row], viewerUserId))[0]!;
  }

  // =====================================================================
  // management
  // =====================================================================

  async list(
    organizationId: string,
    f: { filter: PostFilter; search?: string; page: number; pageSize: number },
  ): Promise<{ items: PostDTO[]; total: number; stats: PostStatsDTO }> {
    const [{ items, total }, stats] = await Promise.all([
      this.repo.listForManagement(organizationId, f),
      this.repo.stats(organizationId),
    ]);
    return { items: await this.toDTOs(items), total, stats };
  }

  async get(organizationId: string, postId: string): Promise<PostDTO> {
    const row = await this.repo.find(organizationId, postId);
    if (!row) throw new NotFoundError('Post not found');
    return this.one(row);
  }

  private static clean(input: { title?: string | null; body?: string }): {
    title: string | null | undefined;
    body: string | undefined;
  } {
    return {
      title: input.title === undefined ? undefined : input.title?.trim() || null,
      body: input.body === undefined ? undefined : input.body.trim(),
    };
  }

  /** V36: "أضف نصاً أو مرفقاً للمنشور". */
  private static assertNotEmpty(title: string | null, body: string, mediaCount: number): void {
    if (!title && !body && mediaCount === 0) {
      throw new BadRequestError('A post needs a title, text or an attachment', {
        code: ErrorCode.ORGANIZATION_POST_EMPTY,
        details: [{ path: 'body', message: 'Add text or an attachment', rule: 'postEmpty' }],
      });
    }
  }

  async create(organizationId: string, input: CreatePostInput, actor: PostActor): Promise<PostDTO> {
    const { title, body } = OrganizationPostService.clean(input);
    const media = await this.resolveMedia(organizationId, null, input.media ?? [], []);
    OrganizationPostService.assertNotEmpty(title ?? null, body ?? '', media.length);
    const fields: PostFields = {
      title: title ?? null,
      body: body ?? '',
      status: input.status,
      pinned: false,
      publishedAt: input.status === 'PUBLISHED' ? new Date() : null,
    };
    const row = await this.db.transaction(async (tx) => {
      const post = await this.repo.insert(organizationId, fields, actor.principal.userId, tx);
      await this.repo.replaceMedia(organizationId, post.id, media, tx);
      await this.record(tx, OrganizationPostAuditAction.POST_CREATED, post, actor, {
        status: post.status,
        mediaCount: media.length,
      });
      return post;
    });
    if (row.status === 'PUBLISHED') this.publishPublished(row);
    return this.one(row);
  }

  async update(
    organizationId: string,
    postId: string,
    input: UpdatePostInput,
    actor: PostActor,
  ): Promise<PostDTO> {
    const { title, body } = OrganizationPostService.clean(input);
    let removedKeys: string[] = [];
    let keptKeys: string[] = [];
    let becamePublished = false;
    const row = await this.db.transaction(async (tx) => {
      const current = await this.repo.lock(organizationId, postId, tx);
      if (!current) throw new NotFoundError('Post not found');
      const currentMedia = await this.repo.listMedia([postId], tx);
      const media =
        input.media === undefined
          ? null
          : await this.resolveMedia(organizationId, postId, input.media, currentMedia);
      const nextTitle = title === undefined ? current.title : title;
      const nextBody = body === undefined ? current.body : body;
      OrganizationPostService.assertNotEmpty(
        nextTitle,
        nextBody,
        media ? media.length : currentMedia.length,
      );

      const patch: Partial<PostFields> = {};
      if (title !== undefined) patch.title = title;
      if (body !== undefined) patch.body = body;
      if (input.status !== undefined && input.status !== current.status) {
        patch.status = input.status;
        if (input.status === 'PUBLISHED') {
          patch.publishedAt = current.published_at ?? new Date();
          becamePublished = true;
        } else {
          // Back to a draft: off the public profile, and so no longer pinned.
          patch.pinned = false;
        }
      }
      const updated = await this.repo.update(postId, patch, actor.principal.userId, tx);
      if (media) {
        await this.repo.replaceMedia(organizationId, postId, media, tx);
        removedKeys = currentMedia.map((m) => m.storage_key);
        keptKeys = media.map((m) => m.storageKey);
      }
      await this.record(
        tx,
        becamePublished
          ? OrganizationPostAuditAction.POST_PUBLISHED
          : OrganizationPostAuditAction.POST_UPDATED,
        updated,
        actor,
        { fields: Object.keys(patch), mediaChanged: media !== null },
      );
      return updated;
    });
    // Storage is cleaned only after the commit: a rollback never loses a file.
    await deleteReplacedObjects(this.storage, this.log, removedKeys, keptKeys, {
      organizationId,
      postId,
    });
    if (becamePublished) this.publishPublished(row);
    return this.one(row);
  }

  async setPinned(
    organizationId: string,
    postId: string,
    pinned: boolean,
    actor: PostActor,
  ): Promise<PostDTO> {
    const row = await this.db.transaction(async (tx) => {
      const current = await this.repo.lock(organizationId, postId, tx);
      if (!current) throw new NotFoundError('Post not found');
      if (current.status !== 'PUBLISHED') {
        throw new ConflictError('Only a published post can be pinned', {
          code: ErrorCode.ORGANIZATION_POST_NOT_PUBLISHED,
        });
      }
      if (current.pinned === pinned) return current;
      const updated = await this.repo.update(postId, { pinned }, actor.principal.userId, tx);
      await this.record(
        tx,
        pinned
          ? OrganizationPostAuditAction.POST_PINNED
          : OrganizationPostAuditAction.POST_UNPINNED,
        updated,
        actor,
      );
      return updated;
    });
    return this.one(row);
  }

  async remove(organizationId: string, postId: string, actor: PostActor): Promise<void> {
    const keys = await this.db.transaction(async (tx) => {
      const current = await this.repo.lock(organizationId, postId, tx);
      if (!current) throw new NotFoundError('Post not found');
      const media = await this.repo.listMedia([postId], tx);
      await this.repo.delete(postId, tx);
      await this.record(tx, OrganizationPostAuditAction.POST_DELETED, current, actor, {
        status: current.status,
        mediaCount: media.length,
      });
      return media.map((m) => m.storage_key);
    });
    await deleteReplacedObjects(this.storage, this.log, keys, [], { organizationId, postId });
  }

  // =====================================================================
  // public profile
  // =====================================================================

  /** The clinic is on the public profile: ACTIVE, a post-capable type, subscription not expired. */
  private async assertPublic(organizationId: string): Promise<void> {
    const org = await this.organizations.findById(organizationId);
    if (
      !org ||
      org.status !== 'ACTIVE' ||
      !(POST_ORGANIZATION_TYPES as readonly string[]).includes(org.type)
    ) {
      throw new NotFoundError('Organization not found');
    }
    const profile = await this.organizations.findProfileRow(org.type, organizationId);
    const end = profile?.subscription_end_date ?? null;
    if (end) {
      const endDay =
        end instanceof Date ? end.toISOString().slice(0, 10) : String(end).slice(0, 10);
      if (endDay < new Date().toISOString().slice(0, 10)) {
        throw new NotFoundError('Organization not found');
      }
    }
  }

  async publicList(
    organizationId: string,
    page: number,
    pageSize: number,
    viewerUserId: string | null = null,
  ): Promise<{ items: PostDTO[]; total: number }> {
    await this.assertPublic(organizationId);
    const { items, total } = await this.repo.listPublished(organizationId, page, pageSize);
    return { items: await this.toDTOs(items, viewerUserId), total };
  }

  /** Opening one post counts a view ("المشاهدات"). */
  async publicGet(
    organizationId: string,
    postId: string,
    viewerUserId: string | null = null,
  ): Promise<PostDTO> {
    const row = await this.publishedPost(organizationId, postId);
    await this.repo.incrementViews(organizationId, postId);
    return this.one({ ...row, view_count: row.view_count + 1 }, viewerUserId);
  }

  /** A published post of a public clinic — the only thing anyone can like or comment on. */
  private async publishedPost(organizationId: string, postId: string): Promise<PostRow> {
    await this.assertPublic(organizationId);
    const row = await this.repo.find(organizationId, postId);
    if (!row || row.status !== 'PUBLISHED') throw new NotFoundError('Post not found');
    return row;
  }

  // =====================================================================
  // likes and comments
  // =====================================================================

  /** "إعجاب" on / off (idempotent both ways); returns the fresh counts. */
  async setLiked(
    organizationId: string,
    postId: string,
    liked: boolean,
    userId: string,
  ): Promise<PostEngagement> {
    await this.publishedPost(organizationId, postId);
    if (liked) await this.repo.like(postId, userId);
    else await this.repo.unlike(postId, userId);
    return (await this.repo.engagement([postId], userId)).get(postId)!;
  }

  /**
   * A post's comments, oldest first. `public` = any signed-in user on a
   * published post of a public clinic; `manage` = the clinic's own post
   * (already authorized for `organization.post.manage`), any status.
   */
  async listComments(
    organizationId: string,
    postId: string,
    p: { page: number; pageSize: number; scope: 'public' | 'manage'; viewerUserId: string },
  ): Promise<{ items: PostCommentDTO[]; total: number }> {
    if (p.scope === 'public') await this.publishedPost(organizationId, postId);
    else if (!(await this.repo.find(organizationId, postId))) {
      throw new NotFoundError('Post not found');
    }
    const { items, total } = await this.repo.listComments(
      organizationId,
      postId,
      p.page,
      p.pageSize,
    );
    const replies = await this.repo.listReplies(items.map((c) => c.id));
    // The clinic's public identity, resolved once (only if it has replied here).
    const clinic = replies.some((r) => r.author_organization_id)
      ? await this.author(organizationId)
      : null;
    return {
      items: await Promise.all(
        items.map(async (c) => ({
          ...(await this.commentDTO(c, p.viewerUserId, clinic)),
          replies: await Promise.all(
            replies
              .filter((r) => r.parent_comment_id === c.id)
              .map((r) => this.commentDTO(r, p.viewerUserId, clinic)),
          ),
        })),
      ),
      total,
    };
  }

  /**
   * "الرد" from the clinic dashboard: a reply to a top-level comment on the
   * clinic's own post, published under the CLINIC's name and logo. The route
   * has already authorized `organization.post.manage` on the URL organization;
   * that organization — never anything in the request body — becomes the
   * reply's author, and the post and comment are looked up inside it, so a
   * member cannot reply for another clinic or on another clinic's post. The
   * member who wrote it stays on the row (`user_id`) and in the audit.
   */
  async replyAsOrganization(
    organizationId: string,
    postId: string,
    commentId: string,
    body: string,
    actor: PostActor,
  ): Promise<PostCommentDTO> {
    const text = body.trim();
    if (!text) throw new BadRequestError('A reply cannot be empty');
    const userId = actor.principal.userId;
    const { reply, parent } = await this.db.transaction(async (tx) => {
      const post = await this.repo.find(organizationId, postId, tx);
      const parentRow = post
        ? await this.repo.lockComment(organizationId, postId, commentId, tx)
        : null;
      if (!post || !parentRow) throw new NotFoundError('Comment not found');
      if (parentRow.parent_comment_id) {
        throw new ConflictError('Only a comment can be replied to, not a reply', {
          code: ErrorCode.ORGANIZATION_POST_COMMENT_NOT_REPLYABLE,
        });
      }
      const row = await this.repo.insertComment(organizationId, postId, userId, text, tx, {
        parentCommentId: parentRow.id,
        asOrganization: true,
      });
      await this.record(tx, OrganizationPostAuditAction.COMMENT_REPLIED, post, actor, {
        postId,
        commentId: parentRow.id,
        replyId: row.id,
        commentAuthorUserId: parentRow.user_id,
      });
      return { reply: row, parent: parentRow };
    });
    // After the commit; ids only (never the text).
    this.events.publish(OrganizationPostEvent.COMMENT_REPLIED, {
      organizationId,
      postId,
      commentId: parent.id,
      replyId: reply.id,
      commentAuthorUserId: parent.author_organization_id ? null : parent.user_id,
      actorUserId: userId,
    });
    const full = await this.repo.findCommentWithAuthor(reply.id);
    return {
      ...(await this.commentDTO(
        full ?? { ...reply, first_name: null, last_name: null, avatar_key: null },
        userId,
        await this.author(organizationId),
      )),
    };
  }

  async addComment(
    organizationId: string,
    postId: string,
    body: string,
    actor: PostActor,
  ): Promise<PostCommentDTO> {
    const text = body.trim();
    if (!text) throw new BadRequestError('A comment cannot be empty');
    await this.publishedPost(organizationId, postId);
    const userId = actor.principal.userId;
    const row = await this.db.transaction((tx) =>
      this.repo.insertComment(organizationId, postId, userId, text, tx),
    );
    const org = await this.organizations.findById(organizationId);
    // After the commit; ids only (never the comment text).
    this.events.publish(OrganizationPostEvent.COMMENTED, {
      organizationId,
      postId,
      commentId: row.id,
      ownerUserId: org?.ownerUserId ?? null,
      actorUserId: userId,
    });
    const full = await this.repo.findCommentWithAuthor(row.id);
    return this.commentDTO(
      full ?? { ...row, first_name: null, last_name: null, avatar_key: null },
      userId,
    );
  }

  /**
   * Delete a comment. `AUTHOR` (public route): only the caller's own comment;
   * `CLINIC` (management route, `organization.post.manage`): any comment on
   * the clinic's post. Both are audited; the audit keeps ids, never the text.
   */
  async deleteComment(
    organizationId: string,
    postId: string,
    commentId: string,
    by: 'AUTHOR' | 'CLINIC',
    actor: PostActor,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const post = await this.repo.find(organizationId, postId, tx);
      const comment = post
        ? await this.repo.lockComment(organizationId, postId, commentId, tx)
        : null;
      if (!post || !comment) throw new NotFoundError('Comment not found');
      // Someone else's comment on the public route looks like a missing one —
      // and so does a clinic reply: it belongs to the clinic (removed from the
      // dashboard), not to the member who typed it.
      if (
        by === 'AUTHOR' &&
        (comment.user_id !== actor.principal.userId || comment.author_organization_id)
      ) {
        throw new NotFoundError('Comment not found');
      }
      // Replies go with their comment (FK CASCADE); the audit counts them.
      const replyCount = comment.parent_comment_id
        ? 0
        : await this.repo.countReplies(comment.id, tx);
      await this.repo.deleteComment(comment.id, tx);
      await this.record(tx, OrganizationPostAuditAction.COMMENT_DELETED, post, actor, {
        postId,
        commentId,
        commentAuthorUserId: comment.user_id,
        deletedBy: by,
        ...(comment.parent_comment_id ? { parentCommentId: comment.parent_comment_id } : {}),
        ...(comment.author_organization_id ? { organizationReply: true } : {}),
        ...(replyCount > 0 ? { replyCount } : {}),
      });
    });
  }

  private async commentDTO(
    c: PostCommentWithAuthor,
    viewerUserId: string,
    clinic: PostAuthorDTO | null = null,
  ): Promise<PostCommentDTO> {
    if (c.author_organization_id) {
      // A clinic reply: shown as the clinic, never as the member who wrote it.
      const org = clinic ?? (await this.author(c.author_organization_id));
      return {
        id: c.id,
        postId: c.post_id,
        parentId: c.parent_comment_id,
        authorKind: 'ORGANIZATION',
        author: {
          userId: null,
          organizationId: org.organizationId,
          name: org.name,
          avatarUrl: org.logoUrl,
        },
        body: c.body,
        createdAt: c.created_at.toISOString(),
        mine: false,
      };
    }
    const name = [c.first_name, c.last_name].filter(Boolean).join(' ').trim();
    let avatarUrl: string | null = null;
    if (c.avatar_key) {
      try {
        avatarUrl =
          this.storage.getPublicUrl(c.avatar_key) ??
          (await this.storage.getSignedUrl(c.avatar_key, {
            operation: 'get',
            expiresIn: POST_MEDIA_URL_TTL_SECONDS,
          }));
      } catch (err) {
        this.log.warn({ err }, 'could not sign a commenter avatar');
      }
    }
    return {
      id: c.id,
      postId: c.post_id,
      parentId: c.parent_comment_id,
      authorKind: 'USER',
      author: { userId: c.user_id, organizationId: null, name, avatarUrl },
      body: c.body,
      createdAt: c.created_at.toISOString(),
      mine: c.user_id === viewerUserId,
    };
  }

  // =====================================================================
  // helpers
  // =====================================================================

  private async record(
    tx: Knex.Transaction,
    action: string,
    post: PostRow,
    actor: PostActor,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.audit.record(
      {
        action,
        entityType: OrganizationPostAuditEntity.POST,
        entityId: post.id,
        actorUserId: actor.principal.userId,
        metadata: { organizationId: post.organization_id, ...extra },
        context: actor.context,
      },
      tx,
    );
  }

  /** After the commit only (the bus never waits for one). */
  private publishPublished(post: PostRow): void {
    this.events.publish(OrganizationPostEvent.PUBLISHED, {
      organizationId: post.organization_id,
      postId: post.id,
    });
  }
}
