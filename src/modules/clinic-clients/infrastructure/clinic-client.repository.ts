import type { Knex } from 'knex';
import { whereTextSearch } from '../../../shared/database/search.js';
import type {
  ClinicClientArchiveReason,
  ClinicClientKind,
  ClinicClientLinkStatus,
} from '../domain/clinic-client.constants.js';
import type { SectionSetting } from '../domain/clinic-client.sections.js';
import {
  toClinicClient,
  type ClinicClient,
  type ClinicClientListFilter,
  type ClinicClientRow,
  type LinkedFarmRef,
  type LinkedUserRef,
} from '../domain/clinic-client.types.js';

const TABLE = 'clinic_clients';
const DEFAULTS_TABLE = 'clinic_client_section_defaults';

export interface ClinicClientInsert {
  organizationId: string;
  kind: ClinicClientKind;
  displayName: string;
  phone: string | null;
  address: string | null;
  animalTypes: string | null;
  customerType?: string | null;
  clinicNote: string | null;
  linkedUserId: string | null;
  farmOrganizationId: string | null;
  linkStatus: ClinicClientLinkStatus;
  linkRequestedAt: Date | null;
  /** Set when the row is created already LINKED (linking needs no acceptance). */
  linkRespondedAt?: Date | null;
  firstLinkedAt?: Date | null;
  createdByUserId: string;
}

export interface ClinicClientPatch {
  displayName?: string;
  phone?: string | null;
  address?: string | null;
  animalTypes?: string | null;
  customerType?: string | null;
  clinicNote?: string | null;
  photoKey?: string | null;
  linkedUserId?: string | null;
  linkStatus?: ClinicClientLinkStatus;
  linkRequestedAt?: Date | null;
  linkRespondedAt?: Date | null;
  leftAt?: Date | null;
  archivedAt?: Date | null;
  archivedByUserId?: string | null;
  archiveReason?: ClinicClientArchiveReason | null;
  sections?: SectionSetting[] | null;
  firstLinkedAt?: Date | null;
  sharedHistoryFrom?: Date | null;
  fieldManageAllowed?: boolean;
  fieldManageAllowedAt?: Date | null;
}

const PATCH_COLUMNS: Record<keyof ClinicClientPatch, string> = {
  firstLinkedAt: 'first_linked_at',
  sharedHistoryFrom: 'shared_history_from',
  displayName: 'display_name',
  phone: 'phone',
  address: 'address',
  animalTypes: 'animal_types',
  customerType: 'customer_type',
  clinicNote: 'clinic_note',
  photoKey: 'photo_key',
  linkedUserId: 'linked_user_id',
  linkStatus: 'link_status',
  linkRequestedAt: 'link_requested_at',
  linkRespondedAt: 'link_responded_at',
  leftAt: 'left_at',
  archivedAt: 'archived_at',
  archivedByUserId: 'archived_by_user_id',
  archiveReason: 'archive_reason',
  sections: 'sections',
  fieldManageAllowed: 'field_manage_allowed',
  fieldManageAllowedAt: 'field_manage_allowed_at',
};

/** An account the clinic may ask to link — minimal identity only. */
export interface AccountCandidate {
  id: string;
  name: string;
  phone: string | null;
  /** The user's public ID ("ID: …"), shown so staff can confirm the match. */
  publicCode: string;
}

export class ClinicClientRepository {
  constructor(private readonly db: Knex) {}

  private conn(trx?: Knex.Transaction): Knex | Knex.Transaction {
    return trx ?? this.db;
  }

  async insert(input: ClinicClientInsert, trx?: Knex.Transaction): Promise<ClinicClient> {
    const [row] = await this.conn(trx)(TABLE)
      .insert({
        organization_id: input.organizationId,
        kind: input.kind,
        display_name: input.displayName,
        phone: input.phone,
        address: input.address,
        animal_types: input.animalTypes,
        customer_type: input.customerType ?? null,
        clinic_note: input.clinicNote,
        linked_user_id: input.linkedUserId,
        farm_organization_id: input.farmOrganizationId,
        link_status: input.linkStatus,
        link_requested_at: input.linkRequestedAt,
        link_responded_at: input.linkRespondedAt ?? null,
        first_linked_at: input.firstLinkedAt ?? null,
        created_by_user_id: input.createdByUserId,
      })
      .returning('*');
    return toClinicClient(row as ClinicClientRow);
  }

