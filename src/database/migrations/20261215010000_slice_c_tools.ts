import type { Knex } from 'knex';

/**
 * Slice C — Clinic Dashboard V36 / Veterinary Office Dashboard V47 tools:
 *
 *   inventory_items (+3 cols)  — the item's "المعلومات الدوائية والجرعات":
 *                                a numeric concentration + its unit (needed to
 *                                turn mg/kg into ml) and the dose regimens
 *                                (`dose_rules`, a validated JSON array). The
 *                                existing active ingredient / company columns
 *                                are the design's "المادة الفعالة / الشركة".
 *   dose_calculations          — "حفظ الحساب في السجل": an immutable snapshot of
 *                                one calculation (item, batch, regimen, inputs,
 *                                result). Calculating never touches stock.
 *   org_receipt_settings       — "إعدادات الوصل": a template + 4 colours and an
 *                                optional receipt logo (else the org logo).
 *   office_customer_entries    — V47 customer "المواعيد والتذكيرات" (DATE) and
 *                                "الملاحظات" (NOTE); soft-deleted.
 *   audit_logs                 — an expression index for the organization's
 *                                "سجل النشاط" (`metadata->>'organizationId'`).
 *
 * Permissions (owner-only by default, like slice B): `org.activity.read`,
 * `receipt.settings.manage`.
 *
 * Rollback: refused while any dose calculation, receipt setting or customer
 * entry exists.
 */
const CONC_UNITS = ['mg/ml', 'mg/g', 'mg/tablet', 'IU/ml', 'IU/g', 'IU/tablet'];
const RECEIPT_TEMPLATES = ['DEFAULT', 'CLASSIC', 'MINT', 'ROSE', 'GOLD', 'CUSTOM'];

const PERMISSIONS = [
  {
    key: 'org.activity.read',
    description: 'View the organization’s staff activity log',
  },
  {
    key: 'receipt.settings.manage',
    description: 'Change the receipt template, colours and logo',
  },
];

const inList = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');
const HEX = (c: string): string => `${c} ~ '^#[0-9a-fA-F]{6}$'`;

