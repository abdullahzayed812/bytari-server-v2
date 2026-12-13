import type { Knex } from 'knex';

/**
 * Inventory, sales receipts & returns — Clinic Dashboard V36 / Veterinary
 * Office Dashboard V47 ("إضافة مادة" · "المواد والمخزون" · "بيع جديد" ·
 * "الوصولات" / "المبيعات" · "المرتجعات"), slice A of the finance modules.
 *
 *   inventory_items        — the organization's PRIVATE stock items (separate
 *                            from the public store catalogue "المنتجات
 *                            المعروضة"). `item_type` is the design's required
 *                            "نوع المادة"; the pharmaceutical fields are optional.
 *                            `purchase_price` is management-only (never in a
 *                            receipt, never to a client).
 *   inventory_batches      — "التشغيلات": one row per batch number (+ expiry) of
 *                            an item, holding its on-hand quantity (whole units,
 *                            the design's `step=1`). A new batch never touches
 *                            the quantity or dates of another.
 *   inventory_movements    — append-only stock journal (opening, new batch,
 *                            sale, sale return, correction) with name / batch
 *                            snapshots, so a permanently deleted item keeps its
 *                            history.
 *   org_document_counters  — per-organization receipt / return numbers
 *                            ("وصل #12"), allocated under a row lock.
 *   sales_receipts         — a receipt ("الوصل"): cash / partial / credit. The
 *                            unpaid rest is ONE ledger CHARGE on the client's
 *                            account (`client_account_entries`, source SALE), in
 *                            the same transaction. No anonymous debt: a receipt
 *                            with a debt must name a client.
 *   sales_receipt_lines    — the lines with every value snapshotted (name, unit,
 *                            type, batch, expiry, price, private cost). A manual
 *                            line ("إدخال يدوي") has no item and moves no stock.
 *   sales_returns(+_lines) — "المرتجعات": quantities ≤ what is still returnable,
 *                            optional restock of valid stock; the part that
 *                            lowers the debt is a ledger ADJUSTMENT (source
 *                            SALE_RETURN), the rest is a cash refund.
 *   client_account_entries.source_type/source_id
 *                          — marks ledger entries owned by a receipt / return;
 *                            the generic "reverse" refuses them (use a return).
 *   clinic_client_records.source_receipt_line_id (+ quantities)
 *                          — the clinic's automatic dispensing record ("تم الصرف
 *                            — الإعطاء غير مؤكد"): one per receipt line sold to a
 *                            breeder / field (vaccine → vacc, medicines → treat).
 *
 * Receipts, their lines, returns and movements are immutable (trigger); only
 * the FK SET NULLs of a deleted item / batch / author are let through.
 *
 * Rollback: refused while any receipt exists; otherwise drops everything here.
 */
const ITEM_TYPES = [
  'VET_DRUG',
  'VACCINE',
  'THERAPEUTIC_DOSE',
  'VITAMINS',
  'SUPPLEMENT',
  'ANTIPARASITIC',
  'DISINFECTANT',
  'VET_SUPPLIES',
  'FEED',
  'OTHER',
];
const MOVEMENT_KINDS = ['OPENING', 'NEW_BATCH', 'SALE', 'SALE_RETURN', 'CORRECTION'];

const PERMISSIONS = [
  { key: 'inventory.item.read', description: 'View the organization’s private stock items' },
  {
    key: 'inventory.item.manage',
    description: 'Add and edit stock items, add batches, archive and restore items',
  },
  {
    key: 'inventory.item.delete',
    description: 'Permanently delete an archived stock item (receipts and history are kept)',
  },
  {
    key: 'inventory.cost.read',
    description: 'See and set purchase prices (cost) of stock items',
  },
  { key: 'inventory.stock.adjust', description: 'Correct the on-hand quantity of a batch' },
  { key: 'sale.read', description: 'View sales receipts and returns' },
  { key: 'sale.create', description: 'Issue a sales receipt (cash, partial or on credit)' },
  { key: 'sale.return', description: 'Record a return against a sales receipt' },
];
/** Owner: everything (override). Vets / staff sell, return and keep stock, but see no cost. */
const ROLE_GRANTS: Record<string, string[]> = {
  VETERINARIAN: [
    'inventory.item.read',
    'inventory.item.manage',
    'sale.read',
    'sale.create',
    'sale.return',
  ],
  STAFF: [
    'inventory.item.read',
    'inventory.item.manage',
    'sale.read',
    'sale.create',
    'sale.return',
  ],
};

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

