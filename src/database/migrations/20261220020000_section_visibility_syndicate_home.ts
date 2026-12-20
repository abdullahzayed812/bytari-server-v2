import type { Knex } from 'knex';

/**
 * Adds `VETERINARY_SYNDICATE_HOME_ENABLED` — the admin switch (on "صور أقسام
 * الصفحة الرئيسية") for the pinned-syndicates block on the veterinarian Home
 * screen, independent of the Sections-page key. No row = shown (default), so
 * nothing changes until an admin turns it off.
 */
const BEFORE = ['VETERINARY_SYNDICATE_SECTION_ENABLED'];
const AFTER = [...BEFORE, 'VETERINARY_SYNDICATE_HOME_ENABLED'];

const check = (keys: string[]): string =>
  `ALTER TABLE section_visibility_settings ADD CONSTRAINT chk_section_visibility_settings_key
     CHECK (setting_key IN (${keys.map((k) => `'${k}'`).join(', ')}))`;

export async function up(knex: Knex): Promise<void> {
  await knex.raw(
    'ALTER TABLE section_visibility_settings DROP CONSTRAINT chk_section_visibility_settings_key',
  );
  await knex.raw(check(AFTER));
}

export async function down(knex: Knex): Promise<void> {
  // Rows of the new key cannot satisfy the old CHECK — they are removed on rollback.
  await knex('section_visibility_settings')
    .where({ setting_key: 'VETERINARY_SYNDICATE_HOME_ENABLED' })
    .delete();
  await knex.raw(
    'ALTER TABLE section_visibility_settings DROP CONSTRAINT chk_section_visibility_settings_key',
  );
  await knex.raw(check(BEFORE));
}
