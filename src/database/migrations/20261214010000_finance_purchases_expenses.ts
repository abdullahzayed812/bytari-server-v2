import type { Knex } from 'knex';

/**
 * Finance slice B — Clinic Dashboard V36 / Veterinary Office Dashboard V47:
 * "المشتريات" · "الموردون" · "المصاريف" · "التقارير" · "التنبيهات".
 *
 *   suppliers                  — the organization's suppliers ("مورد جديد"):
 *                                name + phone + notes; archived, never deleted.
 *   supplier_account_entries   — the SUPPLIER ledger, separate from the client
 *                                ledger ("يجب فصل دين المورد عن دين الزبون").
 *                                Append-only: PURCHASE (the unpaid part of a
 *                                purchase, owed to the supplier), PAYMENT ("تسديد
 *                                للمورد") and RETURN (a purchase return lowering
 *                                that debt). Balance = PURCHASE − PAYMENT − RETURN.
 *   purchase_invoices(+_lines) — "شراء جديد": a supplier, date, lines (item,
 *                                batch no., expiry, quantity, unit cost), paid
 *                                / partial / credit + due date. Stock goes into
 *                                the batch (an existing batch number of the
 *                                item, or a new batch) in the same transaction,
 *                                and the item's purchase price becomes the
 *                                weighted average cost.
 *   purchase_returns(+_lines)  — "إرجاع مواد للمورد": quantities ≤ what is still
 *                                returnable and still in that batch; the value
 *                                lowers the supplier debt first (RETURN entry),
 *                                the rest is a cash refund from the supplier.
 *   org_expenses               — "المصاريف": date, category, description,
 *                                amount. Removal is a soft delete (kept for audit,
 *                                excluded from totals and reports).
 *   inventory_movements        — two more kinds (PURCHASE, PURCHASE_RETURN) and
 *                                their document references.
 *
 * Every money column is whole Iraqi dinars (numeric(14,0)). Purchases, their
 * lines, returns and supplier entries are immutable (trigger) — only the FK
 * SET NULLs of a deleted item / batch / author are let through.
 *
 * Permissions: purchases, suppliers, expenses and reports all carry the cost /
 * profit picture, so no role gets them by default — the owner (override) or
 * an explicit supervisor grant.
 *
 * Rollback: refused while any purchase, supplier entry or expense exists.
 */
const OLD_MOVEMENT_KINDS = ['OPENING', 'NEW_BATCH', 'SALE', 'SALE_RETURN', 'CORRECTION'];
const MOVEMENT_KINDS = [...OLD_MOVEMENT_KINDS, 'PURCHASE', 'PURCHASE_RETURN'];
const SUPPLIER_ENTRY_TYPES = ['PURCHASE', 'PAYMENT', 'RETURN'];
const EXPENSE_CATEGORIES = [
  'RENT',
  'SALARIES',
  'UTILITIES',
  'TRANSPORT',
  'MAINTENANCE',
  'SUPPLIES',
  'MARKETING',
  'GOVERNMENT_FEES',
  'OTHER',
];

const PERMISSIONS = [
  { key: 'supplier.read', description: 'View suppliers, their purchases and what is owed to them' },
  { key: 'supplier.manage', description: 'Add, edit, archive and restore suppliers' },
  { key: 'supplier.payment', description: 'Record a payment to a supplier' },
  { key: 'purchase.read', description: 'View purchase invoices and purchase returns' },
  { key: 'purchase.create', description: 'Record a purchase from a supplier (adds stock)' },
  { key: 'purchase.return', description: 'Return purchased items to the supplier' },
  { key: 'expense.read', description: 'View the organization’s expenses' },
  { key: 'expense.manage', description: 'Record and remove expenses' },
  { key: 'finance.report.read', description: 'View sales, cost, expense and profit reports' },
];

const inList = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');

/** Immutable rows; `nullable` columns may only go to NULL (their FK's ON DELETE SET NULL). */
function immutableTrigger(table: string, nullable: string[]): string {
  const strip = nullable.map((c) => ` - '${c}'`).join('');
  const nullOnly = nullable
    .map((c) => `(NEW.${c} IS NOT NULL AND NEW.${c} IS DISTINCT FROM OLD.${c})`)
    .join(' OR ');
  return `
    CREATE OR REPLACE FUNCTION ${table}_immutable() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION '${table} rows are immutable' USING ERRCODE = 'restrict_violation';
      END IF;
      IF (to_jsonb(NEW)${strip}) IS DISTINCT FROM (to_jsonb(OLD)${strip})
         ${nullOnly ? `OR ${nullOnly}` : ''} THEN
        RAISE EXCEPTION '${table} rows are immutable' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER trg_${table}_immutable BEFORE UPDATE OR DELETE ON ${table}
      FOR EACH ROW EXECUTE FUNCTION ${table}_immutable();
  `;
}