  async update(
    id: string,
    patch: ClinicClientPatch,
    trx?: Knex.Transaction,
  ): Promise<ClinicClient> {
    const data: Record<string, unknown> = { updated_at: this.db.fn.now() };
    for (const [k, col] of Object.entries(PATCH_COLUMNS)) {
      const v = patch[k as keyof ClinicClientPatch];
      if (v === undefined) continue;
      data[col] = k === 'sections' && v !== null ? JSON.stringify(v) : v;
    }
    const [row] = await this.conn(trx)(TABLE).where({ id }).update(data).returning('*');
    return toClinicClient(row as ClinicClientRow);
  }

  async findById(id: string, trx?: Knex.Transaction): Promise<ClinicClient | null> {
    const row = await this.conn(trx)(TABLE).where({ id }).first();
    return row ? toClinicClient(row as ClinicClientRow) : null;
  }

  /** Row lock for a state transition (link response / leave / archive). */
  async findByIdForUpdate(id: string, trx: Knex.Transaction): Promise<ClinicClient | null> {
    const row = await trx(TABLE).where({ id }).forUpdate().first();
    return row ? toClinicClient(row as ClinicClientRow) : null;
  }

  async findInOrganization(organizationId: string, id: string): Promise<ClinicClient | null> {
    const row = await this.db(TABLE).where({ id, organization_id: organizationId }).first();
    return row ? toClinicClient(row as ClinicClientRow) : null;
  }

  /**
   * Another CUSTOMER file of this office with the same phone — its own phone
   * (compared on subscriber digits) or its linked account's (E.164) — any
   * archive state. Null below 7 digits.
   */
  async findCustomerByPhone(
    organizationId: string,
    localDigits: string,
    e164: string[],
  ): Promise<{ id: string; archived: boolean } | null> {
    if (localDigits.length < 7) return null;
    const row: { id: string; archived_at: Date | null } | undefined = await this.db(
      'clinic_clients as c',
    )
      .leftJoin('users as u', 'u.id', 'c.linked_user_id')
      .where({ 'c.organization_id': organizationId, 'c.kind': 'CUSTOMER' })
      .where((w) => {
        void w.whereRaw(
          `regexp_replace(regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g'), '^(00964|964|0)', '') = ?`,
          [localDigits],
        );
        if (e164.length > 0) {
          void w.orWhere((x) => {
            void x.whereIn('u.phone', e164).where('c.link_status', 'LINKED');
          });
        }
      })
      .orderByRaw('c.archived_at NULLS FIRST')
      .first('c.id', 'c.archived_at');
    return row ? { id: row.id, archived: row.archived_at !== null } : null;
  }

  async findByOrgAndUser(
    organizationId: string,
    userId: string,
    trx?: Knex.Transaction,
  ): Promise<ClinicClient | null> {
    const row = await this.conn(trx)(TABLE)
      .where({ organization_id: organizationId, linked_user_id: userId })
      .first();
    return row ? toClinicClient(row as ClinicClientRow) : null;
  }

  async findByOrgAndFarm(
    organizationId: string,
    farmOrganizationId: string,
    trx?: Knex.Transaction,
  ): Promise<ClinicClient | null> {
    const row = await this.conn(trx)(TABLE)
      .where({ organization_id: organizationId, farm_organization_id: farmOrganizationId })
      .first();
    return row ? toClinicClient(row as ClinicClientRow) : null;
  }

