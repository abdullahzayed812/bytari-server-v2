import type { Knex } from 'knex';

/**
 * Admin on/off switches for whole sections of the app's Sections page. One
 * row per stable key; NO row = the section's built-in default (every section
 * existing today defaults to shown, so existing and new installations keep
 * their current behaviour until an admin changes it). Hiding a section never
 * touches its data — it is only a visibility / entry switch.
 */
const KEYS = ['VETERINARY_SYNDICATE_SECTION_ENABLED'];

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('section_visibility_settings', (t) => {
    t.text('setting_key').primary();
    t.boolean('enabled').notNullable();
    t.uuid('updated_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw(
    `ALTER TABLE section_visibility_settings ADD CONSTRAINT chk_section_visibility_settings_key
       CHECK (setting_key IN (${KEYS.map((k) => `'${k}'`).join(', ')}))`,
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('section_visibility_settings');
}
