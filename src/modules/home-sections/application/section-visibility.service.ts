import type { Knex } from 'knex';
import { AuditAction, AuditEntityType, type AuditContext } from '../../audit/audit.types.js';
import type { AuditService } from '../../audit/audit.service.js';
import {
  SECTION_VISIBILITY_DEFAULTS,
  SECTION_VISIBILITY_FIELDS,
  type SectionVisibilityField,
  type SectionVisibilityKey,
  type SectionVisibilityView,
} from '../domain/section-visibility.constants.js';
import type { SectionVisibilityRepository } from '../infrastructure/section-visibility.repository.js';

export interface SectionVisibilityActor {
  actorUserId: string;
  context?: AuditContext;
}

/**
 * Admin on/off switches (Veterinary Syndicate on the Sections page, and its
 * pinned block on the veterinarian Home screen — independent keys). Read straight from the table on every call — one primary-key
 * row, no cache — so a saved change is live on the very next request for
 * every user and every server instance.
 */
export class SectionVisibilityService {
  constructor(
    private readonly db: Knex,
    private readonly repo: SectionVisibilityRepository,
    private readonly audit: AuditService,
  ) {}

  async isEnabled(key: SectionVisibilityKey): Promise<boolean> {
    const row = await this.repo.find(key);
    return row?.enabled ?? SECTION_VISIBILITY_DEFAULTS[key];
  }

  async view(): Promise<SectionVisibilityView> {
    const byKey = new Map((await this.repo.listAll()).map((r) => [r.setting_key, r.enabled]));
    const out = {} as SectionVisibilityView;
    for (const [field, key] of Object.entries(SECTION_VISIBILITY_FIELDS) as Array<
      [SectionVisibilityField, SectionVisibilityKey]
    >) {
      out[field] = byKey.get(key) ?? SECTION_VISIBILITY_DEFAULTS[key];
    }
    return out;
  }

  /** Saves each given switch and audits old → new (a no-op change is not audited). */
  async update(
    actor: SectionVisibilityActor,
    patch: Partial<SectionVisibilityView>,
  ): Promise<SectionVisibilityView> {
    await this.db.transaction(async (tx) => {
      for (const [field, key] of Object.entries(SECTION_VISIBILITY_FIELDS) as Array<
        [SectionVisibilityField, SectionVisibilityKey]
      >) {
        const next = patch[field];
        if (typeof next !== 'boolean') continue;
        const row = await this.repo.find(key, tx);
        const previous = row?.enabled ?? SECTION_VISIBILITY_DEFAULTS[key];
        await this.repo.upsert(key, next, actor.actorUserId, tx);
        if (previous === next) continue;
        await this.audit.record(
          {
            action: AuditAction.SECTION_VISIBILITY_UPDATED,
            entityType: AuditEntityType.HOME_SECTION,
            // `audit_logs.entity_id` is a uuid — the setting key lives in metadata.
            entityId: null,
            actorUserId: actor.actorUserId,
            metadata: { key, oldValue: previous, newValue: next },
            context: actor.context,
          },
          tx,
        );
      }
    });
    return this.view();
  }
}
