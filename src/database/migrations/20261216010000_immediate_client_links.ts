import type { Knex } from 'knex';

/**
 * Client linking is immediate: a clinic breeder / field or an office customer
 * linked to an app account is LINKED at once, without the user's acceptance
 * (V36 "إضافة مباشرة"). Requests still PENDING from the old flow are
 * promoted the same way the old "accept" did:
 *
 *   - never linked before → `first_linked_at = now()` (full shared history);
 *   - linked before (re-link after leaving) → `shared_history_from = now()`,
 *     so nothing shared during the earlier relationship is re-exposed.
 *
 * Identity rows never move: the same `clinic_clients` row keeps its account,
 * ledger and records. Down is a no-op — there is no record of which rows were
 * promoted here, and turning LINKED rows back into requests would hide them.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    UPDATE clinic_clients
       SET link_status = 'LINKED',
           link_responded_at = now(),
           left_at = NULL,
           shared_history_from = CASE WHEN first_linked_at IS NOT NULL THEN now()
                                      ELSE shared_history_from END,
           first_linked_at = COALESCE(first_linked_at, now()),
           updated_at = now()
     WHERE link_status = 'PENDING'
  `);
}

export async function down(): Promise<void> {
  // Irreversible by design (see above).
}
