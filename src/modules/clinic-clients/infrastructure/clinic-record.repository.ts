import type { Knex } from 'knex';
import { whereTextSearch } from '../../../shared/database/search.js';
import type { ClinicClientKind } from '../domain/clinic-client.constants.js';
import {
  FINISHED_STATUSES,
  PRIVATE_RECORD_SECTIONS,
  type ClinicRecordEntryMode,
  type ClinicRecordSection,
} from '../domain/clinic-record.constants.js';
import type { SectionData } from '../domain/clinic-record.data.js';
import {
  toClinicRecord,
  type ClinicRecord,
  type ClinicRecordRow,
  type SectionStats,
} from '../domain/clinic-record.types.js';

const TABLE = 'clinic_client_records';
const READS = 'clinic_client_section_reads';

export interface ClinicRecordInsert {
  organizationId: string;
  clinicClientId: string;
  section: ClinicRecordSection;
  entryMode: ClinicRecordEntryMode;
  title: string;
  details: string | null;
  date: string;
  time: string | null;
  reminderDate: string | null;
  status: string | null;
  headCount: number | null;
  animalRecordId: string | null;
  animalLabel: string | null;
  data: SectionData;
  shared: boolean;
  attachment: { key: string; name: string | null; mime: string; size: number } | null;
  createdByUserId: string;
  createdByName: string;
  clientRequestId: string | null;
}

export type ClinicRecordPatch = Partial<
  Omit<
    ClinicRecordInsert,
    'organizationId' | 'clinicClientId' | 'section' | 'entryMode' | 'createdByUserId'
  >
> & { updatedByUserId: string };

/**
 * What a client viewer may read: shared, live, never a private section, and —
 * after a re-link — only what was shared from the new link on.
 */
export interface ViewerScope {
  sharedFrom: Date | null;
}

function attachmentColumns(
  a: ClinicRecordInsert['attachment'] | undefined,
): Record<string, unknown> {
  if (a === undefined) return {};
  return {
    attachment_key: a?.key ?? null,
    attachment_name: a?.name ?? null,
    attachment_mime: a?.mime ?? null,
    attachment_size: a?.size ?? null,
  };
}

export class ClinicRecordRepository {
  constructor(private readonly db: Knex) {}

  private q(tx?: Knex.Transaction) {
    return (tx ?? this.db)(TABLE);
  }

  private applyViewer(qb: Knex.QueryBuilder, scope: ViewerScope): Knex.QueryBuilder {
    qb.where(`${TABLE}.shared`, true).whereNotIn(`${TABLE}.section`, [...PRIVATE_RECORD_SECTIONS]);
    if (scope.sharedFrom) qb.where(`${TABLE}.shared_at`, '>=', scope.sharedFrom);
    return qb;
  }

  async insert(input: ClinicRecordInsert, tx: Knex.Transaction): Promise<ClinicRecord> {
    const [row] = (await this.q(tx)
      .insert({
        organization_id: input.organizationId,
        clinic_client_id: input.clinicClientId,
        section: input.section,
        entry_mode: input.entryMode,
        title: input.title,
        details: input.details,
        record_date: input.date,
        record_time: input.time,
        reminder_date: input.reminderDate,
        status: input.status,
        head_count: input.headCount,
        animal_record_id: input.animalRecordId,
        animal_label: input.animalLabel,
        data: JSON.stringify(input.data),
        shared: input.shared,
        shared_at: input.shared ? tx.fn.now() : null,
        ...attachmentColumns(input.attachment),
        created_by_user_id: input.createdByUserId,
        created_by_name: input.createdByName,
        updated_by_user_id: input.createdByUserId,
        client_request_id: input.clientRequestId,
      })
      .returning('*')) as ClinicRecordRow[];
    return toClinicRecord(row!);
  }

  /** Live record of this client (`null` when missing, deleted or another client's). */
  async findLive(
    clinicClientId: string,
    id: string,
    tx?: Knex.Transaction,
  ): Promise<ClinicRecord | null> {
    const row = (await this.q(tx)
      .where({ id, clinic_client_id: clinicClientId })
      .whereNull('deleted_at')
      .first()) as ClinicRecordRow | undefined;
    return row ? toClinicRecord(row) : null;
  }

