import type { Knex } from 'knex';

/**
 * Clinic Dashboard V36 — "المربون" (breeders) and "الحقول" (fields): the
 * clinic's own client relationships, plus the per-section display / sharing
 * settings both client viewers ("عياداتي" / "عيادات الحقل") read.
 *
 *   clinic_clients                    — one row per clinic ↔ breeder / field
 *   clinic_client_section_defaults    — the clinic's default section layout per kind
 *   farm_details.public_code          — the farm's PUBLIC ID (7 chars) a clinic
 *                                       links a field by. Deliberately NOT the
 *                                       `join_code`, which grants farm membership.
 *
 * A BREEDER is a clinic-created contact (no account needed), optionally linked
 * to an app account — the link only becomes effective once that user accepts
 * (`link_status` PENDING → LINKED). A FIELD is always an existing FARM
 * organization, identified by the farm itself (never by its owner) and also
 * needs the farm owner's acceptance.
 *
 * Archiving / leaving never deletes a row: history (and, later, the ledger)
 * keeps pointing at it. The organization FKs are RESTRICT for the same reason.
 *
 * Org-RBAC: `clinic.client.read` / `clinic.client.manage`, granted to the clinic
 * VETERINARIAN and STAFF roles (OWNER override + supervisor grants as usual).
 * The org RBAC seed applies the same keys + grants on a fresh database.
 *
 * Rollback: `down` drops the two tables, the farm public code and the permissions.
 */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 7;

const PERMISSIONS = [
  {
    key: 'clinic.client.read',
    description: 'View this clinic’s breeders and fields (clinic dashboard)',
  },
  {
    key: 'clinic.client.manage',
    description:
      'Add, edit, link, archive and restore this clinic’s breeders and fields, and set their sections',
  },
];
const ROLE_GRANTS = ['VETERINARIAN', 'STAFF'];