  async list(
    organizationId: string,
    filter: ClinicClientListFilter,
  ): Promise<{ items: ClinicClient[]; total: number }> {
    const base = this.db(`${TABLE} as cc`)
      .leftJoin('organizations as fo', 'fo.id', 'cc.farm_organization_id')
      .leftJoin('farm_details as fd', 'fd.organization_id', 'cc.farm_organization_id')
      // The linked account's public ID ("ID: …" / its QR) finds the file — only
      // while LINKED, the same rule that exposes `linkedUser.publicCode`.
      .leftJoin('users as lu', function linkedUser() {
        void this.on('lu.id', '=', 'cc.linked_user_id').andOnVal('cc.link_status', '=', 'LINKED');
      })
      .where('cc.organization_id', organizationId)
      .andWhere('cc.kind', filter.kind);
    if (filter.archived) void base.whereNotNull('cc.archived_at');
    else void base.whereNull('cc.archived_at');
    whereTextSearch(base, filter.search, {
      columns: [
        'cc.display_name',
        'cc.phone',
        'cc.address',
        'cc.animal_types',
        'cc.customer_type',
        'fo.name',
        'fd.public_code',
        'fd.contact_phone',
        'lu.public_code',
      ],
      ids: ['cc.id', 'cc.linked_user_id', 'cc.farm_organization_id'],
    });
    const counted = await base.clone().clearSelect().count<{ count: string }[]>('* as count');
    const count = counted[0]?.count ?? '0';
    const rows = await base
      .select('cc.*')
      .orderBy('cc.created_at', 'desc')
      .orderBy('cc.id', 'desc')
      .limit(filter.pageSize)
      .offset((filter.page - 1) * filter.pageSize);
    return { items: (rows as ClinicClientRow[]).map(toClinicClient), total: Number(count) };
  }

  /** Non-archived counts per kind — the dashboard info card. */
  async countActive(organizationId: string): Promise<{
    breeders: number;
    fields: number;
    customers: number;
    linkedCustomers: number;
    archivedCustomers: number;
  }> {
    const extra = (await this.db(TABLE)
      .where({ organization_id: organizationId, kind: 'CUSTOMER' })
      .select(
        this.db.raw(
          `count(*) FILTER (WHERE archived_at IS NULL AND link_status = 'LINKED')::int AS linked`,
        ),
        this.db.raw('count(*) FILTER (WHERE archived_at IS NOT NULL)::int AS archived'),
      )
      .first()) as { linked: number; archived: number } | undefined;
    const rows = await this.db(TABLE)
      .where({ organization_id: organizationId })
      .whereNull('archived_at')
      .groupBy('kind')
      .select('kind')
      .count<{ kind: string; count: string }[]>('* as count');
    const by = new Map(rows.map((r) => [r.kind, Number(r.count)]));
    return {
      breeders: by.get('BREEDER') ?? 0,
      fields: by.get('FIELD') ?? 0,
      customers: by.get('CUSTOMER') ?? 0,
      linkedCustomers: Number(extra?.linked ?? 0),
      archivedCustomers: Number(extra?.archived ?? 0),
    };
  }

  /** Every relationship the user is (or was) the account of (BREEDER / CUSTOMER viewers). */
  async listForUser(
    userId: string,
    kind: 'BREEDER' | 'CUSTOMER' = 'BREEDER',
  ): Promise<ClinicClient[]> {
    const rows = await this.db(TABLE)
      .where({ linked_user_id: userId, kind })
      .whereIn('link_status', ['PENDING', 'LINKED', 'LEFT'])
      .orderBy('created_at', 'desc');
    return (rows as ClinicClientRow[]).map(toClinicClient);
  }

  /** Every relationship of the given farms (FIELD viewers). */
  async listForFarms(farmOrganizationIds: string[]): Promise<ClinicClient[]> {
    if (farmOrganizationIds.length === 0) return [];
    const rows = await this.db(TABLE)
      .whereIn('farm_organization_id', farmOrganizationIds)
      .whereIn('link_status', ['PENDING', 'LINKED', 'LEFT'])
      .orderBy('created_at', 'desc');
    return (rows as ClinicClientRow[]).map(toClinicClient);
  }

  // --- section defaults ----------------------------------------------

  async getDefaults(
    organizationId: string,
    kind: ClinicClientKind,
    trx?: Knex.Transaction,
  ): Promise<unknown> {
    const row = await this.conn(trx)(DEFAULTS_TABLE)
      .where({ organization_id: organizationId, kind })
      .first('sections');
    return (row?.sections as unknown) ?? null;
  }