  async lockLive(
    clinicClientId: string,
    id: string,
    tx: Knex.Transaction,
  ): Promise<ClinicRecord | null> {
    const row = (await this.q(tx)
      .where({ id, clinic_client_id: clinicClientId })
      .whereNull('deleted_at')
      .forUpdate()
      .first()) as ClinicRecordRow | undefined;
    return row ? toClinicRecord(row) : null;
  }

  async findByRequestId(
    organizationId: string,
    clientRequestId: string,
    tx?: Knex.Transaction,
  ): Promise<ClinicRecord | null> {
    const row = (await this.q(tx)
      .where({ organization_id: organizationId, client_request_id: clientRequestId })
      .first()) as ClinicRecordRow | undefined;
    return row ? toClinicRecord(row) : null;
  }

  async update(
    id: string,
    patch: ClinicRecordPatch,
    becameShared: boolean,
    tx: Knex.Transaction,
  ): Promise<ClinicRecord> {
    const cols: Record<string, unknown> = {
      updated_by_user_id: patch.updatedByUserId,
      updated_at: tx.fn.now(),
      version: tx.raw('version + 1'),
    };
    const map: Record<string, string> = {
      title: 'title',
      details: 'details',
      date: 'record_date',
      time: 'record_time',
      reminderDate: 'reminder_date',
      status: 'status',
      headCount: 'head_count',
      animalRecordId: 'animal_record_id',
      animalLabel: 'animal_label',
      shared: 'shared',
      createdByName: 'created_by_name',
      clientRequestId: 'client_request_id',
    };
    for (const [k, col] of Object.entries(map)) {
      const v = (patch as Record<string, unknown>)[k];
      if (v !== undefined) cols[col] = v;
    }
    if (patch.data !== undefined) cols.data = JSON.stringify(patch.data);
    Object.assign(cols, attachmentColumns(patch.attachment));
    if (becameShared) cols.shared_at = tx.fn.now();
    const [row] = (await this.q(tx).where({ id }).update(cols).returning('*')) as ClinicRecordRow[];
    return toClinicRecord(row!);
  }

  async softDelete(id: string, actorUserId: string, tx: Knex.Transaction): Promise<void> {
    await this.q(tx)
      .where({ id })
      .update({
        deleted_at: tx.fn.now(),
        deleted_by_user_id: actorUserId,
        updated_at: tx.fn.now(),
        version: tx.raw('version + 1'),
      });
  }

  async list(
    clinicClientId: string,
    section: ClinicRecordSection,
    page: number,
    pageSize: number,
    viewer?: ViewerScope,
  ): Promise<{ items: ClinicRecord[]; total: number }> {
    const base = () => {
      const qb = this.db(TABLE)
        .where({ clinic_client_id: clinicClientId, section })
        .whereNull('deleted_at');
      if (viewer) this.applyViewer(qb, viewer);
      return qb;
    };
    const [{ count }] = (await base().count({ count: '*' })) as [{ count: string }];
    const qb = base();
    // Design: appointments / reminders by date + time ("v27-schedule"); every
    // other list newest entry first (`records.unshift`).
    if (section === 'appoint' || section === 'remind') {
      qb.orderBy('record_date', 'asc')
        .orderByRaw('record_time ASC NULLS FIRST')
        .orderBy('created_at', 'asc');
    } else {
      qb.orderBy('created_at', 'desc');
    }
    qb.orderBy('id', 'asc');
    const rows = (await qb.limit(pageSize).offset((page - 1) * pageSize)) as ClinicRecordRow[];
    return { items: rows.map(toClinicRecord), total: Number(count) };
  }