const orgFk = (t: Knex.CreateTableBuilder): void => {
  t.uuid('organization_id')
    .notNullable()
    .references('id')
    .inTable('organizations')
    .onDelete('RESTRICT');
};
const author = (t: Knex.CreateTableBuilder): void => {
  t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
  t.string('created_by_name', 160).notNullable();
};

export async function up(knex: Knex): Promise<void> {
  // --- suppliers ------------------------------------------------------------------
  await knex.schema.createTable('suppliers', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    orgFk(t);
    t.string('name', 160).notNullable();
    t.string('phone', 40).nullable();
    t.string('notes', 1000).nullable();
    t.timestamp('archived_at', { useTz: true }).nullable();
    author(t);
    t.timestamps(true, true);
    t.unique(['id', 'organization_id'], { indexName: 'uq_suppliers_id_org' });
  });
  await knex.raw(`
    ALTER TABLE suppliers ADD CONSTRAINT chk_supplier_name CHECK (length(btrim(name)) > 0)
  `);
  await knex.raw('CREATE INDEX idx_suppliers_org_name ON suppliers (organization_id, lower(name))');

  // --- purchases --------------------------------------------------------------------
  await knex.schema.createTable('purchase_invoices', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    orgFk(t);
    t.integer('purchase_no').notNullable();
    t.uuid('supplier_id').notNullable();
    /** Supplier name at purchase time. */
    t.string('supplier_name', 160).notNullable();
    t.date('purchase_date').notNullable();
    t.decimal('total', 14, 0).notNullable();
    t.decimal('paid_amount', 14, 0).notNullable();
    t.decimal('debt_amount', 14, 0).notNullable();
    t.date('due_date').nullable();
    /** The supplier's own invoice number, if any. */
    t.string('supplier_invoice_no', 64).nullable();
    t.string('note', 500).nullable();
    t.uuid('request_id').notNullable();
    author(t);
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.foreign(['supplier_id', 'organization_id'], 'fk_purchases_supplier_same_org')
      .references(['id', 'organization_id'])
      .inTable('suppliers');
    t.unique(['organization_id', 'purchase_no'], { indexName: 'uq_purchases_no' });
    t.unique(['organization_id', 'request_id'], { indexName: 'uq_purchases_request' });
    t.unique(['id', 'organization_id'], { indexName: 'uq_purchases_id_org' });
  });
  await knex.raw(`
    ALTER TABLE purchase_invoices
      ADD CONSTRAINT chk_purchase_amounts CHECK (
        total > 0 AND paid_amount >= 0 AND paid_amount <= total AND debt_amount = total - paid_amount
      ),
      ADD CONSTRAINT chk_purchase_due CHECK (
        due_date IS NULL OR (debt_amount > 0 AND due_date >= purchase_date)
      )
  `);
  await knex.raw(
    'CREATE INDEX idx_purchases_org_date ON purchase_invoices (organization_id, purchase_date DESC, purchase_no DESC)',
  );
  await knex.raw(
    'CREATE INDEX idx_purchases_supplier ON purchase_invoices (supplier_id, purchase_date DESC)',
  );
  await knex.raw(immutableTrigger('purchase_invoices', ['created_by_user_id']));

  await knex.schema.createTable('purchase_lines', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('purchase_id').notNullable().references('id').inTable('purchase_invoices');
    t.uuid('organization_id').notNullable();
    t.integer('line_no').notNullable();
    t.uuid('item_id').nullable().references('id').inTable('inventory_items').onDelete('SET NULL');
    t.uuid('batch_id')
      .nullable()
      .references('id')
      .inTable('inventory_batches')
      .onDelete('SET NULL');
    t.string('name', 160).notNullable();
    t.string('unit', 40).nullable();
    t.string('batch_no', 64).nullable();
    t.date('expiry_date').nullable();
    t.integer('quantity').notNullable();
    t.decimal('unit_cost', 14, 0).notNullable();
    t.decimal('line_total', 14, 0).notNullable();
    t.unique(['purchase_id', 'line_no'], { indexName: 'uq_purchase_lines_no' });
  });
  await knex.raw(`
    ALTER TABLE purchase_lines
      ADD CONSTRAINT chk_purchase_line CHECK (
        quantity > 0 AND unit_cost >= 0 AND line_total = unit_cost * quantity
      )
  `);
  await knex.raw(
    'CREATE INDEX idx_purchase_lines_item ON purchase_lines (item_id) WHERE item_id IS NOT NULL',
  );
  await knex.raw(immutableTrigger('purchase_lines', ['item_id', 'batch_id']));

  // --- purchase returns -----------------------------------------------------------------
  await knex.schema.createTable('purchase_returns', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id').notNullable();
    t.integer('return_no').notNullable();
    t.uuid('purchase_id').notNullable();
    t.uuid('supplier_id').notNullable();
    t.date('return_date').notNullable();
    t.string('reason', 300).notNullable();
    t.decimal('total', 14, 0).notNullable();
    /** The part that lowered what is owed to the supplier (RETURN entry). */
    t.decimal('debt_credit', 14, 0).notNullable();
    /** The part the supplier paid back in cash. */
    t.decimal('refund_amount', 14, 0).notNullable();
    t.uuid('request_id').notNullable();
    author(t);
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.foreign(['purchase_id', 'organization_id'], 'fk_purchase_returns_purchase_same_org')
      .references(['id', 'organization_id'])
      .inTable('purchase_invoices');
    t.unique(['organization_id', 'return_no'], { indexName: 'uq_purchase_returns_no' });
    t.unique(['organization_id', 'request_id'], { indexName: 'uq_purchase_returns_request' });
  });
  await knex.raw(`
    ALTER TABLE purchase_returns
      ADD CONSTRAINT chk_purchase_return_amounts CHECK (
        total > 0 AND debt_credit >= 0 AND refund_amount >= 0 AND total = debt_credit + refund_amount
      ),
      ADD CONSTRAINT chk_purchase_return_reason CHECK (length(btrim(reason)) > 0)
  `);
  await knex.raw(
    'CREATE INDEX idx_purchase_returns_org ON purchase_returns (organization_id, return_date DESC, return_no DESC)',
  );
  await knex.raw('CREATE INDEX idx_purchase_returns_purchase ON purchase_returns (purchase_id)');
  await knex.raw(immutableTrigger('purchase_returns', ['created_by_user_id']));

  await knex.schema.createTable('purchase_return_lines', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('return_id').notNullable().references('id').inTable('purchase_returns');
    t.uuid('purchase_line_id').notNullable().references('id').inTable('purchase_lines');
    t.integer('quantity').notNullable();
    t.decimal('amount', 14, 0).notNullable();
    t.unique(['return_id', 'purchase_line_id'], { indexName: 'uq_purchase_return_lines' });
  });
  await knex.raw(`
    ALTER TABLE purchase_return_lines
      ADD CONSTRAINT chk_purchase_return_line CHECK (quantity > 0 AND amount >= 0)
  `);
  await knex.raw(
    'CREATE INDEX idx_purchase_return_lines_line ON purchase_return_lines (purchase_line_id)',
  );
  await knex.raw(immutableTrigger('purchase_return_lines', []));

  // --- supplier ledger -------------------------------------------------------------------
  await knex.schema.createTable('supplier_account_entries', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id').notNullable();
    t.uuid('supplier_id').notNullable();
    t.string('type', 12).notNullable();
    t.decimal('amount', 14, 0).notNullable();
    t.date('entry_date').notNullable();
    t.string('description', 300).nullable();
    t.string('note', 500).nullable();
    t.uuid('purchase_id').nullable();
    t.uuid('purchase_return_id').nullable().references('id').inTable('purchase_returns');
    t.uuid('request_id').notNullable();
    author(t);
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.foreign(['supplier_id', 'organization_id'], 'fk_supplier_entries_supplier_same_org')
      .references(['id', 'organization_id'])
      .inTable('suppliers');
    t.foreign(['purchase_id', 'organization_id'], 'fk_supplier_entries_purchase_same_org')
      .references(['id', 'organization_id'])
      .inTable('purchase_invoices');
    t.unique(['organization_id', 'request_id'], { indexName: 'uq_supplier_entries_request' });
  });
  await knex.raw(`
    ALTER TABLE supplier_account_entries
      ADD CONSTRAINT chk_supplier_entry_type CHECK (type IN (${inList(SUPPLIER_ENTRY_TYPES)})),
      ADD CONSTRAINT chk_supplier_entry_amount CHECK (amount > 0),
      ADD CONSTRAINT chk_supplier_entry_source CHECK (
        (type = 'PURCHASE' AND purchase_id IS NOT NULL AND purchase_return_id IS NULL)
        OR (type = 'RETURN' AND purchase_return_id IS NOT NULL)
        OR (type = 'PAYMENT' AND purchase_id IS NULL AND purchase_return_id IS NULL)
      )
  `);
  await knex.raw(
    'CREATE INDEX idx_supplier_entries_supplier ON supplier_account_entries (supplier_id, entry_date DESC, created_at DESC)',
  );
  await knex.raw(immutableTrigger('supplier_account_entries', ['created_by_user_id']));

  // --- expenses ---------------------------------------------------------------------------
  await knex.schema.createTable('org_expenses', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    orgFk(t);
    t.date('expense_date').notNullable();
    t.string('category', 20).notNullable();
    t.string('description', 200).notNullable();
    t.decimal('amount', 14, 0).notNullable();
    t.string('note', 500).nullable();
    t.uuid('request_id').notNullable();
    author(t);
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('deleted_at', { useTz: true }).nullable();
    t.uuid('deleted_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.unique(['organization_id', 'request_id'], { indexName: 'uq_org_expenses_request' });
  });
  await knex.raw(`
    ALTER TABLE org_expenses
      ADD CONSTRAINT chk_expense_category CHECK (category IN (${inList(EXPENSE_CATEGORIES)})),
      ADD CONSTRAINT chk_expense_amount CHECK (amount > 0),
      ADD CONSTRAINT chk_expense_description CHECK (length(btrim(description)) > 0)
  `);
  await knex.raw(
    'CREATE INDEX idx_org_expenses_org_date ON org_expenses (organization_id, expense_date DESC) WHERE deleted_at IS NULL',
  );

  // --- movements: purchase kinds + references ----------------------------------------------
  await knex.raw('ALTER TABLE inventory_movements DROP CONSTRAINT chk_inv_mov_kind');
  await knex.raw(`
    ALTER TABLE inventory_movements
      ADD CONSTRAINT chk_inv_mov_kind CHECK (kind IN (${inList(MOVEMENT_KINDS)}))
  `);
  await knex.schema.alterTable('inventory_movements', (t) => {
    t.uuid('purchase_id').nullable();
    t.uuid('purchase_return_id').nullable();
  });

  // --- permissions (no role grants: owner override or explicit grant) -----------------------
  for (const p of PERMISSIONS) {
    await knex('organization_permissions')
      .insert(p)
      .onConflict('key')
      .merge({ description: p.description, updated_at: knex.fn.now() });
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const table of ['purchase_invoices', 'supplier_account_entries', 'org_expenses']) {
    const rows = (await knex(table).count<{ count: string }[]>('* as count')) as Array<{
      count: string;
    }>;
    if (Number(rows[0]?.count ?? 0) > 0) {
      throw new Error(`Cannot roll back finance slice B: ${table} has rows`);
    }
  }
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
  const purchaseMovements = (await knex('inventory_movements')
    .whereIn('kind', ['PURCHASE', 'PURCHASE_RETURN'])
    .count<{ count: string }[]>('* as count')) as Array<{ count: string }>;
  if (Number(purchaseMovements[0]?.count ?? 0) > 0) {
    throw new Error('Cannot roll back finance slice B: purchase stock movements exist');
  }
  await knex.schema.alterTable('inventory_movements', (t) => {
    t.dropColumn('purchase_id');
    t.dropColumn('purchase_return_id');
  });
  await knex.raw('ALTER TABLE inventory_movements DROP CONSTRAINT chk_inv_mov_kind');
  await knex.raw(`
    ALTER TABLE inventory_movements
      ADD CONSTRAINT chk_inv_mov_kind CHECK (kind IN (${inList(OLD_MOVEMENT_KINDS)}))
  `);
  for (const table of [
    'supplier_account_entries',
    'purchase_return_lines',
    'purchase_returns',
    'purchase_lines',
    'purchase_invoices',
  ]) {
    await knex.raw(`DROP TRIGGER IF EXISTS trg_${table}_immutable ON ${table}`);
    await knex.raw(`DROP FUNCTION IF EXISTS ${table}_immutable()`);
  }
  await knex.schema.dropTableIfExists('org_expenses');
  await knex.schema.dropTableIfExists('supplier_account_entries');
  await knex.schema.dropTableIfExists('purchase_return_lines');
  await knex.schema.dropTableIfExists('purchase_returns');
  await knex.schema.dropTableIfExists('purchase_lines');
  await knex.schema.dropTableIfExists('purchase_invoices');
  await knex.schema.dropTableIfExists('suppliers');
}
