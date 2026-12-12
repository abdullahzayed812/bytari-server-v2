import type { Knex } from 'knex';
import type { Logger } from 'pino';
import { BadRequestError, ConflictError, NotFoundError } from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import type { EventBus } from '../../../shared/events/index.js';
import { businessToday } from '../../../shared/time/business-date.js';
import type { AuditContext } from '../../audit/audit.types.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { ClinicClientService } from '../../clinic-clients/application/clinic-client.service.js';
import { isSectionVisibleToClient } from '../../clinic-clients/domain/clinic-client.sections.js';
import type { ClinicClient } from '../../clinic-clients/domain/clinic-client.types.js';
import {
  ACCOUNT_VIEWER_SECTIONS,
  ClientAccountAuditAction,
  ClientAccountAuditEntity,
  ClientAccountEvent,
  MAX_STATEMENT_ROWS,
  type EntryEffect,
  type EntryType,
} from '../domain/client-account.constants.js';
import type {
  AccountRow,
  AccountTotalsDTO,
  DebtorDTO,
  EntryDTO,
  EntryRow,
  OpenChargeDTO,
  OrgAccountDTO,
  StatementDTO,
  ViewerAccountDTO,
  ViewerEntryDTO,
} from '../domain/client-account.types.js';
import { fromDb, toApi } from '../domain/money.js';
import type {
  ClientAccountRepository,
  EntryListFilter,
  OpenChargeRow,
} from '../infrastructure/client-account.repository.js';

export interface ClientAccountActor {
  actorUserId: string;
  context?: AuditContext;
}

export interface PostChargeInput {
  amount: bigint;
  entryDate: string;
  description: string;
  internalNote?: string | null;
  requestId: string;
}

export interface PostPaymentInput {
  amount: bigint;
  entryDate: string;
  description?: string | null;
  internalNote?: string | null;
  requestId: string;
}

export interface ReverseInput {
  reason: string;
  requestId: string;
}

type ViewerSection = (typeof ACCOUNT_VIEWER_SECTIONS)[keyof typeof ACCOUNT_VIEWER_SECTIONS];

const OPEN_CHARGES_LIMIT = 50;
const RECENT_PAYMENTS_LIMIT = 20;

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

/** What a posting writes: the entry row + the projection deltas. */
type PostingPlan = {
  insert: {
    entryType: EntryType;
    effect: EntryEffect;
    amount: bigint;
    entryDate: string;
    description: string | null;
    internalNote: string | null;
    reversesEntryId: string | null;
  };
  delta: { charged: bigint; paid: bigint };
  audit: string;
  auditExtra?: Record<string, unknown>;
};

/**
 * Client accounts & debt ledger.
 *
 * One account per organization ↔ client relationship (`clinic_clients` row):
 * a breeder or field of a clinic, or a customer of a veterinary office. Two
 * organizations dealing with the same person therefore hold two unrelated
 * accounts — nothing here ever reads across `organization_id`.
 *
 * The ledger is append-only. Every posting, in ONE transaction:
 *   1. locks the relationship row (FOR SHARE — an archive / leave in flight
 *      waits, so a debt can't slip onto a just-archived client) and the
 *      account row (FOR UPDATE — concurrent postings on one account queue);
 *   2. validates against the locked balance (no overpayment, no negative
 *      balance from a reversal);
 *   3. appends the entry and moves the projection;
 *   4. writes the audit entry.
 * The domain event is published only after the commit, best-effort.
 *
 * Idempotency: every write carries a client-generated `requestId`
 * (unique per organization). Re-sending the same request returns the entry it
 * created; re-using the id for a different operation is a 409.
 *
 * Authorization: the routes run the centralized `authorizeOrg(...)`
 * (role ∪ supervisor grants, owner / ADMIN override) for the exact operation;
 * the service then scopes every read and write to the URL organization, so a
 * guessed id of another organization's client is a 404.
 */
