import type { Knex } from 'knex';

/**
 * Clinic Dashboard V36 "إدارة المنشورات" — clinic posts shown on the public
 * clinic profile (latest-post card above the store + the full feed).
 *
 *   organization_posts       — one post: optional title, text, DRAFT / PUBLISHED,
 *                              pinned (published only), view counter.
 *   organization_post_media  — up to 8 ordered attachments per post (IMAGE /
 *                              VIDEO / FILE), each a private R2 object under
 *                              `organization-posts/<organizationId>/…`.
 *
 * Permission `organization.post.manage` (create / edit / publish / pin /
 * delete) — no role grant: the OWNER (override) or an explicit supervisor
 * grant. Reading published posts needs no organization permission.
 *
 * Rollback: refused while any post exists.
 */
const PERMISSION = {
  key: 'organization.post.manage',
  description: 'Create, edit, publish, pin and delete the organization’s posts',
};

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('organization_posts', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    // RESTRICT like every other operational table: the admin purge removes
    // posts explicitly (and their media from storage) before the organization.
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
    t.string('title', 140).nullable();
    t.text('body').notNullable().defaultTo('');
    t.string('status', 12).notNullable();
    t.boolean('pinned').notNullable().defaultTo(false);
    t.integer('view_count').notNullable().defaultTo(0);
    t.timestamp('published_at', { useTz: true }).nullable();
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.uuid('updated_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.timestamps(true, true);
    t.index(['organization_id', 'status', 'published_at'], 'idx_org_posts_org_status_published');
    t.index(['organization_id', 'updated_at'], 'idx_org_posts_org_updated');
  });
  await knex.raw(`
    ALTER TABLE organization_posts
      ADD CONSTRAINT chk_org_posts_status CHECK (status IN ('DRAFT', 'PUBLISHED')),
      ADD CONSTRAINT chk_org_posts_body_len CHECK (char_length(body) <= 10000),
      ADD CONSTRAINT chk_org_posts_published CHECK (
        (status = 'PUBLISHED' AND published_at IS NOT NULL) OR (status = 'DRAFT' AND pinned = false)
      ),
      ADD CONSTRAINT chk_org_posts_views CHECK (view_count >= 0)
  `);

  await knex.schema.createTable('organization_post_media', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('post_id')
      .notNullable()
      .references('id')
      .inTable('organization_posts')
      .onDelete('CASCADE');
    // Denormalized for the purge's storage sweep and org-scoped key checks.
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
    t.string('kind', 8).notNullable();
    t.string('storage_key', 500).notNullable().unique();
    t.string('file_name', 255).notNullable();
    t.string('mime_type', 120).notNullable();
    t.bigInteger('size_bytes').notNullable();
    t.smallint('position').notNullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.unique(['post_id', 'position'], { indexName: 'uq_org_post_media_position' });
  });
  await knex.raw(`
    ALTER TABLE organization_post_media
      ADD CONSTRAINT chk_org_post_media_kind CHECK (kind IN ('IMAGE', 'VIDEO', 'FILE')),
      ADD CONSTRAINT chk_org_post_media_position CHECK (position >= 0 AND position < 8),
      ADD CONSTRAINT chk_org_post_media_size CHECK (size_bytes > 0)
  `);

  await knex('organization_permissions')
    .insert(PERMISSION)
    .onConflict('key')
    .merge({ description: PERMISSION.description, updated_at: knex.fn.now() });
}

export async function down(knex: Knex): Promise<void> {
  const row = (await knex('organization_posts')
    .count<{ count: string }>({ count: '*' })
    .first()) as { count: string } | undefined;
  if (Number(row?.count ?? 0) > 0) {
    throw new Error('Refusing to roll back organization posts: organization_posts holds rows');
  }
  await knex.schema.dropTable('organization_post_media');
  await knex.schema.dropTable('organization_posts');
  const perm = await knex('organization_permissions').where({ key: PERMISSION.key }).first('id');
  if (perm) {
    await knex('organization_supervisor_permissions')
      .where({ organization_permission_id: perm.id })
      .delete();
    await knex('organization_role_permissions')
      .where({ organization_permission_id: perm.id })
      .delete();
    await knex('organization_permissions').where({ id: perm.id }).delete();
  }
}
