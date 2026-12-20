import type { Knex } from 'knex';

/**
 * Reopenable AI conversations + a per-conversation AI instruction.
 *
 *  - `ai_continued`: set when an Admin REOPENS a closed thread. While the thread
 *    is OPEN and this is true, the AI answers every creator message WITHOUT
 *    auto-closing (the single-response rule applies only to the first answer).
 *    Cleared on every close, so each reopen starts a fresh "continue" session.
 *  - `ai_instruction`: optional Admin instruction for THIS conversation only,
 *    sent after the built-in system prompt and the global
 *    `ai_settings.instruction`. Never shown to the creator.
 *
 * Added to all three thread tables (the repository is kind-generic); SUPPORT
 * never uses them (human-only). Additive — no existing row changes meaning.
 */
const TABLES = ['consultations', 'inquiries', 'support_threads'] as const;

export async function up(knex: Knex): Promise<void> {
  for (const table of TABLES) {
    await knex.schema.alterTable(table, (t) => {
      t.boolean('ai_continued').notNullable().defaultTo(false);
      t.text('ai_instruction').nullable();
    });
    await knex.raw(
      `ALTER TABLE ?? ADD CONSTRAINT ?? CHECK (ai_instruction IS NULL OR char_length(ai_instruction) BETWEEN 1 AND 4000)`,
      [table, `chk_${table}_ai_instruction_len`],
    );
  }
}

export async function down(knex: Knex): Promise<void> {
  for (const table of TABLES) {
    await knex.raw(`ALTER TABLE ?? DROP CONSTRAINT IF EXISTS ??`, [
      table,
      `chk_${table}_ai_instruction_len`,
    ]);
    await knex.schema.alterTable(table, (t) => {
      t.dropColumn('ai_instruction');
      t.dropColumn('ai_continued');
    });
  }
}