export async function up(knex: Knex): Promise<void> {
  // --- farm public code -------------------------------------------------
  await knex.raw(`
    CREATE OR REPLACE FUNCTION generate_farm_public_code() RETURNS text
    LANGUAGE plpgsql VOLATILE AS $$
    DECLARE
      alphabet constant text := '${ALPHABET}';
      n constant int := ${ALPHABET.length};
      cutoff constant int := (256 / n) * n;
      code text;
      bytes bytea;
      b int;
      i int;
    BEGIN
      LOOP
        code := '';
        WHILE length(code) < ${CODE_LENGTH} LOOP
          bytes := uuid_send(gen_random_uuid());
          FOR i IN 0..15 LOOP
            CONTINUE WHEN i = 6 OR i = 8;
            b := get_byte(bytes, i);
            CONTINUE WHEN b >= cutoff;
            code := code || substr(alphabet, (b % n) + 1, 1);
            EXIT WHEN length(code) = ${CODE_LENGTH};
          END LOOP;
        END LOOP;
        EXIT WHEN NOT EXISTS (SELECT 1 FROM farm_details WHERE public_code = code);
      END LOOP;
      RETURN code;
    END;
    $$
  `);
  await knex.schema.alterTable('farm_details', (t) => {
    t.text('public_code').nullable();
  });
  await knex.raw(`CREATE UNIQUE INDEX uq_farm_details_public_code ON farm_details (public_code)`);
  await knex.raw(`
    DO $$
    DECLARE r record;
    BEGIN
      FOR r IN SELECT organization_id FROM farm_details WHERE public_code IS NULL LOOP
        LOOP
          BEGIN
            UPDATE farm_details SET public_code = generate_farm_public_code()
              WHERE organization_id = r.organization_id;
            EXIT;
          EXCEPTION WHEN unique_violation THEN
          END;
        END LOOP;
      END LOOP;
    END $$
  `);
  await knex.raw(`
    CREATE OR REPLACE FUNCTION farm_details_assign_public_code() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.public_code IS NULL THEN
        NEW.public_code := generate_farm_public_code();
      END IF;
      RETURN NEW;
    END;
    $$
  `);
  await knex.raw(`
    CREATE TRIGGER trg_farm_details_public_code
      BEFORE INSERT ON farm_details
      FOR EACH ROW EXECUTE FUNCTION farm_details_assign_public_code()
  `);
  await knex.raw(`ALTER TABLE farm_details ALTER COLUMN public_code SET NOT NULL`);
  await knex.raw(`
    ALTER TABLE farm_details
      ADD CONSTRAINT chk_farm_details_public_code CHECK (public_code ~ '^[${ALPHABET}]{${CODE_LENGTH}}$')
  `);

  // --- clinic clients ---------------------------------------------------
  await knex.schema.createTable('clinic_clients', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
    t.text('kind').notNullable();
    t.text('display_name').notNullable();
    t.text('phone').nullable();
    t.text('address').nullable();
    t.text('animal_types').nullable();
    /** Internal clinic note shown under the phone — never sent to the client. */
    t.text('clinic_note').nullable();
    t.text('photo_key').nullable();
    t.uuid('linked_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.uuid('farm_organization_id')
      .nullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
    t.text('link_status').notNullable();
    t.timestamp('link_requested_at', { useTz: true }).nullable();
    t.timestamp('link_responded_at', { useTz: true }).nullable();
    t.timestamp('left_at', { useTz: true }).nullable();
    t.timestamp('archived_at', { useTz: true }).nullable();
    t.uuid('archived_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.text('archive_reason').nullable();
    /** Per-client section layout; NULL = follow the clinic default for the kind. */
    t.jsonb('sections').nullable();
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['organization_id', 'kind', 'archived_at'], 'idx_clinic_clients_org_kind');
    t.index(['linked_user_id'], 'idx_clinic_clients_linked_user');
    t.index(['farm_organization_id'], 'idx_clinic_clients_farm');
  });
  await knex.raw(`
    ALTER TABLE clinic_clients
      ADD CONSTRAINT chk_clinic_clients_kind CHECK (kind IN ('BREEDER', 'FIELD')),
      ADD CONSTRAINT chk_clinic_clients_link_status
        CHECK (link_status IN ('UNLINKED', 'PENDING', 'LINKED', 'DECLINED', 'LEFT')),
      ADD CONSTRAINT chk_clinic_clients_archive_reason
        CHECK (archive_reason IS NULL OR archive_reason IN ('CLINIC', 'CLIENT_LEFT', 'LINK_DECLINED')),
      ADD CONSTRAINT chk_clinic_clients_shape CHECK (
        (kind = 'FIELD' AND farm_organization_id IS NOT NULL AND linked_user_id IS NULL
           AND link_status <> 'UNLINKED')
        OR (kind = 'BREEDER' AND farm_organization_id IS NULL
           AND (link_status = 'UNLINKED') = (linked_user_id IS NULL))
      ),
      ADD CONSTRAINT chk_clinic_clients_archive_pair
        CHECK ((archived_at IS NULL) = (archive_reason IS NULL))
  `);
  // One relationship per (clinic, account) and per (clinic, farm), archived or not:
  // re-adding restores / re-requests the existing row instead of duplicating it.
  await knex.raw(`
    CREATE UNIQUE INDEX uq_clinic_clients_org_user
      ON clinic_clients (organization_id, linked_user_id) WHERE linked_user_id IS NOT NULL
  `);
  await knex.raw(`
    CREATE UNIQUE INDEX uq_clinic_clients_org_farm
      ON clinic_clients (organization_id, farm_organization_id) WHERE farm_organization_id IS NOT NULL
  `);

  await knex.schema.createTable('clinic_client_section_defaults', (t) => {
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('CASCADE');
    t.text('kind').notNullable();
    t.jsonb('sections').notNullable();
    t.uuid('updated_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(['organization_id', 'kind']);
  });
  await knex.raw(`
    ALTER TABLE clinic_client_section_defaults
      ADD CONSTRAINT chk_ccsd_kind CHECK (kind IN ('BREEDER', 'FIELD'))
  `);

  // --- permissions ------------------------------------------------------
  for (const p of PERMISSIONS) {
    await knex('organization_permissions')
      .insert(p)
      .onConflict('key')
      .merge({ description: p.description, updated_at: knex.fn.now() });
  }
  const roles = await knex('organization_roles').whereIn('key', ROLE_GRANTS).select('id');
  const perms = await knex('organization_permissions')
    .whereIn(
      'key',
      PERMISSIONS.map((p) => p.key),
    )
    .select('id');
  const rows = roles.flatMap((r: { id: string }) =>
    perms.map((p: { id: string }) => ({
      organization_role_id: r.id,
      organization_permission_id: p.id,
    })),
  );
  if (rows.length > 0) {
    await knex('organization_role_permissions')
      .insert(rows)
      .onConflict(['organization_role_id', 'organization_permission_id'])
      .ignore();
  }
}

export async function down(knex: Knex): Promise<void> {
  const perms = await knex('organization_permissions')
    .whereIn(
      'key',
      PERMISSIONS.map((p) => p.key),
    )
    .select('id');
  const ids = perms.map((p: { id: string }) => p.id);
  if (ids.length > 0) {
    await knex('organization_supervisor_permissions')
      .whereIn('organization_permission_id', ids)
      .delete();
    await knex('organization_role_permissions').whereIn('organization_permission_id', ids).delete();
    await knex('organization_permissions').whereIn('id', ids).delete();
  }
  await knex.schema.dropTableIfExists('clinic_client_section_defaults');
  await knex.schema.dropTableIfExists('clinic_clients');
  await knex.raw('DROP TRIGGER IF EXISTS trg_farm_details_public_code ON farm_details');
  await knex.raw('DROP FUNCTION IF EXISTS farm_details_assign_public_code()');
  await knex.raw('ALTER TABLE farm_details DROP CONSTRAINT IF EXISTS chk_farm_details_public_code');
  await knex.raw('DROP INDEX IF EXISTS uq_farm_details_public_code');
  await knex.schema.alterTable('farm_details', (t) => {
    t.dropColumn('public_code');
  });
  await knex.raw('DROP FUNCTION IF EXISTS generate_farm_public_code()');
}