  async upsertDefaults(
    organizationId: string,
    kind: ClinicClientKind,
    sections: SectionSetting[],
    userId: string,
    trx?: Knex.Transaction,
  ): Promise<void> {
    await this.conn(trx)(DEFAULTS_TABLE)
      .insert({
        organization_id: organizationId,
        kind,
        sections: JSON.stringify(sections),
        updated_by_user_id: userId,
      })
      .onConflict(['organization_id', 'kind'])
      .merge({
        sections: JSON.stringify(sections),
        updated_by_user_id: userId,
        updated_at: this.db.fn.now(),
      });
  }

  /** Apply one layout to every (non-archived or archived) client of a kind. */
  /** Pin the current default onto every card of the kind that still follows it (sections IS NULL). */
  async snapshotDefaultsOnto(
    organizationId: string,
    kind: ClinicClientKind,
    sections: SectionSetting[],
    trx?: Knex.Transaction,
  ): Promise<number> {
    return this.conn(trx)(TABLE)
      .where({ organization_id: organizationId, kind })
      .whereNull('sections')
      .update({ sections: JSON.stringify(sections), updated_at: this.db.fn.now() });
  }

  async setSectionsForAll(
    organizationId: string,
    kind: ClinicClientKind,
    sections: SectionSetting[],
    trx?: Knex.Transaction,
  ): Promise<number> {
    return this.conn(trx)(TABLE)
      .where({ organization_id: organizationId, kind })
      .update({ sections: JSON.stringify(sections), updated_at: this.db.fn.now() });
  }

  // --- lookups across modules (read-only) -----------------------------

  async findFarmByPublicCode(
    publicCode: string,
  ): Promise<(LinkedFarmRef & { status: string }) | null> {
    const row = await this.farmBase().where('fd.public_code', publicCode).first();
    return row ? toFarmRef(row as FarmRow) : null;
  }

  async findFarmsByIds(ids: string[]): Promise<Map<string, LinkedFarmRef & { status: string }>> {
    if (ids.length === 0) return new Map();
    const rows = await this.farmBase().whereIn('o.id', ids);
    return new Map((rows as FarmRow[]).map((r) => [r.id, toFarmRef(r)]));
  }

  /** The caller's own farms with their public IDs (field viewer header / picker). */
  async listOwnedFarms(userId: string): Promise<LinkedFarmRef[]> {
    const rows = await this.farmBase()
      .where('o.owner_user_id', userId)
      .whereNot('o.status', 'DEACTIVATED')
      .orderBy('o.created_at', 'asc');
    return (rows as FarmRow[]).map(toFarmRef);
  }

  /** FARM organizations the user owns (the field viewer's "my farms"). */
  async findOwnedFarmIds(userId: string): Promise<string[]> {
    const rows = await this.db('organizations')
      .where({ owner_user_id: userId, type: 'FARM' })
      .whereNot('status', 'DEACTIVATED')
      .select('id');
    return rows.map((r: { id: string }) => r.id);
  }

  async findUsersByIds(ids: string[]): Promise<
    Map<
      string,
      Omit<LinkedUserRef, 'publicCode'> & {
        phone: string | null;
        status: string;
        publicCode: string;
      }
    >
  > {
    if (ids.length === 0) return new Map();
    const rows = await this.db('users')
      .whereIn('id', ids)
      .select('id', 'first_name', 'last_name', 'phone', 'status', 'public_code');
    return new Map(
      rows.map(
        (r: {
          id: string;
          first_name: string;
          last_name: string;
          phone: string | null;
          status: string;
          public_code: string;
        }) => [
          r.id,
          {
            id: r.id,
            name: `${r.first_name} ${r.last_name}`.trim(),
            phone: r.phone,
            status: r.status,
            publicCode: r.public_code,
          },
        ],
      ),
    );
  }

  /** Whether `code` is some farm's STAFF join code (exact, as stored: upper case). */
  async isFarmJoinCode(code: string): Promise<boolean> {
    if (!code) return false;
    return Boolean(await this.db('farm_details').where('join_code', code).first('organization_id'));
  }

