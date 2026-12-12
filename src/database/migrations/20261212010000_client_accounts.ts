import type { Knex } from 'knex';

/**
 * Client accounts, debt ledger & collections — Clinic Dashboard V36
 * ("الديون" / "تسجيل تسديد" / "كشف الحساب") and Veterinary Office Dashboard
 * V47 ("الزبائن" / "الديون"), read by the breeder (V18), field owner (V12) and
 * office customer (V17) viewers.
 *
 *   clinic_clients.kind 'CUSTOMER'  — an office's customer. Same identity model
 *                                     as a clinic BREEDER: a persistent record
 *                                     the office creates (no account needed),
 *                                     optionally linked to an app account once
 *                                     that user ACCEPTS (PENDING → LINKED).
 *                                     Linking never changes the row id, so the
 *                                     account and its history stay put.
 *   clinic_clients.customer_type     — the design's "نوع المستخدم" (CUSTOMER only).
 *   client_accounts                  — exactly one financial account per
 *                                     organization ↔ client relationship
 *                                     (PK = the relationship). Holds the balance
 *                                     PROJECTION, updated in the same transaction
 *                                     as every entry, under a row lock.
 *   client_account_entries           — the append-only ledger: CHARGE (debit),
 *                                     PAYMENT (credit), REVERSAL (the opposite of
 *                                     the entry it reverses). Never updated, never
 *                                     deleted (trigger); a mistake is corrected by
 *                                     a reversal.
 *   clinic_client_section_reads      — gains the 'debt' read marker (viewer badge).
 *
 * Money: `numeric(14,0)` Iraqi dinars (the design's amounts are whole dinars,
 * `step=1`); currency column fixed to 'IQD'. No floating point anywhere: the
 * API exchanges amounts as integer strings, sums are done by Postgres.
 *
 * Integrity enforced by the database:
 *  - an entry's (client_id, organization_id) must be an account of THAT
 *    organization, and the account must be a relationship of that organization;
 *  - a reversal must target an entry of the same account, at most once;
 *  - balance = total_charged − total_paid, none of them negative;
 *  - (organization_id, request_id) unique — a retried submit can't post twice.
 *
 * Org-RBAC (shared by clinics and offices): `client.account.read`,
 * `.charge`, `.payment`, `.reverse`; offices also get `office.customer.read` /
 * `.manage` (the clinic keeps `clinic.client.*`). VETERINARIAN + STAFF get
 * read / charge / payment and the office customer keys; `reverse` goes to
 * nobody by role (owner override or an explicit supervisor grant).
 *
 * Rollback: `down` drops the ledger tables, the trigger, the permissions and
 * the CUSTOMER kind (refused while any CUSTOMER row exists).
 */
const CUSTOMER_TYPES = ['VETERINARIAN', 'FIELD_OWNER', 'BREEDER', 'VET_OFFICE', 'OTHER'];
const RECORD_SECTIONS = [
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
    key: 'client.account.read',
    description: 'View client accounts, balances, ledger entries and statements',
  },
  { key: 'client.account.charge', description: 'Record an amount a client owes (new debt)' },
  { key: 'client.account.payment', description: 'Record a payment received from a client' },
  {
    key: 'client.account.reverse',
    description: 'Reverse a posted ledger entry (audited correction; history is kept)',
  },
  { key: 'office.customer.read', description: 'View this veterinary office’s customers' },
  {
    key: 'office.customer.manage',
    description: 'Add, edit, link, archive and restore this veterinary office’s customers',
  },
];
const ROLE_GRANTS: Record<string, string[]> = {
  VETERINARIAN: [
    'client.account.read',
    'client.account.charge',
    'client.account.payment',
    'office.customer.read',
    'office.customer.manage',
  ],
  STAFF: [
    'client.account.read',
    'client.account.charge',
    'client.account.payment',
    'office.customer.read',
    'office.customer.manage',
  ],
};

const inList = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');