  async stats(
    clinicClientId: string,
    section: ClinicRecordSection,
    today: string,
    viewer?: ViewerScope,
  ): Promise<SectionStats> {
    const finished = FINISHED_STATUSES.map((s) => `'${s}'`).join(',');
    const qb = this.db(TABLE)
      .where({ clinic_client_id: clinicClientId, section })
      .whereNull('deleted_at')
      .select(
        this.db.raw('count(*)::int AS total'),
        this.db.raw('count(*) FILTER (WHERE shared)::int AS shared'),
        this.db.raw('count(*) FILTER (WHERE attachment_key IS NOT NULL)::int AS with_attachment'),
        this.db.raw('COALESCE(sum(head_count), 0)::int AS head_count'),
        this.db.raw('count(*) FILTER (WHERE reminder_date >= ?)::int AS upcoming_doses', [today]),
        this.db.raw(
          `count(*) FILTER (WHERE status IS NULL OR status NOT IN (${finished}))::int AS active`,
        ),
        this.db.raw(
          `count(*) FILTER (WHERE (status IS NULL OR status NOT IN (${finished})) AND record_date >= ?)::int AS upcoming`,
          [today],
        ),
        this.db.raw(`count(*) FILTER (WHERE status IN ('COMPLETED', 'DONE'))::int AS completed`),
        this.db.raw(`count(*) FILTER (WHERE status = 'PENDING')::int AS pending`),
        this.db.raw(
          `count(*) FILTER (WHERE data->>'priority' IN ('IMPORTANT', 'URGENT'))::int AS important`,
        ),
      );
    if (viewer) this.applyViewer(qb, viewer);
    const r = (await qb.first()) as Record<string, number>;
    return {
      total: r.total ?? 0,
      shared: r.shared ?? 0,
      withAttachment: r.with_attachment ?? 0,
      headCount: r.head_count ?? 0,
      upcomingDoses: r.upcoming_doses ?? 0,
      active: r.active ?? 0,
      upcoming: r.upcoming ?? 0,
      completed: r.completed ?? 0,
      pending: r.pending ?? 0,
      important: r.important ?? 0,
    };
  }

  /** Live "animals" records of a client — the herd picker (title only). */
  async listAnimals(
    clinicClientId: string,
  ): Promise<Array<{ id: string; title: string; headCount: number | null }>> {
    const rows = await this.db(TABLE)
      .where({ clinic_client_id: clinicClientId, section: 'animals' })
      .whereNull('deleted_at')
      .orderBy('created_at', 'desc')
      .limit(500)
      .select('id', 'title', 'head_count');
    return rows.map((r) => ({ id: r.id, title: r.title, headCount: r.head_count }));
  }

