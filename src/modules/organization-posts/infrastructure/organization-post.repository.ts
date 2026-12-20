import type { Knex } from 'knex';

import { whereTextSearch } from '../../../shared/database/search.js';
import type { PostFilter, PostStatus } from '../domain/organization-post.constants.js';
import type {
  PostCommentRow,
  PostEngagement,
  PostMediaInput,
  PostMediaRow,
  PostRow,
} from '../domain/organization-post.types.js';

const POSTS = 'organization_posts';
const MEDIA = 'organization_post_media';
const LIKES = 'organization_post_likes';
const COMMENTS = 'organization_post_comments';

/** A comment joined with its author's display data. */
export interface PostCommentWithAuthor extends PostCommentRow {
  first_name: string | null;
  last_name: string | null;
  avatar_key: string | null;
}

export interface PostFields {
  title: string | null;
  body: string;
  status: PostStatus;
  pinned: boolean;
  publishedAt: Date | null;
}

/** Data access for clinic posts — every read and write is scoped to one organization. */
export class OrganizationPostRepository {
  constructor(private readonly db: Knex) {}

  private conn(trx?: Knex.Transaction): Knex | Knex.Transaction {
    return trx ?? this.db;
  }

  /** The management list ("إدارة المنشورات"): pinned first, then most recently updated. */
  async listForManagement(
    organizationId: string,
    f: { filter: PostFilter; search?: string; page: number; pageSize: number },
  ): Promise<{ items: PostRow[]; total: number }> {
    const q = this.db(POSTS).where('organization_id', organizationId);
    if (f.filter === 'PUBLISHED') q.where('status', 'PUBLISHED');
    else if (f.filter === 'DRAFT') q.where('status', 'DRAFT');
    else if (f.filter === 'PINNED') q.where('pinned', true);
    if (f.search?.trim()) whereTextSearch(q, f.search, { columns: ['title', 'body'] });
    const countRows = (await q.clone().count<{ count: string }[]>('* as count')) as Array<{
      count: string;
    }>;
    const count = countRows[0]?.count;
    const items = (await q
      .orderBy([
        { column: 'pinned', order: 'desc' },
        { column: 'updated_at', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .limit(f.pageSize)
      .offset((f.page - 1) * f.pageSize)) as PostRow[];
    return { items, total: Number(count ?? 0) };
  }

  /** The public feed: published only, pinned first, then newest published. */
  async listPublished(
    organizationId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: PostRow[]; total: number }> {
    const q = this.db(POSTS).where({ organization_id: organizationId, status: 'PUBLISHED' });
    const countRows = (await q.clone().count<{ count: string }[]>('* as count')) as Array<{
      count: string;
    }>;
    const count = countRows[0]?.count;
    const items = (await q
      .orderBy([
        { column: 'pinned', order: 'desc' },
        { column: 'published_at', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .limit(pageSize)
      .offset((page - 1) * pageSize)) as PostRow[];
    return { items, total: Number(count ?? 0) };
  }

  async stats(
    organizationId: string,
  ): Promise<{ published: number; drafts: number; pinned: number }> {
    const row = (await this.db(POSTS)
      .where('organization_id', organizationId)
      .select(
        this.db.raw(`COUNT(*) FILTER (WHERE status = 'PUBLISHED')::int AS published`),
        this.db.raw(`COUNT(*) FILTER (WHERE status = 'DRAFT')::int AS drafts`),
        this.db.raw(`COUNT(*) FILTER (WHERE pinned)::int AS pinned`),
      )
      .first()) as { published: number; drafts: number; pinned: number } | undefined;
    return {
      published: Number(row?.published ?? 0),
      drafts: Number(row?.drafts ?? 0),
      pinned: Number(row?.pinned ?? 0),
    };
  }

  async find(
    organizationId: string,
    postId: string,
    trx?: Knex.Transaction,
  ): Promise<PostRow | null> {
    const row = (await this.conn(trx)(POSTS)
      .where({ organization_id: organizationId, id: postId })
      .first()) as PostRow | undefined;
    return row ?? null;
  }

  async lock(
    organizationId: string,
    postId: string,
    trx: Knex.Transaction,
  ): Promise<PostRow | null> {
    const row = (await trx(POSTS)
      .where({ organization_id: organizationId, id: postId })
      .forUpdate()
      .first()) as PostRow | undefined;
    return row ?? null;
  }

  async insert(
    organizationId: string,
    fields: PostFields,
    userId: string,
    trx: Knex.Transaction,
  ): Promise<PostRow> {
    const [row] = (await trx(POSTS)
      .insert({
        organization_id: organizationId,
        title: fields.title,
        body: fields.body,
        status: fields.status,
        pinned: fields.pinned,
        published_at: fields.publishedAt,
        created_by_user_id: userId,
        updated_by_user_id: userId,
      })
      .returning('*')) as PostRow[];
    return row!;
  }

  async update(
    postId: string,
    patch: Partial<PostFields>,
    userId: string,
    trx: Knex.Transaction,
  ): Promise<PostRow> {
    const cols: Record<string, unknown> = { updated_by_user_id: userId, updated_at: trx.fn.now() };
    if (patch.title !== undefined) cols.title = patch.title;
    if (patch.body !== undefined) cols.body = patch.body;
    if (patch.status !== undefined) cols.status = patch.status;
    if (patch.pinned !== undefined) cols.pinned = patch.pinned;
    if (patch.publishedAt !== undefined) cols.published_at = patch.publishedAt;
    const [row] = (await trx(POSTS).where({ id: postId }).update(cols).returning('*')) as PostRow[];
    return row!;
  }

  async delete(postId: string, trx: Knex.Transaction): Promise<void> {
    await trx(POSTS).where({ id: postId }).delete();
  }

  /** +1 view (published posts only); never touches `updated_at`. */
  async incrementViews(organizationId: string, postId: string): Promise<void> {
    await this.db(POSTS)
      .where({ organization_id: organizationId, id: postId, status: 'PUBLISHED' })
      .increment('view_count', 1);
  }

  async listMedia(postIds: string[], trx?: Knex.Transaction): Promise<PostMediaRow[]> {
    if (postIds.length === 0) return [];
    return (await this.conn(trx)(MEDIA)
      .whereIn('post_id', postIds)
      .orderBy([
        { column: 'post_id', order: 'asc' },
        { column: 'position', order: 'asc' },
      ])) as PostMediaRow[];
  }

  /** Replace the post's attachments as a whole (ordered); returns nothing. */
  async replaceMedia(
    organizationId: string,
    postId: string,
    media: PostMediaInput[],
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx(MEDIA).where({ post_id: postId }).delete();
    if (media.length === 0) return;
    await trx(MEDIA).insert(
      media.map((m, position) => ({
        post_id: postId,
        organization_id: organizationId,
        kind: m.kind,
        storage_key: m.storageKey,
        file_name: m.fileName,
        mime_type: m.mimeType,
        size_bytes: m.sizeBytes,
        position,
      })),
    );
  }

  /** Whether another post already holds this object (a key is attached once). */
  async keyUsedElsewhere(storageKey: string, postId: string | null): Promise<boolean> {
    const q = this.db(MEDIA).where({ storage_key: storageKey });
    if (postId) q.whereNot({ post_id: postId });
    return Boolean(await q.first('id'));
  }

  // =====================================================================
  // engagement — likes and comments
  // =====================================================================

  /** Like / comment counts per post, plus whether `userId` liked each. */
  async engagement(postIds: string[], userId: string | null): Promise<Map<string, PostEngagement>> {
    const out = new Map<string, PostEngagement>();
    if (postIds.length === 0) return out;
    for (const id of postIds) out.set(id, { likeCount: 0, commentCount: 0, likedByMe: false });
    const likes = await this.db(LIKES)
      .whereIn('post_id', postIds)
      .groupBy('post_id')
      .select(
        'post_id',
        this.db.raw('COUNT(*)::int AS n'),
        this.db.raw('BOOL_OR(user_id = ?) AS mine', [
          userId ?? '00000000-0000-0000-0000-000000000000',
        ]),
      );
    for (const r of likes) {
      const e = out.get(r.post_id)!;
      e.likeCount = Number(r.n);
      e.likedByMe = Boolean(userId) && r.mine === true;
    }
    const comments = await this.db(COMMENTS)
      .whereIn('post_id', postIds)
      .groupBy('post_id')
      .select('post_id', this.db.raw('COUNT(*)::int AS n'));
    for (const r of comments) out.get(r.post_id)!.commentCount = Number(r.n);
    return out;
  }

  /** Idempotent like; returns nothing (the caller re-reads the counts). */
  async like(postId: string, userId: string): Promise<void> {
    await this.db(LIKES)
      .insert({ post_id: postId, user_id: userId })
      .onConflict(['post_id', 'user_id'])
      .ignore();
  }

  async unlike(postId: string, userId: string): Promise<void> {
    await this.db(LIKES).where({ post_id: postId, user_id: userId }).delete();
  }

  /** Top-level comments, oldest first (a conversation reads top-down). */
  async listComments(
    organizationId: string,
    postId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: PostCommentWithAuthor[]; total: number }> {
    const q = this.db(`${COMMENTS} as c`)
      .where({
        'c.organization_id': organizationId,
        'c.post_id': postId,
      })
      .whereNull('c.parent_comment_id');
    const countRows = (await q.clone().count<{ count: string }[]>('* as count')) as Array<{
      count: string;
    }>;
    const items = (await q
      .leftJoin('users as u', 'u.id', 'c.user_id')
      .select('c.*', 'u.first_name', 'u.last_name', 'u.avatar_key')
      .orderBy([
        { column: 'c.created_at', order: 'asc' },
        { column: 'c.id', order: 'asc' },
      ])
      .limit(pageSize)
      .offset((page - 1) * pageSize)) as PostCommentWithAuthor[];
    return { items, total: Number(countRows[0]?.count ?? 0) };
  }

  /** Every reply to the given comments, oldest first. */
  async listReplies(parentIds: string[]): Promise<PostCommentWithAuthor[]> {
    if (parentIds.length === 0) return [];
    return (await this.db(`${COMMENTS} as c`)
      .leftJoin('users as u', 'u.id', 'c.user_id')
      .whereIn('c.parent_comment_id', parentIds)
      .select('c.*', 'u.first_name', 'u.last_name', 'u.avatar_key')
      .orderBy([
        { column: 'c.created_at', order: 'asc' },
        { column: 'c.id', order: 'asc' },
      ])) as PostCommentWithAuthor[];
  }

  async insertComment(
    organizationId: string,
    postId: string,
    userId: string,
    body: string,
    trx: Knex.Transaction,
    reply: { parentCommentId: string; asOrganization: boolean } | null = null,
  ): Promise<PostCommentRow> {
    const [row] = (await trx(COMMENTS)
      .insert({
        organization_id: organizationId,
        post_id: postId,
        user_id: userId,
        body,
        parent_comment_id: reply?.parentCommentId ?? null,
        author_organization_id: reply?.asOrganization ? organizationId : null,
      })
      .returning('*')) as PostCommentRow[];
    return row!;
  }

  /** Number of replies under a comment (audit of a moderation delete). */
  async countReplies(commentId: string, trx: Knex.Transaction): Promise<number> {
    const row = (await trx(COMMENTS)
      .where({ parent_comment_id: commentId })
      .count<{ count: string }>({ count: '*' })
      .first()) as { count: string } | undefined;
    return Number(row?.count ?? 0);
  }

  async findCommentWithAuthor(commentId: string): Promise<PostCommentWithAuthor | null> {
    const row = await this.db(`${COMMENTS} as c`)
      .leftJoin('users as u', 'u.id', 'c.user_id')
      .where('c.id', commentId)
      .first('c.*', 'u.first_name', 'u.last_name', 'u.avatar_key');
    return row ?? null;
  }

  /** The comment, scoped to the organization AND post in the URL (else null → 404). */
  async lockComment(
    organizationId: string,
    postId: string,
    commentId: string,
    trx: Knex.Transaction,
  ): Promise<PostCommentRow | null> {
    const row = (await trx(COMMENTS)
      .where({ id: commentId, organization_id: organizationId, post_id: postId })
      .forUpdate()
      .first()) as PostCommentRow | undefined;
    return row ?? null;
  }

  async deleteComment(commentId: string, trx: Knex.Transaction): Promise<void> {
    await trx(COMMENTS).where({ id: commentId }).delete();
  }
}
