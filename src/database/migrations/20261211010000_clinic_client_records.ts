import type { Knex } from 'knex';

/**
 * Clinic Dashboard V36, Part 2: the medical records a clinic keeps for its
 * breeders and fields (client level, never per pet):
 *
 *   clinic_client_records        one row per record of a client's section
 *                                (vacc / treat / animals / exam / lab / appoint
 *                                / remind / rx / files / notes). Section-specific
 *                                fields live in `data` (validated per section by
 *                                the service); the fields the workflows query
 *                                (status, dates, head count, the shared flag) are
 *                                columns.
 *   clinic_client_section_reads  the client viewer's per-section read marker
 *                                (unread counters).
 *   clinic_clients.first_linked_at / shared_history_from
 *                                the re-link cutoff: once a relationship has
 *                                ended, a new accepted link only exposes records
 *                                shared from that moment on.
 *
 * The existing pet model (medical_records, vaccinations, animal_reminders) is
 * not touched.
 *
 * Subject integrity is enforced by the database:
 *  - (clinic_client_id, organization_id) → clinic_clients(id, organization_id):
 *    a record can never point at another clinic's client;
 *  - (animal_record_id, clinic_client_id) → clinic_client_records(id, clinic_client_id):
 *    a herd link can only point at the same client's own record;
 *  - the status set is per section, notes are never shared.
 *
 * Records are never deleted because a relationship ended. A clinic "delete" is
 * a soft delete (`deleted_at`) so the audit trail keeps resolving. The FKs to
 * the clinic and the client are RESTRICT; the organization purge removes the
 * rows explicitly.
 *
 * Org-RBAC: nine `clinic.medical.*` keys. VETERINARIAN gets all of them, STAFF
 * all but delete (mirrors the pet model), and supervisors only by explicit grant.
 *
 * Rollback: `down` drops the tables, the columns, the extra unique keys and the
 * permissions.
 */
const SECTIONS = [
  'vacc',
  'treat',
  'animals',
  'exam',
  'lab',
  'appoint',
  'remind',
  'rx',
  'files',
  'notes',
];

const PERMISSIONS = [
  {
    key: 'clinic.medical.read',
    description: 'View the medical records of this clinic’s breeders and fields',
  },
  {
    key: 'clinic.medical.create',
    description: 'Add medical records for this clinic’s breeders and fields',
  },
  {
    key: 'clinic.medical.update',
    description: 'Edit medical records of this clinic’s breeders and fields',
  },
  {
    key: 'clinic.medical.delete',
    description: 'Delete medical records of this clinic’s breeders and fields',
  },
  {
    key: 'clinic.medical.treatment.manage',
    description: 'Record treatments and prescriptions for breeders and fields',
  },
  {
    key: 'clinic.medical.vaccination.manage',
    description: 'Record group vaccinations and reminders for breeders and fields',
  },
  {
    key: 'clinic.medical.lab.request',
    description: 'Request laboratory tests for breeders and fields',
  },
  {
    key: 'clinic.medical.lab.result',
    description: 'Enter and edit laboratory results for breeders and fields',
  },
  {
    key: 'clinic.medical.notes.read',
    description: 'View and write the clinic’s private notes on breeders and fields',
  },
];
const ROLE_GRANTS: Record<string, string[]> = {
  VETERINARIAN: PERMISSIONS.map((p) => p.key),
  STAFF: PERMISSIONS.map((p) => p.key).filter((k) => k !== 'clinic.medical.delete'),
};

const inList = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');

