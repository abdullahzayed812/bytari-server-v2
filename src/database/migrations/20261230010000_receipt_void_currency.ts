import type { Knex } from 'knex';

/**
 * Receipt correction + receipt currency (Clinic V36 / Office V47 dashboards).
 *
 *   sales_receipts.currency     — the receipt's currency, snapshotted at issue
 *                                 from "إعدادات الوصل" (IQD / USD / NONE). Every
 *                                 receipt issued before this migration was in
 *                                 whole Iraqi dinars, so they all get IQD.
 *   sales_receipts.voided_*     — "حذف الوصل" never deletes: the receipt is
 *                                 VOIDED once (who / when / why), its stock is
 *                                 restored (movement kind SALE_VOID) and its
 *                                 outstanding debt is credited by a sourced
 *                                 ledger ADJUSTMENT (source SALE_VOID).
 *                                 `void_refund` = what was paid and is owed back.
 *   sales_receipts.replaces_receipt_id
 *                               — "تعديل الوصل" = void + reissue in one
 *                                 transaction: the corrected receipt points at
 *                                 the one it replaces (at most one, ever).
 *   org_receipt_settings.currency
 *                               — the organization's receipt currency.
 *
 * Receipts stay immutable: the trigger now lets exactly one change through —
 * the void columns going from NULL to their values, once (plus the existing
 * FK SET NULLs of a deleted author / voider).
 *
 * Permissions `sale.edit` / `sale.delete`: no role by default (owner override
 * or an explicit supervisor grant), like `client.account.reverse`.
 *
 * Rollback: refused while any receipt is voided, replaces another or is not in
 * IQD; otherwise restores the previous trigger and constraints.
 */
const CURRENCIES = ['IQD', 'USD', 'NONE'];
const MOVEMENT_KINDS = [
  'OPENING',
  'NEW_BATCH',
  'SALE',
  'SALE_RETURN',
  'CORRECTION',
  'PURCHASE',
  'PURCHASE_RETURN',
  'SALE_VOID',
];
const OLD_MOVEMENT_KINDS = MOVEMENT_KINDS.filter((k) => k !== 'SALE_VOID');

const PERMISSIONS = [
  {
    key: 'sale.edit',
    description:
      'Correct a sales receipt (the receipt is voided and a corrected one is issued; history is kept)',
  },
  {
    key: 'sale.delete',
    description: 'Delete (void) a sales receipt: stock is restored and its debt credited',
  },
];

const VOID_COLUMNS = [
  'voided_at',
  'voided_by_user_id',
  'voided_by_name',
  'void_reason',
  'void_credit',
  'void_refund',
  'void_ledger_entry_id',
];

const inList = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');

