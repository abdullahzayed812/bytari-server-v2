import type { Knex } from 'knex';

/**
 * Office customer icon customization: a veterinary office's default customer
 * layout ("تخصيص الأيقونات" → new customers) lives in the same
 * `clinic_client_section_defaults` table, keyed (organization_id, kind) — so
 * the kind check gains CUSTOMER. Rows stay isolated by organization and kind.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE clinic_client_section_defaults DROP CONSTRAINT chk_ccsd_kind;
    ALTER TABLE clinic_client_section_defaults
      ADD CONSTRAINT chk_ccsd_kind CHECK (kind IN ('BREEDER', 'FIELD', 'CUSTOMER'));
  `);
}

export async function down(knex: Knex): Promise<void> {
  const row = await knex('clinic_client_section_defaults')
    .where({ kind: 'CUSTOMER' })
    .count<{ count: string }[]>('* as count')
    .first();
  if (Number(row?.count ?? 0) > 0) {
    throw new Error(
      'Refusing to roll back: office customer section defaults exist (kind CUSTOMER).',
    );
  }
  await knex.raw(`
    ALTER TABLE clinic_client_section_defaults DROP CONSTRAINT chk_ccsd_kind;
    ALTER TABLE clinic_client_section_defaults
      ADD CONSTRAINT chk_ccsd_kind CHECK (kind IN ('BREEDER', 'FIELD'));
  `);
}
