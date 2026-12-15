import type { Knex } from 'knex';

import { whereTextSearch } from '../../../shared/database/search.js';
import type { PostFilter, PostStatus } from '../domain/organization-post.constants.js';
import type { PostMediaInput, PostMediaRow, PostRow } from '../domain/organization-post.types.js';

const POSTS = 'organization_posts';
const MEDIA = 'organization_post_media';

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
}