export async function up(knex: Knex): Promise<void> {
  // --- receipt currency setting -----------------------------------------------------
  await knex.schema.alterTable('org_receipt_settings', (t) => {
    t.string('currency', 4).notNullable().defaultTo('IQD');
  });
  await knex.raw(`
    ALTER TABLE org_receipt_settings
      ADD CONSTRAINT chk_receipt_currency CHECK (currency IN (${inList(CURRENCIES)}))
  `);

  // --- receipts: currency snapshot, void, replacement --------------------------------
  // ADD COLUMN (with a default) rewrites no row through the trigger.
  await knex.schema.alterTable('sales_receipts', (t) => {
    t.string('currency', 4).notNullable().defaultTo('IQD');
    t.timestamp('voided_at', { useTz: true }).nullable();
    t.uuid('voided_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.string('voided_by_name', 160).nullable();
    t.string('void_reason', 500).nullable();
    t.decimal('void_credit', 14, 0).nullable();
    t.decimal('void_refund', 14, 0).nullable();
    t.uuid('void_ledger_entry_id').nullable().references('id').inTable('client_account_entries');
    t.uuid('replaces_receipt_id').nullable();
    t.foreign(['replaces_receipt_id', 'organization_id'], 'fk_sales_receipts_replaces_same_org')
      .references(['id', 'organization_id'])
      .inTable('sales_receipts')
      .onDelete('RESTRICT');
  });
  await knex.raw(`
    ALTER TABLE sales_receipts
      ADD CONSTRAINT chk_sales_currency CHECK (currency IN (${inList(CURRENCIES)})),
      ADD CONSTRAINT chk_sales_void CHECK (
        (voided_at IS NULL AND voided_by_name IS NULL AND void_reason IS NULL
           AND void_credit IS NULL AND void_refund IS NULL AND void_ledger_entry_id IS NULL
           AND voided_by_user_id IS NULL)
        OR (voided_at IS NOT NULL AND voided_by_name IS NOT NULL
           AND length(btrim(void_reason)) > 0
           AND void_credit >= 0 AND void_refund >= 0
           AND (void_credit > 0) = (void_ledger_entry_id IS NOT NULL))
      ),
      ADD CONSTRAINT chk_sales_not_self_replace CHECK (replaces_receipt_id IS DISTINCT FROM id)
  `);
  await knex.raw(`
    CREATE UNIQUE INDEX uq_sales_receipts_replaces ON sales_receipts (replaces_receipt_id)
      WHERE replaces_receipt_id IS NOT NULL
  `);

  // Immutable, except: the void columns are set once (NULL → values), and the
  // author / voider FKs may go to NULL (ON DELETE SET NULL).
  const strip = ['created_by_user_id', ...VOID_COLUMNS].map((c) => ` - '${c}'`).join('');
  const voidValues = VOID_COLUMNS.filter((c) => c !== 'voided_by_user_id');
  const voidChanged = voidValues.map((c) => `NEW.${c} IS DISTINCT FROM OLD.${c}`).join(' OR ');
  await knex.raw(`
    CREATE OR REPLACE FUNCTION sales_receipts_immutable() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'sales_receipts rows are immutable' USING ERRCODE = 'restrict_violation';
      END IF;
      IF (to_jsonb(NEW)${strip}) IS DISTINCT FROM (to_jsonb(OLD)${strip})
         OR (NEW.created_by_user_id IS NOT NULL
             AND NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id) THEN
        RAISE EXCEPTION 'sales_receipts rows are immutable' USING ERRCODE = 'restrict_violation';
      END IF;
      -- A receipt is voided at most once; its void record never changes after.
      IF OLD.voided_at IS NOT NULL AND (
           ${voidChanged}
           OR (NEW.voided_by_user_id IS NOT NULL
               AND NEW.voided_by_user_id IS DISTINCT FROM OLD.voided_by_user_id)) THEN
        RAISE EXCEPTION 'sales_receipts void records are immutable' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END;
    $$;
  `);

  // --- ledger + stock: the void's own source / movement kind --------------------------
  await knex.raw('ALTER TABLE client_account_entries DROP CONSTRAINT chk_cae_source');
  await knex.raw(`
    ALTER TABLE client_account_entries
      ADD CONSTRAINT chk_cae_source CHECK (
        (source_type IS NULL AND source_id IS NULL)
        OR (source_type IN ('SALE', 'SALE_RETURN', 'SALE_VOID') AND source_id IS NOT NULL)
      )
  `);
  await knex.raw('ALTER TABLE inventory_movements DROP CONSTRAINT chk_inv_mov_kind');
  await knex.raw(`
    ALTER TABLE inventory_movements
      ADD CONSTRAINT chk_inv_mov_kind CHECK (kind IN (${inList(MOVEMENT_KINDS)}))
  `);

  // --- permissions (no role grants) --------------------------------------------------
  for (const p of PERMISSIONS) {
    await knex('organization_permissions')
      .insert(p)
      .onConflict('key')
      .merge({ description: p.description, updated_at: knex.fn.now() });
  }
}

export async function down(knex: Knex): Promise<void> {
  const used = await knex('sales_receipts')
    .whereNotNull('voided_at')
    .orWhereNotNull('replaces_receipt_id')
    .orWhereNot('currency', 'IQD')
    .first('id');
  const voidMoves = await knex('inventory_movements').where({ kind: 'SALE_VOID' }).first('id');
  const voidEntries = await knex('client_account_entries')
    .where({ source_type: 'SALE_VOID' })
    .first('id');
  if (used || voidMoves || voidEntries) {
    throw new Error(
      'Refusing to roll back 20261230010000: voided / reissued / non-IQD receipts exist',
    );
  }

  await knex('organization_permissions')
    .whereIn(
      'key',
      PERMISSIONS.map((p) => p.key),
    )
    .del();

  await knex.raw('ALTER TABLE inventory_movements DROP CONSTRAINT chk_inv_mov_kind');
  await knex.raw(`
    ALTER TABLE inventory_movements
      ADD CONSTRAINT chk_inv_mov_kind CHECK (kind IN (${inList(OLD_MOVEMENT_KINDS)}))
  `);
  await knex.raw('ALTER TABLE client_account_entries DROP CONSTRAINT chk_cae_source');
  await knex.raw(`
    ALTER TABLE client_account_entries
      ADD CONSTRAINT chk_cae_source CHECK (
        (source_type IS NULL AND source_id IS NULL)
        OR (source_type IN ('SALE', 'SALE_RETURN') AND source_id IS NOT NULL)
      )
  `);

  // Restore the original trigger body (created_by_user_id may only go to NULL).
  await knex.raw(`
    CREATE OR REPLACE FUNCTION sales_receipts_immutable() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'sales_receipts rows are immutable' USING ERRCODE = 'restrict_violation';
      END IF;
      IF (to_jsonb(NEW) - 'created_by_user_id') IS DISTINCT FROM (to_jsonb(OLD) - 'created_by_user_id')
         OR (NEW.created_by_user_id IS NOT NULL AND NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id) THEN
        RAISE EXCEPTION 'sales_receipts rows are immutable' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END;
    $$;
  `);

  await knex.raw('DROP INDEX IF EXISTS uq_sales_receipts_replaces');
  await knex.raw(`
    ALTER TABLE sales_receipts
      DROP CONSTRAINT IF EXISTS chk_sales_not_self_replace,
      DROP CONSTRAINT IF EXISTS chk_sales_void,
      DROP CONSTRAINT IF EXISTS chk_sales_currency
  `);
  await knex.schema.alterTable('sales_receipts', (t) => {
    t.dropForeign(
      ['replaces_receipt_id', 'organization_id'],
      'fk_sales_receipts_replaces_same_org',
    );
    t.dropColumn('replaces_receipt_id');
    t.dropColumn('void_ledger_entry_id');
    t.dropColumn('void_refund');
    t.dropColumn('void_credit');
    t.dropColumn('void_reason');
    t.dropColumn('voided_by_name');
    t.dropColumn('voided_by_user_id');
    t.dropColumn('voided_at');
    t.dropColumn('currency');
  });
  await knex.raw('ALTER TABLE org_receipt_settings DROP CONSTRAINT IF EXISTS chk_receipt_currency');
  await knex.schema.alterTable('org_receipt_settings', (t) => {
    t.dropColumn('currency');
  });
}