export class ClientAccountService {
  private readonly log: Logger;

  constructor(
    private readonly db: Knex,
    private readonly accounts: ClientAccountRepository,
    private readonly clients: ClinicClientService,
    private readonly audit: AuditService,
    private readonly events: EventBus,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'client-account-service' });
  }

  // =====================================================================
  // organization side — reads
  // =====================================================================

  async getAccount(organizationId: string, clientId: string): Promise<OrgAccountDTO> {
    const client = await this.clients.findInClinic(organizationId, clientId);
    const account = await this.accounts.findAccount(organizationId, clientId);
    const totals = this.totals(account);
    const [open, payments] = await Promise.all([
      account
        ? this.accounts.openCharges(clientId, fromDb(account.total_paid), OPEN_CHARGES_LIMIT)
        : Promise.resolve([]),
      account
        ? this.accounts.listEntries(clientId, {
            type: 'PAYMENT',
            page: 1,
            pageSize: RECENT_PAYMENTS_LIMIT,
          })
        : Promise.resolve({ items: [] as EntryRow[], total: 0 }),
    ]);
    return {
      clientId,
      client: {
        id: client.id,
        kind: client.kind,
        displayName: await this.displayNameOf(organizationId, client),
        linkStatus: client.linkStatus,
        archived: !!client.archivedAt,
      },
      acceptsCharges: this.acceptsCharges(client),
      ...totals,
      openCharges: open.map((r) => this.toOpenCharge(r)),
      recentPayments: payments.items.map((r) => this.toEntryDTO(r)),
    };
  }

  async listEntries(
    organizationId: string,
    clientId: string,
    filter: Omit<EntryListFilter, 'postedFrom'>,
  ): Promise<{ items: EntryDTO[]; total: number }> {
    await this.clients.findInClinic(organizationId, clientId);
    const { items, total } = await this.accounts.listEntries(clientId, filter);
    return { items: items.map((r) => this.toEntryDTO(r)), total };
  }

  async getEntry(organizationId: string, clientId: string, entryId: string): Promise<EntryDTO> {
    await this.clients.findInClinic(organizationId, clientId);
    const entry = await this.accounts.findEntry(organizationId, clientId, entryId);
    if (!entry) throw new NotFoundError('Entry not found');
    return this.toEntryDTO(entry);
  }

  async statement(
    organizationId: string,
    clientId: string,
    period: { from?: string; to?: string },
  ): Promise<StatementDTO> {
    await this.clients.findInClinic(organizationId, clientId);
    const account = await this.accounts.findAccount(organizationId, clientId);
    return this.buildStatement(clientId, account, period, null, 0n);
  }

  async debtors(
    organizationId: string,
    filter: { search?: string; page: number; pageSize: number },
  ): Promise<{ items: DebtorDTO[]; total: number }> {
    const { items, total } = await this.accounts.debtors(organizationId, filter);
    return {
      items: items.map((r) => ({
        clientId: r.client_id,
        kind: r.kind as DebtorDTO['kind'],
        displayName: r.display_name,
        phone: r.kind === 'FIELD' ? null : r.phone,
        archived: !!r.archived_at,
        balance: toApi(fromDb(r.balance)),
        lastEntryAt: r.last_entry_at?.toISOString() ?? null,
      })),
      total,
    };
  }

  async summary(
    organizationId: string,
  ): Promise<{ currency: 'IQD'; totalOutstanding: string; debtorCount: number }> {
    const s = await this.accounts.outstandingSummary(organizationId);
    return {
      currency: 'IQD',
      totalOutstanding: toApi(s.totalOutstanding),
      debtorCount: s.debtorCount,
    };
  }

  // =====================================================================
  // organization side — postings
  // =====================================================================

  /** "دين جديد" — the client owes `amount`. Refused for a closed relationship. */
  async postCharge(
    organizationId: string,
    clientId: string,
    input: PostChargeInput,
    actor: ClientAccountActor,
  ): Promise<{ entry: EntryDTO; created: boolean }> {
    this.assertEntryDate(input.entryDate);
    return this.postIdempotent(
      organizationId,
      clientId,
      input.requestId,
      'CHARGE',
      input.amount,
      actor,
      (_tx, client) => {
        if (!this.acceptsCharges(client)) {
          throw new ConflictError('This client takes no new debt (archived or left)', {
            code: ErrorCode.CLIENT_ACCOUNT_CLOSED,
          });
        }
        return {
          insert: {
            entryType: 'CHARGE',
            effect: 'DEBIT',
            amount: input.amount,
            entryDate: input.entryDate,
            description: input.description.trim(),
            internalNote: input.internalNote?.trim() || null,
            reversesEntryId: null,
          },
          delta: { charged: input.amount, paid: 0n },
          audit: ClientAccountAuditAction.CHARGE_RECORDED,
        };
      },
    );
  }

  /**
   * "تسجيل تسديد" — full or partial. The design: "أدخل مبلغاً موجباً لا يتجاوز
   * الدين الحالي" — never more than the (locked) balance. Collecting an existing
   * debt stays possible after the relationship was archived or left.
   */
  async postPayment(
    organizationId: string,
    clientId: string,
    input: PostPaymentInput,
    actor: ClientAccountActor,
  ): Promise<{ entry: EntryDTO; created: boolean }> {
    this.assertEntryDate(input.entryDate);
    return this.postIdempotent(
      organizationId,
      clientId,
      input.requestId,
      'PAYMENT',
      input.amount,
      actor,
      (_tx, client, account) => {
        this.assertHasLedger(client);
        const balance = fromDb(account.balance);
        if (input.amount > balance) {
          throw new ConflictError('The payment exceeds the outstanding balance', {
            code: ErrorCode.CLIENT_ACCOUNT_OVERPAYMENT,
            details: [{ path: 'amount', message: toApi(balance), rule: 'maxBalance' }],
          });
        }
        return {
          insert: {
            entryType: 'PAYMENT',
            effect: 'CREDIT',
            amount: input.amount,
            entryDate: input.entryDate,
            description: input.description?.trim() || null,
            internalNote: input.internalNote?.trim() || null,
            reversesEntryId: null,
          },
          delta: { charged: 0n, paid: input.amount },
          audit: ClientAccountAuditAction.PAYMENT_RECORDED,
        };
      },
    );
  }

  /**
   * Correct a posted entry without touching it: a REVERSAL of the same amount
   * and opposite effect, linked to it (at most one, ever). A reversal is not
   * itself reversible — post a new entry instead. Reversing a charge that
   * payments already cover would make the balance negative, so it is refused
   * until those payments are reversed (no silent credit balance).
   */
  async reverse(
    organizationId: string,
    clientId: string,
    entryId: string,
    input: ReverseInput,
    actor: ClientAccountActor,
  ): Promise<{ entry: EntryDTO; created: boolean }> {
    const prior = await this.accounts.findByRequestId(organizationId, input.requestId);
    if (prior)
      return { entry: this.replayed(prior, clientId, 'REVERSAL', null, entryId), created: false };

    const target = await this.accounts.findEntry(organizationId, clientId, entryId);
    if (!target) throw new NotFoundError('Entry not found');
    const amount = fromDb(target.amount);
    return this.postIdempotent(
      organizationId,
      clientId,
      input.requestId,
      'REVERSAL',
      amount,
      actor,
      async (tx, _client, account) => {
        const locked = await this.accounts.findEntry(organizationId, clientId, entryId, tx);
        if (!locked) throw new NotFoundError('Entry not found');
        if (locked.entry_type === 'REVERSAL' || locked.reversed_by_entry_id) {
          throw new ConflictError('This entry was already reversed or is a reversal', {
            code: ErrorCode.CLIENT_ACCOUNT_ALREADY_REVERSED,
          });
        }
        const effect: EntryEffect = locked.effect === 'DEBIT' ? 'CREDIT' : 'DEBIT';
        if (locked.entry_type === 'CHARGE' && fromDb(account.balance) < amount) {
          throw new ConflictError('Reverse the payments covering this debt first', {
            code: ErrorCode.CLIENT_ACCOUNT_REVERSAL_BLOCKED,
          });
        }
        return {
          insert: {
            entryType: 'REVERSAL',
            effect,
            amount,
            entryDate: businessToday(),
            description: null,
            internalNote: input.reason.trim(),
            reversesEntryId: locked.id,
          },
          delta:
            locked.entry_type === 'CHARGE'
              ? { charged: -amount, paid: 0n }
              : { charged: 0n, paid: -amount },
          audit: ClientAccountAuditAction.ENTRY_REVERSED,
          auditExtra: { reversedEntryType: locked.entry_type },
        };
      },
    );
  }

  // =====================================================================
  // client side ("عياداتي" / "عيادات الحقل" / "مكاتبي البيطرية")
  // =====================================================================

  /**
   * The client's own account in one relationship. Gate: a CURRENT accepted
   * link to an ACTIVE organization (`viewerAccess`), and the section shared
   * with the client. After a RE-link, entries posted before the new
   * acceptance are summarized as one carried-over balance, never listed.
   */
  async viewerAccount(userId: string, relationId: string): Promise<ViewerAccountDTO> {
    const { client, cutoff, account } = await this.viewer(
      userId,
      relationId,
      ACCOUNT_VIEWER_SECTIONS.DEBT,
    );
    const carried =
      account && cutoff ? await this.accounts.balancePostedBefore(client.id, cutoff) : 0n;
    const [open, payments, unread] = await Promise.all([
      account
        ? this.accounts.openCharges(
            client.id,
            fromDb(account.total_paid),
            OPEN_CHARGES_LIMIT,
            cutoff,
          )
        : Promise.resolve([] as OpenChargeRow[]),
      account
        ? this.accounts.listEntries(client.id, {
            type: 'PAYMENT',
            postedFrom: cutoff,
            page: 1,
            pageSize: RECENT_PAYMENTS_LIMIT,
          })
        : Promise.resolve({ items: [] as EntryRow[], total: 0 }),
      this.accounts.unreadCount(client.id, userId, cutoff),
    ]);
    const totals = await this.viewerTotals(client.id, account, cutoff);
    return {
      relationId: client.id,
      ...totals,
      openingBalance: toApi(carried),
      openCharges: open.map((r) => this.toOpenCharge(r)),
      recentPayments: payments.items.map((r) => this.toViewerEntry(r)),
      unread,
    };
  }

  async viewerPayments(
    userId: string,
    relationId: string,
    page: number,
    pageSize: number,
  ): Promise<{ items: ViewerEntryDTO[]; total: number }> {
    const { client, cutoff } = await this.viewer(
      userId,
      relationId,
      ACCOUNT_VIEWER_SECTIONS.PAYMENTS,
    );
    const { items, total } = await this.accounts.listEntries(client.id, {
      type: 'PAYMENT',
      postedFrom: cutoff,
      page,
      pageSize,
    });
    return { items: items.map((r) => this.toViewerEntry(r)), total };
  }

  async viewerStatement(
    userId: string,
    relationId: string,
    period: { from?: string; to?: string },
  ): Promise<StatementDTO> {
    const { client, cutoff, account } = await this.viewer(
      userId,
      relationId,
      ACCOUNT_VIEWER_SECTIONS.STATEMENT,
    );
    const carried =
      account && cutoff ? await this.accounts.balancePostedBefore(client.id, cutoff) : 0n;
    return this.buildStatement(client.id, account, period, cutoff, carried);
  }

  /** The viewer opened "الديون": its unread counter resets. */
  async viewerMarkRead(userId: string, relationId: string): Promise<void> {
    const { client } = await this.viewer(userId, relationId, ACCOUNT_VIEWER_SECTIONS.DEBT);
    await this.accounts.markRead(client.id, userId);
  }

  // =====================================================================
  // internals
  // =====================================================================

  private async postIdempotent(
    organizationId: string,
    clientId: string,
    requestId: string,
    type: EntryType,
    amount: bigint,
    actor: ClientAccountActor,
    build: (
      tx: Knex.Transaction,
      client: ClinicClient,
      account: AccountRow,
    ) => PostingPlan | Promise<PostingPlan>,
  ): Promise<{ entry: EntryDTO; created: boolean }> {
    const prior = await this.accounts.findByRequestId(organizationId, requestId);
    if (prior) return { entry: this.replayed(prior, clientId, type, amount), created: false };

    const authorName = (await this.clients.userDisplayName(actor.actorUserId)) ?? actor.actorUserId;
    let posted: { entry: EntryRow; client: ClinicClient };
    try {
      posted = await this.db.transaction(async (tx) => {
        const client = await this.lockClient(organizationId, clientId, tx);
        await this.accounts.ensureAccount(organizationId, clientId, tx);
        const account = await this.accounts.lockAccount(organizationId, clientId, tx);
        if (!account) throw new NotFoundError('Client not found');
        const plan = await build(tx, client, account);
        const entry = await this.accounts.post(
          {
            organizationId,
            clientId,
            ...plan.insert,
            requestId,
            createdByUserId: actor.actorUserId,
            createdByName: authorName,
          },
          plan.delta,
          tx,
        );
        const after = fromDb(account.balance) + plan.delta.charged - plan.delta.paid;
        await this.audit.record(
          {
            action: plan.audit,
            entityType: ClientAccountAuditEntity.ENTRY,
            entityId: entry.id,
            actorUserId: actor.actorUserId,
            // Amounts + ids only — never the description or the internal note.
            metadata: {
              organizationId,
              clientId,
              clientKind: client.kind,
              entryType: entry.entry_type,
              effect: entry.effect,
              amount: toApi(fromDb(entry.amount)),
              currency: 'IQD',
              entryDate: entry.entry_date,
              balanceBefore: toApi(fromDb(account.balance)),
              balanceAfter: toApi(after),
              ...(entry.reverses_entry_id ? { reversesEntryId: entry.reverses_entry_id } : {}),
              ...(plan.auditExtra ?? {}),
            },
            context: actor.context,
          },
          tx,
        );
        return { entry, client };
      });
    } catch (err) {
      // A concurrent retry of the same request won the insert.
      if (isUniqueViolation(err)) {
        const again = await this.accounts.findByRequestId(organizationId, requestId);
        if (again) return { entry: this.replayed(again, clientId, type, amount), created: false };
        // The only other unique key: one reversal per entry.
        throw new ConflictError('This entry was already reversed', {
          code: ErrorCode.CLIENT_ACCOUNT_ALREADY_REVERSED,
        });
      }
      throw err;
    }
    await this.publishPosted(posted.client, posted.entry);
    const fresh = await this.accounts.findEntry(organizationId, clientId, posted.entry.id);
    return { entry: this.toEntryDTO(fresh ?? posted.entry), created: true };
  }

  /** A replayed request must be the same operation on the same account. */
  private replayed(
    prior: EntryRow,
    clientId: string,
    type: EntryType,
    amount: bigint | null,
    reversesEntryId?: string,
  ): EntryDTO {
    const same =
      prior.client_id === clientId &&
      prior.entry_type === type &&
      (amount === null || fromDb(prior.amount) === amount) &&
      (reversesEntryId === undefined || prior.reverses_entry_id === reversesEntryId);
    if (!same) {
      throw new ConflictError('This request id was already used for another operation', {
        code: ErrorCode.CLIENT_ACCOUNT_REQUEST_REUSED,
      });
    }
    return this.toEntryDTO(prior);
  }

  /**
   * Lock the relationship row (FOR SHARE) inside the posting transaction and
   * read it — scoped to the organization, so another org's id is a 404.
   */
  private async lockClient(
    organizationId: string,
    clientId: string,
    tx: Knex.Transaction,
  ): Promise<ClinicClient> {
    const rows: Array<{ id: string }> = await tx('clinic_clients')
      .where({ id: clientId, organization_id: organizationId })
      .forShare()
      .select('id');
    if (!rows[0]) throw new NotFoundError('Client not found');
    return this.clients.findInClinic(organizationId, clientId);
  }

  /**
   * A new debt needs an open relationship: not archived (by the organization
   * or because the client left), and — for a field — an invitation the farm
   * owner actually accepted at some point (a never-accepted field is only an
   * invitation, not a client).
   */
  private acceptsCharges(c: ClinicClient): boolean {
    if (c.archivedAt || c.linkStatus === 'LEFT' || c.linkStatus === 'DECLINED') return false;
    if (c.kind === 'FIELD' && !c.firstLinkedAt) return false;
    return true;
  }

  /** Payments / reversals need a relationship that can hold a ledger at all. */
  private assertHasLedger(c: ClinicClient): void {
    if (c.kind === 'FIELD' && !c.firstLinkedAt) {
      throw new ConflictError('A field invitation that was never accepted has no account', {
        code: ErrorCode.CLIENT_ACCOUNT_CLOSED,
      });
    }
  }

  private assertEntryDate(entryDate: string): void {
    if (entryDate > businessToday()) {
      throw new BadRequestError('The date cannot be in the future', {
        details: [{ path: 'entryDate', message: 'future', rule: 'maxToday' }],
      });
    }
  }

  private async viewer(
    userId: string,
    relationId: string,
    section: ViewerSection,
  ): Promise<{ client: ClinicClient; cutoff: Date | null; account: AccountRow | null }> {
    // `sections` is already the viewer's (shared, unlocked) list — check it as is:
    // re-normalizing it would re-add the hidden sections with their defaults.
    const { client, sections } = await this.clients.viewerAccess(userId, relationId);
    if (!sections.some((s) => s.key === section)) {
      throw new NotFoundError('Section not shared');
    }
    const account = await this.accounts.findAccount(client.organizationId, client.id);
    return { client, cutoff: client.sharedHistoryFrom, account };
  }

  private totals(account: AccountRow | null): AccountTotalsDTO {
    return {
      currency: 'IQD',
      totalCharged: toApi(fromDb(account?.total_charged)),
      totalPaid: toApi(fromDb(account?.total_paid)),
      balance: toApi(fromDb(account?.balance)),
      entryCount: account?.entry_count ?? 0,
      lastEntryAt: account?.last_entry_at?.toISOString() ?? null,
    };
  }

  /** The viewer's totals cover only the visible history; the balance is always the real one. */
  private async viewerTotals(
    clientId: string,
    account: AccountRow | null,
    cutoff: Date | null,
  ): Promise<AccountTotalsDTO> {
    const base = this.totals(account);
    if (!account || !cutoff) return base;
    const visible = await this.accounts.listEntries(clientId, {
      postedFrom: cutoff,
      page: 1,
      pageSize: 1,
    });
    // Charged / paid since the cutoff = the visible postings, net of their reversals.
    const sums = await this.accounts.totalsPostedFrom(clientId, cutoff);
    return {
      ...base,
      totalCharged: toApi(sums.charged),
      totalPaid: toApi(sums.paid),
      entryCount: visible.total,
    };
  }

  private async buildStatement(
    clientId: string,
    account: AccountRow | null,
    period: { from?: string; to?: string },
    cutoff: Date | null,
    carried: bigint,
  ): Promise<StatementDTO> {
    const from = period.from ?? null;
    const to = period.to ?? null;
    if (from && to && from > to) {
      throw new BadRequestError('The period is not valid', {
        details: [{ path: 'from', message: 'after to', rule: 'period' }],
      });
    }
    const current = fromDb(account?.balance);
    if (!account) {
      return {
        currency: 'IQD',
        from,
        to,
        openingBalance: '0',
        closingBalance: '0',
        currentBalance: '0',
        rows: [],
        truncated: false,
      };
    }
    const st = await this.accounts.statement(clientId, {
      from,
      to,
      postedFrom: cutoff,
      limit: MAX_STATEMENT_ROWS,
    });
    const opening = carried + st.opening;
    const truncated = st.rows.length > MAX_STATEMENT_ROWS;
    const rows = st.rows.slice(0, MAX_STATEMENT_ROWS).map((r) => ({
      entryId: r.id,
      entryDate: r.entry_date,
      type: r.entry_type,
      description: r.description,
      reversesEntryId: r.reverses_entry_id,
      debit: toApi(fromDb(r.debit)),
      credit: toApi(fromDb(r.credit)),
      balance: toApi(opening + fromDb(r.cum)),
    }));
    return {
      currency: 'IQD',
      from,
      to,
      openingBalance: toApi(opening),
      closingBalance: toApi(opening + st.periodTotal),
      currentBalance: toApi(current),
      rows,
      truncated,
    };
  }

  private async displayNameOf(organizationId: string, client: ClinicClient): Promise<string> {
    if (client.kind !== 'FIELD') return client.displayName;
    try {
      return (await this.clients.get(organizationId, client.id)).displayName;
    } catch {
      return client.displayName;
    }
  }

  /**
   * After commit: tell the linked client their account changed — only when
   * the account is really visible to them (current link, "الديون" shared).
   * Ids only; amounts and text never travel in a push.
   */
  private async publishPosted(client: ClinicClient, entry: EntryRow): Promise<void> {
    try {
      const targetUserId = await this.clients.currentClientUserId(client);
      if (!targetUserId) return;
      const sections = await this.clients.sectionsFor(client);
      if (!isSectionVisibleToClient(client.kind, sections, ACCOUNT_VIEWER_SECTIONS.DEBT)) return;
      this.events.publish(ClientAccountEvent.ENTRY_POSTED, {
        relationId: client.id,
        organizationId: client.organizationId,
        kind: client.kind,
        farmOrganizationId: client.farmOrganizationId,
        entryId: entry.id,
        entryType: entry.entry_type,
        targetUserId,
      });
    } catch (err) {
      this.log.error({ err, entryId: entry.id }, 'failed to publish client account event');
    }
  }

  private toOpenCharge(r: OpenChargeRow): OpenChargeDTO {
    return {
      entryId: r.id,
      entryDate: r.entry_date,
      description: r.description,
      amount: toApi(fromDb(r.amount)),
      remaining: toApi(fromDb(r.remaining)),
    };
  }

  private toEntryDTO(r: EntryRow): EntryDTO {
    return {
      id: r.id,
      type: r.entry_type,
      effect: r.effect,
      amount: toApi(fromDb(r.amount)),
      currency: 'IQD',
      entryDate: r.entry_date,
      description: r.description,
      internalNote: r.internal_note,
      reversesEntryId: r.reverses_entry_id,
      reversedByEntryId: r.reversed_by_entry_id ?? null,
      createdByName: r.created_by_name,
      createdAt: r.created_at.toISOString(),
    };
  }

  private toViewerEntry(r: EntryRow): ViewerEntryDTO {
    return {
      id: r.id,
      type: r.entry_type,
      effect: r.effect,
      amount: toApi(fromDb(r.amount)),
      currency: 'IQD',
      entryDate: r.entry_date,
      description: r.description,
      reversesEntryId: r.reverses_entry_id,
      reversed: !!r.reversed_by_entry_id,
      createdAt: r.created_at.toISOString(),
    };
  }
}