export async function up(knex: Knex): Promise<void> {
  // --- items ------------------------------------------------------------------
  await knex.schema.createTable('inventory_items', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
    t.string('name', 160).notNullable();
    t.string('item_type', 20).notNullable();
    t.string('unit', 40).notNullable();
    t.string('barcode', 64).nullable();
    t.decimal('sale_price', 14, 0).notNullable().defaultTo(0);
    t.decimal('purchase_price', 14, 0).nullable();
    t.integer('low_stock_threshold').nullable();
    t.string('active_ingredient', 160).nullable();
    t.string('company', 160).nullable();
    t.string('concentration', 80).nullable();
    t.string('package_size', 80).nullable();
    t.string('notes', 1000).nullable();
    t.text('image_key').nullable();
    t.timestamp('archived_at', { useTz: true }).nullable();
    t.uuid('archived_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.string('created_by_name', 160).notNullable();
    t.uuid('client_request_id').nullable();
    t.integer('version').notNullable().defaultTo(1);
    t.timestamps(true, true);
    t.unique(['id', 'organization_id'], { indexName: 'uq_inventory_items_id_org' });
    t.unique(['organization_id', 'client_request_id'], { indexName: 'uq_inventory_items_request' });
  });
  await knex.raw(`
    ALTER TABLE inventory_items
      ADD CONSTRAINT chk_inv_item_type CHECK (item_type IN (${inList(ITEM_TYPES)})),
      ADD CONSTRAINT chk_inv_item_name CHECK (length(btrim(name)) > 0),
      ADD CONSTRAINT chk_inv_item_unit CHECK (length(btrim(unit)) > 0),
      ADD CONSTRAINT chk_inv_item_prices CHECK (sale_price >= 0 AND (purchase_price IS NULL OR purchase_price >= 0)),
      ADD CONSTRAINT chk_inv_item_threshold CHECK (low_stock_threshold IS NULL OR low_stock_threshold >= 0)
  `);
  await knex.raw(
    'CREATE INDEX idx_inv_items_org_name ON inventory_items (organization_id, lower(name))',
  );
  await knex.raw(
    'CREATE INDEX idx_inv_items_org_barcode ON inventory_items (organization_id, barcode) WHERE barcode IS NOT NULL',
  );

  // --- batches ----------------------------------------------------------------
  await knex.schema.createTable('inventory_batches', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id').notNullable();
    t.uuid('item_id').notNullable();
    t.string('batch_no', 64).nullable();
    t.date('expiry_date').nullable();
    t.integer('quantity').notNullable().defaultTo(0);
    t.timestamps(true, true);
    t.foreign(['item_id', 'organization_id'], 'fk_inv_batches_item_same_org')
      .references(['id', 'organization_id'])
      .inTable('inventory_items')
      .onDelete('CASCADE');
    t.unique(['id', 'organization_id'], { indexName: 'uq_inv_batches_id_org' });
  });
  await knex.raw(`
    ALTER TABLE inventory_batches
      ADD CONSTRAINT chk_inv_batch_qty CHECK (quantity >= 0),
      ADD CONSTRAINT chk_inv_batch_no CHECK (batch_no IS NULL OR length(btrim(batch_no)) > 0)
  `);
  // One row per batch number of an item (no number = the item's one unnumbered batch).
  await knex.raw(
    "CREATE UNIQUE INDEX uq_inv_batches_item_no ON inventory_batches (item_id, lower(coalesce(batch_no, '')))",
  );

  // --- movements (append-only journal) ----------------------------------------
  await knex.schema.createTable('inventory_movements', (t) => {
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
    t.string('batch_no', 64).nullable();
    t.string('kind', 16).notNullable();
    t.integer('quantity_delta').notNullable();
    t.integer('balance_after').notNullable();
    t.uuid('receipt_id').nullable();
    t.uuid('return_id').nullable();
    t.string('note', 300).nullable();
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.string('created_by_name', 160).notNullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
  });
  await knex.raw(`
    ALTER TABLE inventory_movements
      ADD CONSTRAINT chk_inv_mov_kind CHECK (kind IN (${inList(MOVEMENT_KINDS)})),
      ADD CONSTRAINT chk_inv_mov_delta CHECK (quantity_delta <> 0 OR kind = 'OPENING'),
      ADD CONSTRAINT chk_inv_mov_balance CHECK (balance_after >= 0)
  `);
  await knex.raw(
    'CREATE INDEX idx_inv_mov_item ON inventory_movements (item_id, created_at DESC) WHERE item_id IS NOT NULL',
  );
  await knex.raw(
    'CREATE INDEX idx_inv_mov_org ON inventory_movements (organization_id, created_at DESC)',
  );
  await knex.raw(
    immutableTrigger('inventory_movements', ['item_id', 'batch_id', 'created_by_user_id']),
  );

  // --- numbering ----------------------------------------------------------------
  await knex.schema.createTable('org_document_counters', (t) => {
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('CASCADE');
    t.string('kind', 16).notNullable();
    t.integer('last_no').notNullable().defaultTo(0);
    t.primary(['organization_id', 'kind']);
  });

  // --- receipts -----------------------------------------------------------------
  await knex.schema.createTable('sales_receipts', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('RESTRICT');
    t.integer('receipt_no').notNullable();
    t.uuid('client_id').nullable();
    /** Snapshot of the buyer's name at sale time (null = cash sale without a name). */
    t.string('customer_name', 160).nullable();
    t.date('sale_date').notNullable();
    t.decimal('total', 14, 0).notNullable();
    t.decimal('paid_amount', 14, 0).notNullable();
    t.decimal('debt_amount', 14, 0).notNullable();
    t.string('payment_method', 8).notNullable();
    t.date('due_date').nullable();
    t.string('note', 500).nullable();
    t.uuid('ledger_entry_id').nullable();
    t.uuid('request_id').notNullable();
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.string('created_by_name', 160).notNullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.foreign(['client_id', 'organization_id'], 'fk_sales_receipts_client_same_org')
      .references(['id', 'organization_id'])
      .inTable('clinic_clients')
      .onDelete('RESTRICT');
    t.foreign('ledger_entry_id').references('id').inTable('client_account_entries');
    t.unique(['organization_id', 'receipt_no'], { indexName: 'uq_sales_receipts_no' });
    t.unique(['organization_id', 'request_id'], { indexName: 'uq_sales_receipts_request' });
    t.unique(['id', 'organization_id'], { indexName: 'uq_sales_receipts_id_org' });
  });
  await knex.raw(`
    ALTER TABLE sales_receipts
      ADD CONSTRAINT chk_sales_amounts CHECK (
        total >= 0 AND paid_amount >= 0 AND paid_amount <= total
        AND debt_amount = total - paid_amount
      ),
      ADD CONSTRAINT chk_sales_method CHECK (
        (payment_method = 'CASH' AND paid_amount = total)
        OR (payment_method = 'PARTIAL' AND paid_amount > 0 AND paid_amount < total)
        OR (payment_method = 'CREDIT' AND paid_amount = 0 AND total > 0)
      ),
      ADD CONSTRAINT chk_sales_no_anonymous_debt CHECK (debt_amount = 0 OR client_id IS NOT NULL),
      ADD CONSTRAINT chk_sales_ledger CHECK ((debt_amount > 0) = (ledger_entry_id IS NOT NULL)),
      ADD CONSTRAINT chk_sales_due CHECK (due_date IS NULL OR (debt_amount > 0 AND due_date >= sale_date))
  `);
  await knex.raw(
    'CREATE INDEX idx_sales_receipts_org_date ON sales_receipts (organization_id, sale_date DESC, receipt_no DESC)',
  );
  await knex.raw(
    'CREATE INDEX idx_sales_receipts_client ON sales_receipts (client_id, sale_date DESC) WHERE client_id IS NOT NULL',
  );
  await knex.raw(immutableTrigger('sales_receipts', ['created_by_user_id']));

  await knex.schema.createTable('sales_receipt_lines', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('receipt_id').notNullable().references('id').inTable('sales_receipts');
    t.uuid('organization_id').notNullable();
    t.integer('line_no').notNullable();
    t.boolean('is_manual').notNullable().defaultTo(false);
    t.uuid('item_id').nullable().references('id').inTable('inventory_items').onDelete('SET NULL');
    t.uuid('batch_id')
      .nullable()
      .references('id')
      .inTable('inventory_batches')
      .onDelete('SET NULL');
    t.string('name', 160).notNullable();
    t.string('unit', 40).nullable();
    t.string('item_type', 20).nullable();
    t.string('batch_no', 64).nullable();
    t.date('expiry_date').nullable();
    t.integer('quantity').notNullable();
    t.decimal('unit_price', 14, 0).notNullable();
    t.decimal('unit_cost', 14, 0).nullable();
    t.decimal('line_total', 14, 0).notNullable();
    t.unique(['receipt_id', 'line_no'], { indexName: 'uq_sales_lines_no' });
  });
  await knex.raw(`
    ALTER TABLE sales_receipt_lines
      ADD CONSTRAINT chk_sales_line_qty CHECK (quantity > 0),
      ADD CONSTRAINT chk_sales_line_amounts CHECK (
        unit_price >= 0 AND (unit_cost IS NULL OR unit_cost >= 0) AND line_total = unit_price * quantity
      ),
      ADD CONSTRAINT chk_sales_line_manual CHECK (NOT is_manual OR (item_id IS NULL AND batch_id IS NULL)),
      ADD CONSTRAINT chk_sales_line_type CHECK (item_type IS NULL OR item_type IN (${inList(ITEM_TYPES)}))
  `);
  await knex.raw(
    'CREATE INDEX idx_sales_lines_item ON sales_receipt_lines (item_id) WHERE item_id IS NOT NULL',
  );
  await knex.raw(immutableTrigger('sales_receipt_lines', ['item_id', 'batch_id']));

  // --- returns ------------------------------------------------------------------
  await knex.schema.createTable('sales_returns', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id').notNullable();
    t.integer('return_no').notNullable();
    t.uuid('receipt_id').notNullable();
    t.uuid('client_id').nullable();
    t.date('return_date').notNullable();
    t.string('reason', 300).notNullable();
    t.decimal('total', 14, 0).notNullable();
    /** The part that lowered the receipt's debt (ledger ADJUSTMENT). */
    t.decimal('debt_credit', 14, 0).notNullable();
    /** The part paid back in cash ("مبلغ مردود"). */
    t.decimal('refund_amount', 14, 0).notNullable();
    t.uuid('ledger_entry_id').nullable().references('id').inTable('client_account_entries');
    t.uuid('request_id').notNullable();
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    t.string('created_by_name', 160).notNullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.foreign(['receipt_id', 'organization_id'], 'fk_sales_returns_receipt_same_org')
      .references(['id', 'organization_id'])
      .inTable('sales_receipts');
    t.unique(['organization_id', 'return_no'], { indexName: 'uq_sales_returns_no' });
    t.unique(['organization_id', 'request_id'], { indexName: 'uq_sales_returns_request' });
  });
  await knex.raw(`
    ALTER TABLE sales_returns
      ADD CONSTRAINT chk_sales_return_amounts CHECK (
        total > 0 AND debt_credit >= 0 AND refund_amount >= 0 AND total = debt_credit + refund_amount
      ),
      ADD CONSTRAINT chk_sales_return_ledger CHECK ((debt_credit > 0) = (ledger_entry_id IS NOT NULL)),
      ADD CONSTRAINT chk_sales_return_reason CHECK (length(btrim(reason)) > 0)
  `);
  await knex.raw(
    'CREATE INDEX idx_sales_returns_org ON sales_returns (organization_id, return_date DESC, return_no DESC)',
  );
  await knex.raw('CREATE INDEX idx_sales_returns_receipt ON sales_returns (receipt_id)');
  await knex.raw(immutableTrigger('sales_returns', ['created_by_user_id']));

  await knex.schema.createTable('sales_return_lines', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('return_id').notNullable().references('id').inTable('sales_returns');
    t.uuid('receipt_line_id').notNullable().references('id').inTable('sales_receipt_lines');
    t.integer('quantity').notNullable();
    t.decimal('amount', 14, 0).notNullable();
    t.boolean('restocked').notNullable().defaultTo(false);
    t.unique(['return_id', 'receipt_line_id'], { indexName: 'uq_sales_return_lines' });
  });
  await knex.raw(`
    ALTER TABLE sales_return_lines
      ADD CONSTRAINT chk_sales_return_line CHECK (quantity > 0 AND amount >= 0)
  `);
  await knex.raw(
    'CREATE INDEX idx_sales_return_lines_line ON sales_return_lines (receipt_line_id)',
  );
  await knex.raw(immutableTrigger('sales_return_lines', []));

  // --- ledger source -------------------------------------------------------------
  await knex.schema.alterTable('client_account_entries', (t) => {
    t.string('source_type', 12).nullable();
    t.uuid('source_id').nullable();
  });
  await knex.raw(`
    ALTER TABLE client_account_entries
      ADD CONSTRAINT chk_cae_source CHECK (
        (source_type IS NULL AND source_id IS NULL)
        OR (source_type IN ('SALE', 'SALE_RETURN') AND source_id IS NOT NULL)
      )
  `);

  // --- clinic dispensing link --------------------------------------------------------
  await knex.schema.alterTable('clinic_client_records', (t) => {
    t.uuid('source_receipt_line_id').nullable().references('id').inTable('sales_receipt_lines');
    t.integer('dispensed_quantity').nullable();
    t.integer('returned_quantity').notNullable().defaultTo(0);
  });
  await knex.raw(`
    ALTER TABLE clinic_client_records
      ADD CONSTRAINT chk_ccr_dispense CHECK (
        (source_receipt_line_id IS NULL AND dispensed_quantity IS NULL AND returned_quantity = 0)
        OR (source_receipt_line_id IS NOT NULL AND dispensed_quantity > 0
            AND returned_quantity BETWEEN 0 AND dispensed_quantity)
      )
  `);
  // One dispensing record per receipt line, ever.
  await knex.raw(`
    CREATE UNIQUE INDEX uq_ccr_source_line ON clinic_client_records (source_receipt_line_id)
      WHERE source_receipt_line_id IS NOT NULL
  `);

  // --- permissions -------------------------------------------------------------------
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
      organization_role_id: (role as { id: string }).id,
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
  const receipts = (await knex('sales_receipts').count<{ count: string }[]>(
    '* as count',
  )) as Array<{
    count: string;
  }>;
  if (Number(receipts[0]?.count ?? 0) > 0) {
    throw new Error('Cannot roll back inventory & sales: receipts exist');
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
  await knex.raw('DROP INDEX IF EXISTS uq_ccr_source_line');
  await knex.raw('ALTER TABLE clinic_client_records DROP CONSTRAINT IF EXISTS chk_ccr_dispense');
  await knex.schema.alterTable('clinic_client_records', (t) => {
    t.dropColumn('source_receipt_line_id');
    t.dropColumn('dispensed_quantity');
    t.dropColumn('returned_quantity');
  });
  await knex.raw('ALTER TABLE client_account_entries DROP CONSTRAINT IF EXISTS chk_cae_source');
  await knex.schema.alterTable('client_account_entries', (t) => {
    t.dropColumn('source_type');
    t.dropColumn('source_id');
  });
  for (const table of [
    'sales_return_lines',
    'sales_returns',
    'sales_receipt_lines',
    'sales_receipts',
    'inventory_movements',
  ]) {
    await knex.raw(`DROP TRIGGER IF EXISTS trg_${table}_immutable ON ${table}`);
    await knex.raw(`DROP FUNCTION IF EXISTS ${table}_immutable()`);
  }
  await knex.schema.dropTableIfExists('sales_return_lines');
  await knex.schema.dropTableIfExists('sales_returns');
  await knex.schema.dropTableIfExists('sales_receipt_lines');
  await knex.schema.dropTableIfExists('sales_receipts');
  await knex.schema.dropTableIfExists('org_document_counters');
  await knex.schema.dropTableIfExists('inventory_movements');
  await knex.schema.dropTableIfExists('inventory_batches');
  await knex.schema.dropTableIfExists('inventory_items');
}
