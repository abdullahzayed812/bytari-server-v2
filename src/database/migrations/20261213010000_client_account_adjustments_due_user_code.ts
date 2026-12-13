import type { Knex } from 'knex';

/**
 * Client accounts — design pass (Clinic V36 / Office V47 / Breeder V18 /
 * Field V12 / Customer V17), on top of `20261212010000_client_accounts`.
 *
 * 1. `users.public_code` — the user's permanent public ID (the designs'
 *    "ID: 102548" on a profile and the "ربط بالتطبيق" → "أدخل ID المستخدم أو
 *    رمز الباركود" lookup). 7 chars from the same look-alike-free alphabet and
 *    CSPRNG rejection sampling as the pet / farm codes; assigned by a BEFORE
 *    INSERT trigger and backfilled. It only FINDS an account: linking still
 *    needs the user's own acceptance, so knowing someone's ID grants nothing.
 *
 * 2. `client_account_entries.entry_type 'ADJUSTMENT'` — a CREDIT that lowers a
 *    debt without money changing hands (discount / write-off), with a required
 *    reason. Tracked in its own projection column so "إجمالي المدفوع" stays
 *    cash only:  balance = total_charged − total_paid − total_adjusted.
 *    An adjustment is reversible (a DEBIT reversal), like a payment.
 *
 * 3. `client_account_entries.due_date` — optional "موعد التسديد" of a CHARGE,
 *    fixed at posting time like every other column (the append-only trigger
 *    compares whole rows, so a new nullable column changes nothing there).
 *    Indexed for the due-day sweep and the overdue views.
 *
 * Rollback: refused while any ADJUSTMENT exists (it cannot be represented by
 * the old projection); otherwise drops the columns, the code and its trigger.
 */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 7;

export async function up(knex: Knex): Promise<void> {
  // --- 1. user public ID --------------------------------------------------------
  await knex.raw(`
    CREATE OR REPLACE FUNCTION generate_user_public_code() RETURNS text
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
        EXIT WHEN NOT EXISTS (SELECT 1 FROM users WHERE public_code = code);
      END LOOP;
      RETURN code;
    END;
    $$
  `);
  await knex.schema.alterTable('users', (t) => {
    t.text('public_code').nullable();
  });
  await knex.raw('CREATE UNIQUE INDEX uq_users_public_code ON users (public_code)');
  await knex.raw(`
    DO $$
    DECLARE r record;
    BEGIN
      FOR r IN SELECT id FROM users WHERE public_code IS NULL LOOP
        LOOP
          BEGIN
            UPDATE users SET public_code = generate_user_public_code() WHERE id = r.id;
            EXIT;
          EXCEPTION WHEN unique_violation THEN
            -- a concurrent insert took the code between the check and the write
          END;
        END LOOP;
      END LOOP;
    END $$
  `);
  await knex.raw(`
    CREATE OR REPLACE FUNCTION users_assign_public_code() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.public_code IS NULL THEN
        NEW.public_code := generate_user_public_code();
      END IF;
      RETURN NEW;
    END;
    $$
  `);
  await knex.raw(`
    CREATE TRIGGER trg_users_public_code
      BEFORE INSERT ON users
      FOR EACH ROW EXECUTE FUNCTION users_assign_public_code()
  `);
  await knex.raw('ALTER TABLE users ALTER COLUMN public_code SET NOT NULL');
  await knex.raw(`
    ALTER TABLE users
      ADD CONSTRAINT chk_users_public_code CHECK (public_code ~ '^[${ALPHABET}]{${CODE_LENGTH}}$')
  `);

  // --- 2. adjustments -------------------------------------------------------------
  await knex.schema.alterTable('client_accounts', (t) => {
    t.decimal('total_adjusted', 14, 0).notNullable().defaultTo(0);
  });
  await knex.raw(`
    ALTER TABLE client_accounts
      DROP CONSTRAINT chk_client_accounts_non_negative,
      DROP CONSTRAINT chk_client_accounts_balance
  `);
  await knex.raw(`
    ALTER TABLE client_accounts
      ADD CONSTRAINT chk_client_accounts_non_negative CHECK (
        total_charged >= 0 AND total_paid >= 0 AND total_adjusted >= 0 AND balance >= 0
      ),
      ADD CONSTRAINT chk_client_accounts_balance
        CHECK (balance = total_charged - total_paid - total_adjusted)
  `);
  await knex.raw(`
    ALTER TABLE client_account_entries
      DROP CONSTRAINT chk_cae_type,
      DROP CONSTRAINT chk_cae_effect
  `);
  await knex.raw(`
    ALTER TABLE client_account_entries
      ADD CONSTRAINT chk_cae_type
        CHECK (entry_type IN ('CHARGE', 'PAYMENT', 'ADJUSTMENT', 'REVERSAL')),
      ADD CONSTRAINT chk_cae_effect CHECK (
        (entry_type = 'CHARGE' AND effect = 'DEBIT')
        OR (entry_type IN ('PAYMENT', 'ADJUSTMENT') AND effect = 'CREDIT')
        OR (entry_type = 'REVERSAL' AND effect IN ('DEBIT', 'CREDIT'))
      ),
      ADD CONSTRAINT chk_cae_adjustment_reason CHECK (
        entry_type <> 'ADJUSTMENT'
        OR (internal_note IS NOT NULL AND length(btrim(internal_note)) > 0)
      )
  `);

  // --- 3. due dates ---------------------------------------------------------------
  await knex.schema.alterTable('client_account_entries', (t) => {
    t.date('due_date').nullable();
  });
  await knex.raw(`
    ALTER TABLE client_account_entries
      ADD CONSTRAINT chk_cae_due_date CHECK (
        due_date IS NULL OR (entry_type = 'CHARGE' AND due_date >= entry_date)
      )
  `);
  // The due-day sweep + the overdue views: open charges by due date.
  await knex.raw(`
    CREATE INDEX idx_cae_due ON client_account_entries (due_date, organization_id)
      WHERE entry_type = 'CHARGE' AND due_date IS NOT NULL
  `);
}

