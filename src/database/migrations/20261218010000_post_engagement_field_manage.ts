import type { Knex } from 'knex';

/**
 * 2026-12-16 phase:
 *
 *  1. Clinic posts — likes and comments (V36 counts "الإعجابات / التعليقات" and
 *     the "إدارة التعليقات" sheet).
 *       organization_post_likes     — one row per (post, user); CASCADE with the
 *                                     post and with the user (personal content).
 *       organization_post_comments  — a signed-in user's comment on a published
 *                                     post. The author deletes their own; the
 *                                     clinic deletes any with
 *                                     `organization.post.manage` (audited).
 *
 *  2. "إدارة الحقل" from a clinic's field file — the FARM OWNER allows a linked
 *     clinic to manage the field (`clinic_clients.field_manage_allowed`); a
 *     veterinarian of that clinic then joins the farm as VETERINARIAN. The
 *     membership remembers the clinic relationship it came from
 *     (`organization_memberships.via_clinic_client_id`) so that withdrawing the
 *     permission, leaving the clinic or the clinic archiving the field ends
 *     exactly those memberships (status LEFT) and nothing else.
 *
 * Rollback: refused while any like / comment exists or any membership came
 * through a clinic.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('organization_post_likes', (t) => {
    t.uuid('post_id')
      .notNullable()
      .references('id')
      .inTable('organization_posts')
      .onDelete('CASCADE');
    t.uuid('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(['post_id', 'user_id']);
    t.index(['user_id'], 'idx_org_post_likes_user');
  });

  await knex.schema.createTable('organization_post_comments', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('post_id')
      .notNullable()
      .references('id')
      .inTable('organization_posts')
      .onDelete('CASCADE');
    // Denormalized so every clinic-side query is scoped to the URL organization.
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
    t.uuid('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.text('body').notNullable();
    t.timestamps(true, true);
    t.index(['post_id', 'created_at'], 'idx_org_post_comments_post_created');
    t.index(['organization_id'], 'idx_org_post_comments_org');
  });
  await knex.raw(`
    ALTER TABLE organization_post_comments
      ADD CONSTRAINT chk_org_post_comments_body CHECK (
        char_length(btrim(body)) > 0 AND char_length(body) <= 1000
      )
  `);

  await knex.schema.alterTable('clinic_clients', (t) => {
    t.boolean('field_manage_allowed').notNullable().defaultTo(false);
    t.timestamp('field_manage_allowed_at', { useTz: true }).nullable();
  });
  await knex.raw(`
    ALTER TABLE clinic_clients
      ADD CONSTRAINT chk_clinic_clients_field_manage CHECK (
        field_manage_allowed = false OR kind = 'FIELD'
      )
  `);

  await knex.schema.alterTable('organization_memberships', (t) => {
    t.uuid('via_clinic_client_id')
      .nullable()
      .references('id')
      .inTable('clinic_clients')
      .onDelete('SET NULL');
    t.index(['via_clinic_client_id'], 'idx_org_memberships_via_clinic_client');
  });
}

export async function down(knex: Knex): Promise<void> {
  const count = async (q: Knex.QueryBuilder): Promise<number> => {
    const row = (await q.count<{ count: string }>({ count: '*' }).first()) as
      { count: string } | undefined;
    return Number(row?.count ?? 0);
  };
  if (
    (await count(knex('organization_post_likes'))) > 0 ||
    (await count(knex('organization_post_comments'))) > 0 ||
    (await count(knex('organization_memberships').whereNotNull('via_clinic_client_id'))) > 0
  ) {
    throw new Error(
      'Refusing to roll back post engagement / clinic field management: rows depend on it',
    );
  }
  await knex.schema.alterTable('organization_memberships', (t) => {
    t.dropIndex(['via_clinic_client_id'], 'idx_org_memberships_via_clinic_client');
    t.dropColumn('via_clinic_client_id');
  });
  await knex.raw(
    'ALTER TABLE clinic_clients DROP CONSTRAINT IF EXISTS chk_clinic_clients_field_manage',
  );
  await knex.schema.alterTable('clinic_clients', (t) => {
    t.dropColumn('field_manage_allowed_at');
    t.dropColumn('field_manage_allowed');
  });
  await knex.schema.dropTable('organization_post_comments');
  await knex.schema.dropTable('organization_post_likes');
}