  /** Clinic-wide labs (breeders + fields), newest sample first. */
  async listLabs(
    organizationId: string,
    filter: {
      status?: string;
      kind?: ClinicClientKind;
      search?: string;
      includeArchived: boolean;
      page: number;
      pageSize: number;
    },
  ): Promise<{
    items: Array<{
      record: ClinicRecord;
      client: { id: string; kind: ClinicClientKind; name: string; archived: boolean };
    }>;
    total: number;
  }> {
    const base = () => {
      const qb = this.db(`${TABLE} as r`)
        .join('clinic_clients as c', 'c.id', 'r.clinic_client_id')
        .where('r.organization_id', organizationId)
        .where('r.section', 'lab')
        .whereNull('r.deleted_at');
      if (filter.status) qb.where('r.status', filter.status);
      if (filter.kind) qb.where('c.kind', filter.kind);
      if (!filter.includeArchived) qb.whereNull('c.archived_at');
      if (filter.search)
        whereTextSearch(qb, filter.search, { columns: ['r.title', 'c.display_name'] });
      return qb;
    };
    const [{ count }] = (await base().count({ count: '*' })) as [{ count: string }];
    const rows = (await base()
      .select('r.*', 'c.kind as c_kind', 'c.display_name as c_name', 'c.archived_at as c_archived')
      .orderBy('r.record_date', 'desc')
      .orderBy('r.created_at', 'desc')
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize)) as Array<
      ClinicRecordRow & { c_kind: string; c_name: string; c_archived: Date | null }
    >;
    return {
      items: rows.map((row) => ({
        record: toClinicRecord(row),
        client: {
          id: row.clinic_client_id,
          kind: row.c_kind as ClinicClientKind,
          name: row.c_name,
          archived: !!row.c_archived,
        },
      })),
      total: Number(count),
    };
  }

  /** Appointments / reminders of active clients, not finished, dated today … until. */
  async listDue(
    organizationId: string,
    today: string,
    until: string,
  ): Promise<
    Array<{ record: ClinicRecord; client: { id: string; kind: ClinicClientKind; name: string } }>
  > {
    const finished = [...FINISHED_STATUSES];
    const rows = (await this.db(`${TABLE} as r`)
      .join('clinic_clients as c', 'c.id', 'r.clinic_client_id')
      .where('r.organization_id', organizationId)
      .whereIn('r.section', ['appoint', 'remind'])
      .whereNull('r.deleted_at')
      .whereNull('c.archived_at')
      .whereBetween('r.record_date', [today, until])
      .where((w) => {
        void w.whereNull('r.status').orWhereNotIn('r.status', finished);
      })
      .select('r.*', 'c.kind as c_kind', 'c.display_name as c_name')
      .orderBy('r.record_date', 'asc')
      .orderByRaw('r.record_time ASC NULLS FIRST')
      .limit(200)) as Array<ClinicRecordRow & { c_kind: string; c_name: string }>;
    return rows.map((row) => ({
      record: toClinicRecord(row),
      client: {
        id: row.clinic_client_id,
        kind: row.c_kind as ClinicClientKind,
        name: row.c_name,
      },
    }));
  }

  /**
   * Client viewer counters for the given sections: records shared after the
   * section was last opened, and unfinished appointments / reminders / next
   * doses due within [today, until] (the design's 7-day window).
   */
  async viewerCounters(
    clinicClientId: string,
    userId: string,
    sections: ClinicRecordSection[],
    scope: ViewerScope,
    today: string,
    until: string,
  ): Promise<Array<{ section: ClinicRecordSection; unread: number; due: number; total: number }>> {
    if (sections.length === 0) return [];
    const finished = FINISHED_STATUSES.map((s) => `'${s}'`).join(',');
    const qb = this.db(TABLE)
      .leftJoin(READS, function joinReads() {
        this.on(`${READS}.clinic_client_id`, '=', `${TABLE}.clinic_client_id`)
          .andOn(`${READS}.section`, '=', `${TABLE}.section`)
          .andOnVal(`${READS}.user_id`, '=', userId);
      })
      .where(`${TABLE}.clinic_client_id`, clinicClientId)
      .whereIn(`${TABLE}.section`, sections)
      .whereNull(`${TABLE}.deleted_at`)
      .groupBy(`${TABLE}.section`)
      .select(
        `${TABLE}.section as section`,
        // Every record the viewer can see in the section (the org card's count).
        this.db.raw('count(*)::int AS total'),
        this.db.raw(
          `count(*) FILTER (WHERE ${READS}.last_read_at IS NULL OR ${TABLE}.shared_at > ${READS}.last_read_at)::int AS unread`,
        ),
        this.db.raw(
          `count(*) FILTER (WHERE (${TABLE}.status IS NULL OR ${TABLE}.status NOT IN (${finished})) AND (
             (${TABLE}.section = 'vacc' AND ${TABLE}.reminder_date BETWEEN ? AND ?) OR
             (${TABLE}.section IN ('appoint', 'remind') AND COALESCE(${TABLE}.reminder_date, ${TABLE}.record_date) BETWEEN ? AND ?)
           ))::int AS due`,
          [today, until, today, until],
        ),
      );
    this.applyViewer(qb, scope);
    const rows = (await qb) as Array<{
      section: ClinicRecordSection;
      unread: number;
      due: number;
      total: number;
    }>;
    return rows;
  }

  async markRead(
    clinicClientId: string,
    userId: string,
    section: ClinicRecordSection,
  ): Promise<void> {
    await this.db(READS)
      .insert({
        clinic_client_id: clinicClientId,
        user_id: userId,
        section,
        last_read_at: this.db.fn.now(),
      })
      .onConflict(['clinic_client_id', 'user_id', 'section'])
      .merge({ last_read_at: this.db.fn.now() });
  }
}