export async function up(knex: Knex): Promise<void> {
  // --- item dose profile ------------------------------------------------------------
  await knex.schema.alterTable('inventory_items', (t) => {
    t.decimal('dose_concentration', 14, 4).nullable();
    t.string('dose_conc_unit', 16).nullable();
    t.jsonb('dose_rules').notNullable().defaultTo(knex.raw(`'[]'::jsonb`));
  });
  await knex.raw(`
    ALTER TABLE inventory_items
      ADD CONSTRAINT chk_inv_item_dose_conc CHECK (dose_concentration IS NULL OR dose_concentration > 0),
      ADD CONSTRAINT chk_inv_item_dose_conc_unit CHECK (dose_conc_unit IS NULL OR dose_conc_unit IN (${inList(CONC_UNITS)})),
      ADD CONSTRAINT chk_inv_item_dose_rules CHECK (jsonb_typeof(dose_rules) = 'array' AND jsonb_array_length(dose_rules) <= 20)
  `);

  // --- dose calculations ------------------------------------------------------------
  await knex.schema.createTable('dose_calculations', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
    t.uuid('item_id').nullable().references('id').inTable('inventory_items').onDelete('SET NULL');
    t.uuid('batch_id')
      .nullable()
      .references('id')
      .inTable('inventory_batches')
      .onDelete('SET NULL');
    t.string('item_name', 160).notNullable();
    t.string('batch_no', 80).nullable();
    t.date('expiry_date').nullable();
    t.string('mode', 12).notNullable();
    t.string('species', 24).notNullable();
    t.jsonb('rule').notNullable();
    t.decimal('concentration', 14, 4).nullable();
    t.string('conc_unit', 16).nullable();
    t.jsonb('inputs').notNullable();
    t.jsonb('result').notNullable();
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.string('created_by_name', 160).notNullable();
    t.uuid('client_request_id').nullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index(['organization_id', 'created_at'], 'idx_dose_calc_org_created');
    t.unique(['organization_id', 'client_request_id'], { indexName: 'uq_dose_calc_request' });
  });
  await knex.raw(`
    ALTER TABLE dose_calculations
      ADD CONSTRAINT chk_dose_calc_mode CHECK (mode IN ('INDIVIDUAL', 'GROUP'));
    CREATE OR REPLACE FUNCTION dose_calculations_immutable() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        -- Only the admin's permanent organization purge (one transaction,
        -- SET LOCAL bytari.org_purge = 'on') may remove the history.
        IF current_setting('bytari.org_purge', true) = 'on' THEN
          RETURN OLD;
        END IF;
        RAISE EXCEPTION 'dose_calculations rows are immutable' USING ERRCODE = 'restrict_violation';
      END IF;
      IF (to_jsonb(NEW) - 'item_id' - 'batch_id' - 'created_by_user_id')
           IS DISTINCT FROM (to_jsonb(OLD) - 'item_id' - 'batch_id' - 'created_by_user_id')
         OR (NEW.item_id IS NOT NULL AND NEW.item_id IS DISTINCT FROM OLD.item_id)
         OR (NEW.batch_id IS NOT NULL AND NEW.batch_id IS DISTINCT FROM OLD.batch_id)
         OR (NEW.created_by_user_id IS NOT NULL AND NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id) THEN
        RAISE EXCEPTION 'dose_calculations rows are immutable' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER trg_dose_calculations_immutable BEFORE UPDATE OR DELETE ON dose_calculations
      FOR EACH ROW EXECUTE FUNCTION dose_calculations_immutable();
  `);

  // --- receipt settings -------------------------------------------------------------
  await knex.schema.createTable('org_receipt_settings', (t) => {
    t.uuid('organization_id')
      .primary()
      .references('id')
      .inTable('organizations')
      .onDelete('CASCADE');
    t.string('template', 12).notNullable().defaultTo('DEFAULT');
    t.string('line_color', 7).notNullable();
    t.string('secondary_color', 7).notNullable();
    t.string('soft_color', 7).notNullable();
    t.string('bg_color', 7).notNullable();
    t.text('logo_key').nullable();
    t.uuid('updated_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw(`
    ALTER TABLE org_receipt_settings
      ADD CONSTRAINT chk_receipt_template CHECK (template IN (${inList(RECEIPT_TEMPLATES)})),
      ADD CONSTRAINT chk_receipt_colors CHECK (${HEX('line_color')} AND ${HEX('secondary_color')} AND ${HEX('soft_color')} AND ${HEX('bg_color')})
  `);

  // --- office customer dates / notes ------------------------------------------------
  await knex.schema.createTable('office_customer_entries', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
    t.uuid('client_id')
      .notNullable()
      .references('id')
      .inTable('clinic_clients')
      .onDelete('RESTRICT');
    t.string('kind', 8).notNullable();
    t.boolean('quick').notNullable().defaultTo(false);
    t.string('title', 200).notNullable();
    t.string('details', 2000).nullable();
    t.date('entry_date').notNullable();
    t.string('entry_time', 5).nullable();
    t.date('reminder_date').nullable();
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.string('created_by_name', 160).notNullable();
    t.timestamp('deleted_at', { useTz: true }).nullable();
    t.uuid('deleted_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.timestamps(true, true);
    t.index(['organization_id', 'client_id', 'kind'], 'idx_office_entries_client');
    t.index(['organization_id', 'kind', 'entry_date'], 'idx_office_entries_date');
  });
  await knex.raw(`
    ALTER TABLE office_customer_entries
      ADD CONSTRAINT chk_office_entry_kind CHECK (kind IN ('DATE', 'NOTE')),
      ADD CONSTRAINT chk_office_entry_time CHECK (entry_time IS NULL OR entry_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
      ADD CONSTRAINT chk_office_entry_reminder CHECK (kind <> 'DATE' OR reminder_date IS NULL OR reminder_date <= entry_date)
  `);

  // --- organization activity log ----------------------------------------------------
  await knex.raw(`
    CREATE INDEX IF NOT EXISTS idx_audit_logs_org_created
      ON audit_logs ((metadata->>'organizationId'), created_at DESC)
  `);

  // --- permissions (no role grants: owner / explicit grant only) ---------------------
  for (const p of PERMISSIONS) {
    await knex('organization_permissions')
      .insert(p)
      .onConflict('key')
      .merge({ description: p.description, updated_at: knex.fn.now() });
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const table of ['dose_calculations', 'org_receipt_settings', 'office_customer_entries']) {
    const row = (await knex(table).count<{ count: string }>({ count: '*' }).first()) as
      { count: string } | undefined;
    if (Number(row?.count ?? 0) > 0) {
      throw new Error(`Refusing to roll back slice C: ${table} holds rows`);
    }
  }
  await knex.raw('DROP INDEX IF EXISTS idx_audit_logs_org_created');
  await knex.schema.dropTable('office_customer_entries');
  await knex.schema.dropTable('org_receipt_settings');
  await knex.raw('DROP TRIGGER IF EXISTS trg_dose_calculations_immutable ON dose_calculations');
  await knex.schema.dropTable('dose_calculations');
  await knex.raw('DROP FUNCTION IF EXISTS dose_calculations_immutable()');
  await knex.raw(`
    ALTER TABLE inventory_items
      DROP CONSTRAINT IF EXISTS chk_inv_item_dose_rules,
      DROP CONSTRAINT IF EXISTS chk_inv_item_dose_conc_unit,
      DROP CONSTRAINT IF EXISTS chk_inv_item_dose_conc
  `);
  await knex.schema.alterTable('inventory_items', (t) => {
    t.dropColumn('dose_rules');
    t.dropColumn('dose_conc_unit');
    t.dropColumn('dose_concentration');
  });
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
}
