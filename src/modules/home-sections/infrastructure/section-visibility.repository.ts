import type { Knex } from 'knex';
import type { SectionVisibilityKey } from '../domain/section-visibility.constants.js';

const TABLE = 'section_visibility_settings';

export interface SectionVisibilityRow {
  setting_key: string;
  enabled: boolean;
  updated_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}

export class SectionVisibilityRepository {
  constructor(private readonly db: Knex) {}

  listAll(): Promise<SectionVisibilityRow[]> {
    return this.db<SectionVisibilityRow>(TABLE).select('*');
  }

  async find(
    key: SectionVisibilityKey,
    trx?: Knex.Transaction,
  ): Promise<SectionVisibilityRow | null> {
    const q = (trx ?? this.db)<SectionVisibilityRow>(TABLE).where({ setting_key: key });
    // Row lock inside a transaction so concurrent toggles audit a true old value.
    const row = await (trx ? q.forUpdate() : q).first();
    return row ?? null;
  }

  async upsert(
    key: SectionVisibilityKey,
    enabled: boolean,
    updatedByUserId: string,
    trx: Knex.Transaction,
  ): Promise<void> {
    await trx(TABLE)
      .insert({ setting_key: key, enabled, updated_by_user_id: updatedByUserId })
      .onConflict('setting_key')
      .merge({ enabled, updated_by_user_id: updatedByUserId, updated_at: trx.fn.now() });
  }
}