export async function up(knex: Knex): Promise<void> {
  // --- relationship cutoff ------------------------------------------------
  await knex.schema.alterTable('clinic_clients', (t) => {
    t.timestamp('first_linked_at', { useTz: true }).nullable();
    t.timestamp('shared_history_from', { useTz: true }).nullable();
  });
  // Relationships already LINKED before this migration were linked once.
  await knex.raw(`
    UPDATE clinic_clients SET first_linked_at = COALESCE(link_responded_at, updated_at)
     WHERE link_status = 'LINKED' OR (link_status = 'LEFT' AND link_responded_at IS NOT NULL)
  `);
  await knex.raw(
    'ALTER TABLE clinic_clients ADD CONSTRAINT uq_clinic_clients_id_org UNIQUE (id, organization_id)',
  );

  // --- records -------------------------------------------------------------
  await knex.schema.createTable('clinic_client_records', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id').notNullable();
    t.uuid('clinic_client_id').notNullable();
    t.string('section', 16).notNullable();
    t.string('entry_mode', 8).notNullable().defaultTo('FULL');
    t.string('title', 160).notNullable();
    t.text('details').nullable();
    t.date('record_date').notNullable();
    t.string('record_time', 5).nullable();
    t.date('reminder_date').nullable();
    t.string('status', 16).nullable();
    t.integer('head_count').nullable();
    t.uuid('animal_record_id').nullable();
    t.string('animal_label', 160).nullable();
    t.jsonb('data').notNullable().defaultTo('{}');
    t.boolean('shared').notNullable().defaultTo(false);
    t.timestamp('shared_at', { useTz: true }).nullable();
    t.text('attachment_key').nullable();
    t.string('attachment_name', 200).nullable();
    t.string('attachment_mime', 64).nullable();
    t.integer('attachment_size').nullable();
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    // Attribution survives the author's account deletion ("أضيف بواسطة").
    t.string('created_by_name', 160).notNullable();
    t.uuid('updated_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.uuid('client_request_id').nullable();
    t.integer('version').notNullable().defaultTo(1);
    t.timestamp('deleted_at', { useTz: true }).nullable();
    t.uuid('deleted_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.timestamps(true, true);

    t.foreign('organization_id').references('id').inTable('organizations').onDelete('RESTRICT');
    t.foreign(['clinic_client_id', 'organization_id'], 'fk_ccr_client_same_org')
      .references(['id', 'organization_id'])
      .inTable('clinic_clients')
      .onDelete('RESTRICT');
    t.unique(['id', 'clinic_client_id'], { indexName: 'uq_ccr_id_client' });
    t.unique(['organization_id', 'client_request_id'], { indexName: 'uq_ccr_request' });
  });
  await knex.raw(`
    ALTER TABLE clinic_client_records
      ADD CONSTRAINT fk_ccr_animal_same_client FOREIGN KEY (animal_record_id, clinic_client_id)
        REFERENCES clinic_client_records (id, clinic_client_id) ON DELETE RESTRICT,
      ADD CONSTRAINT chk_ccr_section CHECK (section IN (${inList(SECTIONS)})),
      ADD CONSTRAINT chk_ccr_entry_mode CHECK (entry_mode IN ('FULL', 'QUICK')),
      ADD CONSTRAINT chk_ccr_title CHECK (length(btrim(title)) > 0),
      ADD CONSTRAINT chk_ccr_time CHECK (record_time IS NULL OR record_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
      ADD CONSTRAINT chk_ccr_head_count CHECK (head_count IS NULL OR head_count >= 1),
      ADD CONSTRAINT chk_ccr_data CHECK (jsonb_typeof(data) = 'object'),
      ADD CONSTRAINT chk_ccr_status CHECK (
        -- a quick entry (design "إدخال سريع") carries no status until one is set
        (entry_mode = 'QUICK' AND status IS NULL AND section IN ('treat', 'lab', 'appoint', 'remind')) OR
        (section = 'treat'   AND status IN ('ONGOING', 'COMPLETED', 'STOPPED')) OR
        (section = 'lab'     AND status IN ('PENDING', 'NORMAL', 'ABNORMAL', 'NEEDS_REVIEW')) OR
        (section = 'appoint' AND status IN ('SCHEDULED', 'COMPLETED', 'CANCELLED')) OR
        (section = 'remind'  AND status IN ('PENDING', 'DONE', 'CANCELLED')) OR
        (section NOT IN ('treat', 'lab', 'appoint', 'remind') AND status IS NULL)
      ),
      ADD CONSTRAINT chk_ccr_notes_private CHECK (section <> 'notes' OR shared = false),
      ADD CONSTRAINT chk_ccr_shared_at CHECK (shared = false OR shared_at IS NOT NULL),
      ADD CONSTRAINT chk_ccr_no_self_link CHECK (animal_record_id IS NULL OR animal_record_id <> id),
      ADD CONSTRAINT chk_ccr_attachment CHECK (
        (attachment_key IS NULL AND attachment_mime IS NULL AND attachment_size IS NULL) OR
        (attachment_key IS NOT NULL AND attachment_mime IN ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')
          AND attachment_size > 0)
      ),
      ADD CONSTRAINT chk_ccr_deleted CHECK (deleted_at IS NOT NULL OR deleted_by_user_id IS NULL)
  `);
  await knex.raw(`
    CREATE INDEX idx_ccr_client_section ON clinic_client_records
      (clinic_client_id, section, record_date DESC, created_at DESC) WHERE deleted_at IS NULL
  `);
  await knex.raw(`
    CREATE INDEX idx_ccr_org_section_status ON clinic_client_records
      (organization_id, section, status, record_date DESC) WHERE deleted_at IS NULL
  `);
  await knex.raw(
    'CREATE INDEX idx_ccr_animal ON clinic_client_records (animal_record_id) WHERE animal_record_id IS NOT NULL',
  );

  // --- client read markers ------------------------------------------------
  await knex.schema.createTable('clinic_client_section_reads', (t) => {
    t.uuid('clinic_client_id')
      .notNullable()
      .references('id')
      .inTable('clinic_clients')
      .onDelete('CASCADE');
    t.uuid('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.string('section', 16).notNullable();
    t.timestamp('last_read_at', { useTz: true }).notNullable();
    t.primary(['clinic_client_id', 'user_id', 'section']);
  });
  await knex.raw(`
    ALTER TABLE clinic_client_section_reads
      ADD CONSTRAINT chk_ccsr_section CHECK (section IN (${inList(SECTIONS)}))
  `);

  // --- permissions ---------------------------------------------------------
  for (const p of PERMISSIONS) {
    await knex('organization_permissions')
      .insert(p)
      .onConflict('key')
      .merge({ description: p.description, updated_at: knex.fn.now() });
  }
  for (const [roleKey, keys] of Object.entries(ROLE_GRANTS)) {
    const role = await knex('organization_roles').where({ key: roleKey }).first('id');
    if (!role) continue;
    const perms = await knex('organization_permissions').whereIn('key', keys).select('id');
    const rows = perms.map((p: { id: string }) => ({
      organization_role_id: role.id,
      organization_permission_id: p.id,
    }));
    if (rows.length > 0) {
      await knex('organization_role_permissions')
        .insert(rows)
        .onConflict(['organization_role_id', 'organization_permission_id'])
        .ignore();
    }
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
  await knex.schema.dropTableIfExists('clinic_client_section_reads');
  await knex.schema.dropTableIfExists('clinic_client_records');
  await knex.raw('ALTER TABLE clinic_clients DROP CONSTRAINT IF EXISTS uq_clinic_clients_id_org');
  await knex.schema.alterTable('clinic_clients', (t) => {
    t.dropColumn('shared_history_from');
    t.dropColumn('first_linked_at');
  });
}
