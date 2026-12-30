import type { Knex } from 'knex';

/**
 * "التنبيهات" read state (clinic V36 / office V47 dashboards, 2026-12-30).
 *
 * The alerts centre is computed on request (low / out / expiring stock, client
 * and supplier payment dates, office customer dates), so an alert has no row
 * of its own. This table records, per member, which alert they marked read and
 * the alert's FINGERPRINT at that moment (its flags + date): an alert that
 * changes condition (low → out, due soon → overdue, a new due date) counts as
 * unread again. Rows are the member's own — never shared between members.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('finance_alert_reads', (t) => {
    t.uuid('organization_id')
      .notNullable()
      .references('id')
      .inTable('organizations')
      .onDelete('CASCADE');
    t.uuid('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE');
    /** `STOCK:<item>` | `CLIENT_DUE:<receipt|entry>` | `SUPPLIER_DUE:<supplier>` | `DATE:<entry>`. */
    t.string('alert_key', 80).notNullable();
    t.string('fingerprint', 200).notNullable();
    t.timestamp('read_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.primary(['organization_id', 'user_id', 'alert_key']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('finance_alert_reads');
}