export async function up(knex: Knex): Promise<void> {
  // --- office customers on the shared relationship table ---------------------
  await knex.schema.alterTable('clinic_clients', (t) => {
    t.text('customer_type').nullable();
  });
  await knex.raw(`
    ALTER TABLE clinic_clients
      DROP CONSTRAINT chk_clinic_clients_kind,
      DROP CONSTRAINT chk_clinic_clients_shape
  `);
  await knex.raw(`
    ALTER TABLE clinic_clients
      ADD CONSTRAINT chk_clinic_clients_kind CHECK (kind IN ('BREEDER', 'FIELD', 'CUSTOMER')),
      ADD CONSTRAINT chk_clinic_clients_shape CHECK (
        (kind = 'FIELD' AND farm_organization_id IS NOT NULL AND linked_user_id IS NULL
           AND link_status <> 'UNLINKED')
        OR (kind IN ('BREEDER', 'CUSTOMER') AND farm_organization_id IS NULL
           AND (link_status = 'UNLINKED') = (linked_user_id IS NULL))
      ),
      ADD CONSTRAINT chk_clinic_clients_customer_type CHECK (
        (kind = 'CUSTOMER') = (customer_type IS NOT NULL)
        AND (customer_type IS NULL OR customer_type IN (${inList(CUSTOMER_TYPES)}))
      )
  `);

  // --- accounts (balance projection) -----------------------------------------
  await knex.schema.createTable('client_accounts', (t) => {
    t.uuid('client_id').primary();
    t.uuid('organization_id').notNullable();
    t.string('currency', 3).notNullable().defaultTo('IQD');
    t.decimal('total_charged', 14, 0).notNullable().defaultTo(0);
    t.decimal('total_paid', 14, 0).notNullable().defaultTo(0);
    t.decimal('balance', 14, 0).notNullable().defaultTo(0);
    t.integer('entry_count').notNullable().defaultTo(0);
    t.timestamp('last_entry_at', { useTz: true }).nullable();
    t.integer('version').notNullable().defaultTo(0);
    t.timestamps(true, true);

    t.foreign(['client_id', 'organization_id'], 'fk_client_accounts_client_same_org')
      .references(['id', 'organization_id'])
      .inTable('clinic_clients')
      .onDelete('RESTRICT');
    t.foreign('organization_id').references('id').inTable('organizations').onDelete('RESTRICT');
    t.unique(['client_id', 'organization_id'], { indexName: 'uq_client_accounts_client_org' });
  });
  await knex.raw(`
    ALTER TABLE client_accounts
      ADD CONSTRAINT chk_client_accounts_currency CHECK (currency = 'IQD'),
      ADD CONSTRAINT chk_client_accounts_non_negative
        CHECK (total_charged >= 0 AND total_paid >= 0 AND balance >= 0),
      ADD CONSTRAINT chk_client_accounts_balance CHECK (balance = total_charged - total_paid)
  `);
  // The debts page: outstanding accounts of an organization, largest first.
  await knex.raw(`
    CREATE INDEX idx_client_accounts_org_outstanding
      ON client_accounts (organization_id, balance DESC) WHERE balance > 0
  `);

  // --- ledger -----------------------------------------------------------------
  await knex.schema.createTable('client_account_entries', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('organization_id').notNullable();
    t.uuid('client_id').notNullable();
    t.string('entry_type', 12).notNullable();
    /** DEBIT increases what the client owes, CREDIT decreases it. */
    t.string('effect', 6).notNullable();
    t.decimal('amount', 14, 0).notNullable();
    t.string('currency', 3).notNullable().defaultTo('IQD');
    /** The business date of the movement (the design's "التاريخ"). */
    t.date('entry_date').notNullable();
    /** "البيان" — shown to the client. */
    t.string('description', 200).nullable();
    /** Staff-only note — never sent to the client. */
    t.string('internal_note', 500).nullable();
    t.uuid('reverses_entry_id').nullable();
    t.uuid('request_id').notNullable();
    t.uuid('created_by_user_id').nullable().references('id').inTable('users').onDelete('SET NULL');
    // Attribution survives the author's account deletion.
    t.string('created_by_name', 160).notNullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());

    t.foreign(['client_id', 'organization_id'], 'fk_cae_account_same_org')
      .references(['client_id', 'organization_id'])
      .inTable('client_accounts')
      .onDelete('RESTRICT');
    t.unique(['id', 'client_id'], { indexName: 'uq_cae_id_client' });
    t.unique(['organization_id', 'request_id'], { indexName: 'uq_cae_request' });
  });
  await knex.raw(`
    ALTER TABLE client_account_entries
      ADD CONSTRAINT fk_cae_reverses_same_account FOREIGN KEY (reverses_entry_id, client_id)
        REFERENCES client_account_entries (id, client_id) ON DELETE RESTRICT,
      ADD CONSTRAINT chk_cae_type CHECK (entry_type IN ('CHARGE', 'PAYMENT', 'REVERSAL')),
      ADD CONSTRAINT chk_cae_effect CHECK (
        (entry_type = 'CHARGE' AND effect = 'DEBIT')
        OR (entry_type = 'PAYMENT' AND effect = 'CREDIT')
        OR (entry_type = 'REVERSAL' AND effect IN ('DEBIT', 'CREDIT'))
      ),
      ADD CONSTRAINT chk_cae_reversal_pair
        CHECK ((entry_type = 'REVERSAL') = (reverses_entry_id IS NOT NULL)),
      ADD CONSTRAINT chk_cae_not_self CHECK (reverses_entry_id IS NULL OR reverses_entry_id <> id),
      ADD CONSTRAINT chk_cae_amount CHECK (amount > 0),
      ADD CONSTRAINT chk_cae_currency CHECK (currency = 'IQD'),
      ADD CONSTRAINT chk_cae_description CHECK (description IS NULL OR length(btrim(description)) > 0)
  `);
  // One reversal per entry, ever.
  await knex.raw(`
    CREATE UNIQUE INDEX uq_cae_reverses ON client_account_entries (reverses_entry_id)
      WHERE reverses_entry_id IS NOT NULL
  `);
  await knex.raw(`
    CREATE INDEX idx_cae_client_date ON client_account_entries
      (client_id, entry_date DESC, created_at DESC, id DESC)
  `);
  await knex.raw(
    'CREATE INDEX idx_cae_org_created ON client_account_entries (organization_id, created_at DESC)',
  );

  // Posted entries are immutable. The only write ever allowed is the FK's own
  // SET NULL of the author when that account is deleted (the name stays).
  await knex.raw(`
    CREATE OR REPLACE FUNCTION client_account_entries_immutable() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'client_account_entries are append-only (reverse the entry instead)'
          USING ERRCODE = 'restrict_violation';
      END IF;
      IF (to_jsonb(NEW) - 'created_by_user_id') IS DISTINCT FROM (to_jsonb(OLD) - 'created_by_user_id')
         OR NEW.created_by_user_id IS NOT NULL AND NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id THEN
        RAISE EXCEPTION 'client_account_entries are append-only (reverse the entry instead)'
          USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END;
    $$
  `);
  await knex.raw(`
    CREATE TRIGGER trg_client_account_entries_immutable
      BEFORE UPDATE OR DELETE ON client_account_entries
      FOR EACH ROW EXECUTE FUNCTION client_account_entries_immutable()
  `);

  // --- viewer read marker for the account ------------------------------------
  await knex.raw(
    'ALTER TABLE clinic_client_section_reads DROP CONSTRAINT IF EXISTS chk_ccsr_section',
  );
  await knex.raw(`
    ALTER TABLE clinic_client_section_reads
      ADD CONSTRAINT chk_ccsr_section CHECK (section IN (${inList([...RECORD_SECTIONS, 'debt'])}))
  `);

  // --- permissions ------------------------------------------------------------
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
  const customers = (await knex('clinic_clients')
    .where({ kind: 'CUSTOMER' })
    .count<{ count: string }[]>('* as count')) as Array<{ count: string }>;
  if (Number(customers[0]?.count ?? 0) > 0) {
    throw new Error('Cannot roll back client accounts: office customers exist');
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
  await knex('clinic_client_section_reads').where({ section: 'debt' }).delete();
  await knex.raw(
    'ALTER TABLE clinic_client_section_reads DROP CONSTRAINT IF EXISTS chk_ccsr_section',
  );
  await knex.raw(`
    ALTER TABLE clinic_client_section_reads
      ADD CONSTRAINT chk_ccsr_section CHECK (section IN (${inList(RECORD_SECTIONS)}))
  `);
  await knex.raw(
    'DROP TRIGGER IF EXISTS trg_client_account_entries_immutable ON client_account_entries',
  );
  await knex.raw('DROP FUNCTION IF EXISTS client_account_entries_immutable()');
  await knex.schema.dropTableIfExists('client_account_entries');
  await knex.schema.dropTableIfExists('client_accounts');
  await knex.raw(`
    ALTER TABLE clinic_clients
      DROP CONSTRAINT chk_clinic_clients_customer_type,
      DROP CONSTRAINT chk_clinic_clients_kind,
      DROP CONSTRAINT chk_clinic_clients_shape
  `);
  await knex.raw(`
    ALTER TABLE clinic_clients
      ADD CONSTRAINT chk_clinic_clients_kind CHECK (kind IN ('BREEDER', 'FIELD')),
      ADD CONSTRAINT chk_clinic_clients_shape CHECK (
        (kind = 'FIELD' AND farm_organization_id IS NOT NULL AND linked_user_id IS NULL
           AND link_status <> 'UNLINKED')
        OR (kind = 'BREEDER' AND farm_organization_id IS NULL
           AND (link_status = 'UNLINKED') = (linked_user_id IS NULL))
      )
  `);
  await knex.schema.alterTable('clinic_clients', (t) => {
    t.dropColumn('customer_type');
  });
}