export async function down(knex: Knex): Promise<void> {
  const adj = (await knex('client_account_entries')
    .where({ entry_type: 'ADJUSTMENT' })
    .count<{ count: string }[]>('* as count')) as Array<{ count: string }>;
  if (Number(adj[0]?.count ?? 0) > 0) {
    throw new Error('Cannot roll back: adjustment entries exist');
  }
  await knex.raw('DROP INDEX IF EXISTS idx_cae_due');
  await knex.raw(`
    ALTER TABLE client_account_entries
      DROP CONSTRAINT IF EXISTS chk_cae_due_date,
      DROP CONSTRAINT IF EXISTS chk_cae_adjustment_reason,
      DROP CONSTRAINT chk_cae_type,
      DROP CONSTRAINT chk_cae_effect
  `);
  // The append-only trigger refuses UPDATEs, and DROP COLUMN rewrites no row
  // through it — the due dates are simply discarded with the column.
  await knex.schema.alterTable('client_account_entries', (t) => {
    t.dropColumn('due_date');
  });
  await knex.raw(`
    ALTER TABLE client_account_entries
      ADD CONSTRAINT chk_cae_type CHECK (entry_type IN ('CHARGE', 'PAYMENT', 'REVERSAL')),
      ADD CONSTRAINT chk_cae_effect CHECK (
        (entry_type = 'CHARGE' AND effect = 'DEBIT')
        OR (entry_type = 'PAYMENT' AND effect = 'CREDIT')
        OR (entry_type = 'REVERSAL' AND effect IN ('DEBIT', 'CREDIT'))
      )
  `);
  await knex.raw(`
    ALTER TABLE client_accounts
      DROP CONSTRAINT chk_client_accounts_non_negative,
      DROP CONSTRAINT chk_client_accounts_balance
  `);
  await knex.schema.alterTable('client_accounts', (t) => {
    t.dropColumn('total_adjusted');
  });
  await knex.raw(`
    ALTER TABLE client_accounts
      ADD CONSTRAINT chk_client_accounts_non_negative
        CHECK (total_charged >= 0 AND total_paid >= 0 AND balance >= 0),
      ADD CONSTRAINT chk_client_accounts_balance CHECK (balance = total_charged - total_paid)
  `);

  await knex.raw('DROP TRIGGER IF EXISTS trg_users_public_code ON users');
  await knex.raw('DROP FUNCTION IF EXISTS users_assign_public_code()');
  await knex.raw('ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_public_code');
  await knex.raw('DROP INDEX IF EXISTS uq_users_public_code');
  await knex.schema.alterTable('users', (t) => {
    t.dropColumn('public_code');
  });
  await knex.raw('DROP FUNCTION IF EXISTS generate_user_public_code()');
}