  /** Which entity kinds own a 7-symbol public ID (they share one alphabet). */
  async codeKinds(code: string): Promise<{ account: boolean; field: boolean; pet: boolean }> {
    const [account, field, pet] = await Promise.all([
      this.db('users').where({ public_code: code, status: 'ACTIVE' }).first('id'),
      this.db('farm_details').where({ public_code: code }).first('organization_id'),
      this.db('animals').where({ public_code: code }).first('id'),
    ]);
    return { account: Boolean(account), field: Boolean(field), pet: Boolean(pet) };
  }

  /** Exact email or phone match over ACTIVE accounts — never a fuzzy directory search. */
  async findAccount(input: {
    email?: string;
    phones?: string[];
    publicCode?: string;
  }): Promise<AccountCandidate | null> {
    const q = this.db('users').where('status', 'ACTIVE');
    if (input.publicCode) void q.where('public_code', input.publicCode);
    else if (input.email) void q.where('email', input.email);
    else if (input.phones && input.phones.length > 0) void q.whereIn('phone', input.phones);
    else return null;
    const rows = await q.select('id', 'first_name', 'last_name', 'phone', 'public_code').limit(2);
    // An ambiguous phone (shared by two accounts) resolves to nobody.
    if (rows.length !== 1) return null;
    const r = rows[0] as {
      id: string;
      first_name: string;
      last_name: string;
      phone: string | null;
      public_code: string;
    };
    return {
      id: r.id,
      name: `${r.first_name} ${r.last_name}`.trim(),
      phone: r.phone,
      publicCode: r.public_code,
    };
  }

  /** Clinic profile the client viewer shows (directory data only). */
  async findClinicsByIds(ids: string[]): Promise<
    Map<
      string,
      {
        id: string;
        name: string;
        type: string;
        address: string | null;
        phone: string | null;
        logoKey: string | null;
      }
    >
  > {
    if (ids.length === 0) return new Map();
    // A clinic's or (CUSTOMER relations) a veterinary office's directory data.
    const rows = await this.db('organizations as o')
      .leftJoin('clinic_details as cd', 'cd.organization_id', 'o.id')
      .leftJoin('veterinary_office_details as vd', 'vd.organization_id', 'o.id')
      .whereIn('o.id', ids)
      .select(
        'o.id',
        'o.name',
        'o.type',
        this.db.raw('COALESCE(cd.address, vd.address) AS address'),
        this.db.raw('COALESCE(cd.phone, vd.phone) AS phone'),
        this.db.raw('COALESCE(cd.logo_key, vd.logo_key) AS logo_key'),
      );
    return new Map(
      rows.map(
        (r: {
          id: string;
          name: string;
          type: string;
          address: string | null;
          phone: string | null;
          logo_key: string | null;
        }) => [
          r.id,
          {
            id: r.id,
            name: r.name,
            type: r.type,
            address: r.address,
            phone: r.phone,
            logoKey: r.logo_key,
          },
        ],
      ),
    );
  }

  private farmBase(): Knex.QueryBuilder {
    return this.db('organizations as o')
      .join('farm_details as fd', 'fd.organization_id', 'o.id')
      .where('o.type', 'FARM')
      .select(
        'o.id',
        'o.name',
        'o.status',
        'o.owner_user_id',
        'fd.public_code',
        'fd.farm_species',
        'fd.address',
        'fd.governorate',
        'fd.contact_phone',
        'fd.image_key',
      );
  }
}

interface FarmRow {
  id: string;
  name: string;
  status: string;
  owner_user_id: string;
  public_code: string;
  farm_species: string | null;
  address: string | null;
  governorate: string | null;
  contact_phone: string | null;
  image_key: string | null;
}

function toFarmRef(r: FarmRow): LinkedFarmRef & { status: string } {
  return {
    id: r.id,
    name: r.name,
    status: r.status,
    publicCode: r.public_code,
    species: r.farm_species,
    address: [r.governorate, r.address].filter(Boolean).join(' - ') || null,
    phone: r.contact_phone,
    ownerUserId: r.owner_user_id,
    imageKey: r.image_key,
  };
}
