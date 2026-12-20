import type { Knex } from 'knex';

/**
 * 2026-12-20: replies on clinic post comments — the clinic answers a comment
 * from its dashboard, published under the CLINIC's identity.
 *
 * Extends `organization_post_comments` (no parallel discussion table):
 *
 *   parent_comment_id      — NULL = a top-level comment; set = a reply to that
 *                            comment. A composite FK on (parent_comment_id,
 *                            post_id) → (id, post_id) keeps a reply on the SAME
 *                            post as its parent, and deleting the parent
 *                            deletes its replies (CASCADE).
 *   author_organization_id — set only on a reply written on behalf of the
 *                            clinic. The CHECK pins it to the post's own
 *                            clinic (`organization_id`) and to replies, so no
 *                            request can make a comment speak for another
 *                            organization. `user_id` stays the real actor
 *                            (audit), never shown as the author of a clinic
 *                            reply.
 *
 * So a row is exactly one of: a user comment (no parent), a user reply
 * (parent, no organization) or a clinic reply (parent + organization).
 * One level only (a reply has no replies) — enforced by the service.
 *
 * Rollback: refused while any reply exists (it would turn into a comment).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE organization_post_comments
      ADD CONSTRAINT uq_org_post_comments_id_post UNIQUE (id, post_id)
  `);
  await knex.schema.alterTable('organization_post_comments', (t) => {
    t.uuid('parent_comment_id').nullable();
    t.uuid('author_organization_id')
      .nullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
  });
  await knex.raw(`
    ALTER TABLE organization_post_comments
      ADD CONSTRAINT fk_org_post_comments_parent
        FOREIGN KEY (parent_comment_id, post_id)
        REFERENCES organization_post_comments (id, post_id)
        ON DELETE CASCADE,
      ADD CONSTRAINT chk_org_post_comments_parent_not_self CHECK (
        parent_comment_id IS NULL OR parent_comment_id <> id
      ),
      ADD CONSTRAINT chk_org_post_comments_org_reply CHECK (
        author_organization_id IS NULL OR (
          parent_comment_id IS NOT NULL AND author_organization_id = organization_id
        )
      )
  `);
  await knex.schema.alterTable('organization_post_comments', (t) => {
    t.index(['parent_comment_id', 'created_at'], 'idx_org_post_comments_parent_created');
  });
}

export async function down(knex: Knex): Promise<void> {
  const row = (await knex('organization_post_comments')
    .whereNotNull('parent_comment_id')
    .count<{ count: string }>({ count: '*' })
    .first()) as { count: string } | undefined;
  if (Number(row?.count ?? 0) > 0) {
    throw new Error('Refusing to roll back comment replies: replies exist');
  }
  await knex.schema.alterTable('organization_post_comments', (t) => {
    t.dropIndex(['parent_comment_id', 'created_at'], 'idx_org_post_comments_parent_created');
  });
  await knex.raw(`
    ALTER TABLE organization_post_comments
      DROP CONSTRAINT IF EXISTS chk_org_post_comments_org_reply,
      DROP CONSTRAINT IF EXISTS chk_org_post_comments_parent_not_self,
      DROP CONSTRAINT IF EXISTS fk_org_post_comments_parent
  `);
  await knex.schema.alterTable('organization_post_comments', (t) => {
    t.dropColumn('author_organization_id');
    t.dropColumn('parent_comment_id');
  });
  await knex.raw(
    'ALTER TABLE organization_post_comments DROP CONSTRAINT IF EXISTS uq_org_post_comments_id_post',
  );
}
