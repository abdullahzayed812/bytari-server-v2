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
  DUE_CATCH_UP_DAYS,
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
  LedgerSource,
  LedgerSourceType,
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
  /** "موعد التسديد" — optional, on / after the entry date. */
  dueDate?: string | null;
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

/** A discount / write-off: lowers the debt without money; the reason is required. */
export interface PostAdjustmentInput {
  amount: bigint;
  entryDate: string;
  description?: string | null;
  reason: string;
  requestId: string;
}

export interface ReverseInput {
  reason: string;
  requestId: string;
}

type ViewerSection = (typeof ACCOUNT_VIEWER_SECTIONS)[keyof typeof ACCOUNT_VIEWER_SECTIONS];

const OPEN_CHARGES_LIMIT = 50;
const RECENT_PAYMENTS_LIMIT = 20;
/** "التسديدات اللاحقة": money received and discounts — everything that lowered the debt. */
const CREDIT_TYPES = ['PAYMENT', 'ADJUSTMENT'] as const;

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
    dueDate?: string | null;
  };
  delta: { charged: bigint; paid: bigint; adjusted: bigint };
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
    const today = businessToday();
    const [open, payments] = await Promise.all([
      account ? this.accounts.openCharges(clientId, OPEN_CHARGES_LIMIT) : Promise.resolve([]),
      account
        ? this.accounts.listEntries(clientId, {
            type: CREDIT_TYPES,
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
      openCharges: open.map((r) => this.toOpenCharge(r, today)),
      recentPayments: payments.items.map((r) => this.toEntryDTO(r)),
    };
  }

  async listEntries(
    organizationId: string,
    clientId: string,
    filter: Omit<EntryListFilter, 'postedFrom' | 'overdueOn'> & { overdue?: boolean },
  ): Promise<{ items: EntryDTO[]; total: number }> {
    await this.clients.findInClinic(organizationId, clientId);
    const { overdue, ...rest } = filter;
    const { items, total } = await this.accounts.listEntries(clientId, {
      ...rest,
      ...(overdue ? { overdueOn: businessToday() } : {}),
    });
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
    filter: { search?: string; overdue?: boolean; page: number; pageSize: number },
  ): Promise<{ items: DebtorDTO[]; total: number }> {
    const { items, total } = await this.accounts.debtors(organizationId, {
      search: filter.search,
      overdueOnly: filter.overdue,
      today: businessToday(),
      page: filter.page,
      pageSize: filter.pageSize,
    });
    return {
      items: items.map((r) => ({
        clientId: r.client_id,
        kind: r.kind as DebtorDTO['kind'],
        displayName: r.display_name,
        phone: r.kind === 'FIELD' ? null : r.phone,
        archived: !!r.archived_at,
        balance: toApi(fromDb(r.balance)),
        lastEntryAt: r.last_entry_at?.toISOString() ?? null,
        overdueAmount: toApi(fromDb(r.overdue_amount)),
        nextDueDate: r.next_due_date,
      })),
      total,
    };
  }

  async summary(organizationId: string): Promise<{
    currency: 'IQD';
    totalOutstanding: string;
    debtorCount: number;
    overdueTotal: string;
    overdueCount: number;
  }> {
    const s = await this.accounts.outstandingSummary(organizationId, businessToday());
    return {
      currency: 'IQD',
      totalOutstanding: toApi(s.totalOutstanding),
      debtorCount: s.debtorCount,
      overdueTotal: toApi(s.overdueTotal),
      overdueCount: s.overdueCount,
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
    const dueDate = input.dueDate ?? null;
    if (dueDate && dueDate < input.entryDate) {
      throw new BadRequestError('The due date cannot be before the debt date', {
        details: [{ path: 'dueDate', message: 'before entryDate', rule: 'minEntryDate' }],
      });
    }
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
            dueDate,
            description: input.description.trim(),
            internalNote: input.internalNote?.trim() || null,
            reversesEntryId: null,
          },
          delta: { charged: input.amount, paid: 0n, adjusted: 0n },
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
          delta: { charged: 0n, paid: input.amount, adjusted: 0n },
          audit: ClientAccountAuditAction.PAYMENT_RECORDED,
        };
      },
    );
  }

  /**
   * Adjustment (discount / write-off): lowers the debt without money changing
   * hands, so it never counts as "paid". Like a payment it may not exceed the
   * (locked) balance and stays possible after archive / leave; the reason is
   * required and kept as the staff-only note. Reversible like any entry.
   */
  async postAdjustment(
    organizationId: string,
    clientId: string,
    input: PostAdjustmentInput,
    actor: ClientAccountActor,
  ): Promise<{ entry: EntryDTO; created: boolean }> {
    this.assertEntryDate(input.entryDate);
    return this.postIdempotent(
      organizationId,
      clientId,
      input.requestId,
      'ADJUSTMENT',
      input.amount,
      actor,
      (_tx, client, account) => {
        this.assertHasLedger(client);
        const balance = fromDb(account.balance);
        if (input.amount > balance) {
          throw new ConflictError('The adjustment exceeds the outstanding balance', {
            code: ErrorCode.CLIENT_ACCOUNT_OVERPAYMENT,
            details: [{ path: 'amount', message: toApi(balance), rule: 'maxBalance' }],
          });
        }
        return {
          insert: {
            entryType: 'ADJUSTMENT',
            effect: 'CREDIT',
            amount: input.amount,
            entryDate: input.entryDate,
            description: input.description?.trim() || null,
            internalNote: input.reason.trim(),
            reversesEntryId: null,
          },
          delta: { charged: 0n, paid: 0n, adjusted: input.amount },
          audit: ClientAccountAuditAction.ADJUSTMENT_RECORDED,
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
        if (locked.source_type) {
          throw new ConflictError('This entry belongs to a sales receipt; record a return', {
            code: ErrorCode.CLIENT_ACCOUNT_ENTRY_SOURCED,
          });
        }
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
              ? { charged: -amount, paid: 0n, adjusted: 0n }
              : locked.entry_type === 'ADJUSTMENT'
                ? { charged: 0n, paid: 0n, adjusted: -amount }
                : { charged: 0n, paid: -amount, adjusted: 0n },
          audit: ClientAccountAuditAction.ENTRY_REVERSED,
          auditExtra: { reversedEntryType: locked.entry_type },
        };
      },
    );
  }

  // =====================================================================
  // postings owned by another module (sales receipts / returns)
  // =====================================================================

  /**
   * Post the debt of a sales receipt (CHARGE) or the debt part of a return
   * (ADJUSTMENT credit) INSIDE the sales transaction, so the receipt, the stock
   * and the ledger commit or fail together. The entry is marked with its
   * source; the generic reverse refuses it. Call {@link publishSourcedEntry}
   * after the commit.
   */
  async postSourcedInTx(
    tx: Knex.Transaction,
    organizationId: string,
    clientId: string,
    input: {
      type: Extract<EntryType, 'CHARGE' | 'ADJUSTMENT'>;
      amount: bigint;
      entryDate: string;
      dueDate?: string | null;
      description: string;
      internalNote?: string | null;
      requestId: string;
      source: { type: LedgerSourceType; id: string };
    },
    actor: ClientAccountActor,
    authorName: string,
  ): Promise<{ entry: EntryRow; client: ClinicClient }> {
    return this.postInTx(
      tx,
      organizationId,
      clientId,
      input.requestId,
      actor,
      authorName,
      (_tx, client, account) => {
        if (input.type === 'CHARGE') {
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
              dueDate: input.dueDate ?? null,
              description: input.description,
              internalNote: input.internalNote ?? null,
              reversesEntryId: null,
            },
            delta: { charged: input.amount, paid: 0n, adjusted: 0n },
            audit: ClientAccountAuditAction.CHARGE_RECORDED,
          };
        }
        this.assertHasLedger(client);
        const balance = fromDb(account.balance);
        if (input.amount > balance) {
          throw new ConflictError('The credit exceeds the outstanding balance', {
            code: ErrorCode.CLIENT_ACCOUNT_OVERPAYMENT,
            details: [{ path: 'amount', message: toApi(balance), rule: 'maxBalance' }],
          });
        }
        return {
          insert: {
            entryType: 'ADJUSTMENT',
            effect: 'CREDIT',
            amount: input.amount,
            entryDate: input.entryDate,
            description: input.description,
            internalNote: input.internalNote ?? null,
            reversesEntryId: null,
          },
          delta: { charged: 0n, paid: 0n, adjusted: input.amount },
          audit: ClientAccountAuditAction.ADJUSTMENT_RECORDED,
        };
      },
      input.source,
    );
  }

  /**
   * Outstanding balance read INSIDE a sales transaction, so it sees that
   * transaction's own earlier postings (a corrected receipt's new charge).
   * Locks in the same order as every posting (client, then account).
   */
  async balanceInTx(
    tx: Knex.Transaction,
    organizationId: string,
    clientId: string,
  ): Promise<bigint> {
    await this.lockClient(organizationId, clientId, tx);
    await this.accounts.ensureAccount(organizationId, clientId, tx);
    const account = await this.accounts.lockAccount(organizationId, clientId, tx);
    return account ? fromDb(account.balance) : 0n;
  }

  /** After the sales commit: the linked client's "account changed" push (ids only). */
  async publishSourcedEntry(client: ClinicClient, entry: EntryRow): Promise<void> {
    await this.publishPosted(client, entry);
  }

  /** Unpaid part of each charge (payments allocated oldest-first); missing → 0. */
  async remainingOfCharges(
    entryIds: string[],
    tx?: Knex.Transaction,
  ): Promise<Map<string, bigint>> {
    return this.accounts.remainingByEntryIds(entryIds, tx);
  }

  /** Outstanding balance of a client account (0 when none). */
  async balanceOf(organizationId: string, clientId: string): Promise<bigint> {
    const account = await this.accounts.findAccount(organizationId, clientId);
    return account ? fromDb(account.balance) : 0n;
  }

  // =====================================================================
  // due-day sweep
  // =====================================================================

  /**
   * Announce every open charge whose "موعد التسديد" is today (or up to
   * {@link DUE_CATCH_UP_DAYS} days ago, if the sweep missed its day): one
   * `client.account.charge.due` event per charge. The policy fans it out to
   * the organization's account staff and — only when the debt is visible to
   * them — the linked client; its source key makes every re-run a no-op.
   */
  async publishDueCharges(now: Date = new Date(), limit = 500): Promise<number> {
    const today = businessToday(now);
    const from = businessToday(new Date(now.getTime() - DUE_CATCH_UP_DAYS * 86_400_000));
    const rows = await this.accounts.dueChargesBetween(from, today, limit);
    for (const row of rows) {
      try {
        const client = await this.clients.findInClinic(row.organization_id, row.client_id);
        const targetUserId = await this.clients.currentClientUserId(client);
        const visible =
          !!targetUserId &&
          isSectionVisibleToClient(
            client.kind,
            await this.clients.sectionsFor(client),
            ACCOUNT_VIEWER_SECTIONS.DEBT,
          );
        this.events.publish(ClientAccountEvent.CHARGE_DUE, {
          organizationId: row.organization_id,
          relationId: row.client_id,
          kind: client.kind,
          farmOrganizationId: client.farmOrganizationId,
          entryId: row.id,
          dueDate: row.due_date,
          targetUserId: visible ? targetUserId : null,
        });
      } catch (err) {
        this.log.error({ err, entryId: row.id }, 'failed to publish a due charge');
      }
    }
    return rows.length;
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
        ? this.accounts.openCharges(client.id, OPEN_CHARGES_LIMIT, cutoff)
        : Promise.resolve([] as OpenChargeRow[]),
      account
        ? this.accounts.listEntries(client.id, {
            type: CREDIT_TYPES,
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
      openCharges: open.map((r) => this.toOpenCharge(r, businessToday())),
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
      posted = await this.db.transaction((tx) =>
        this.postInTx(tx, organizationId, clientId, requestId, actor, authorName, build),
      );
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

  /**
   * Post one entry INSIDE the caller's transaction: lock the relationship and
   * the account, build + validate the plan against the locked balance, append
   * the entry, move the projection, audit. The caller publishes after commit.
   */
  private async postInTx(
    tx: Knex.Transaction,
    organizationId: string,
    clientId: string,
    requestId: string,
    actor: ClientAccountActor,
    authorName: string,
    build: (
      tx: Knex.Transaction,
      client: ClinicClient,
      account: AccountRow,
    ) => PostingPlan | Promise<PostingPlan>,
    source?: LedgerSource,
  ): Promise<{ entry: EntryRow; client: ClinicClient }> {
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
        dueDate: plan.insert.dueDate ?? null,
        requestId,
        createdByUserId: actor.actorUserId,
        createdByName: authorName,
        sourceType: source?.type ?? null,
        sourceId: source?.id ?? null,
      },
      plan.delta,
      tx,
    );
    const after =
      fromDb(account.balance) + plan.delta.charged - plan.delta.paid - plan.delta.adjusted;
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
          ...(entry.due_date ? { dueDate: entry.due_date } : {}),
          balanceBefore: toApi(fromDb(account.balance)),
          balanceAfter: toApi(after),
          ...(entry.reverses_entry_id ? { reversesEntryId: entry.reverses_entry_id } : {}),
          ...(plan.auditExtra ?? {}),
          ...(source ? { sourceType: source.type, sourceId: source.id } : {}),
        },
        context: actor.context,
      },
      tx,
    );
    return { entry, client };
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
      totalAdjusted: toApi(fromDb(account?.total_adjusted)),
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
      totalAdjusted: toApi(sums.adjusted),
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
      dueDate: r.due_date,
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

  private toOpenCharge(r: OpenChargeRow, today: string): OpenChargeDTO {
    return {
      entryId: r.id,
      entryDate: r.entry_date,
      description: r.description,
      amount: toApi(fromDb(r.amount)),
      remaining: toApi(fromDb(r.remaining)),
      dueDate: r.due_date,
      overdue: r.due_date !== null && r.due_date < today,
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
      dueDate: r.due_date,
      description: r.description,
      internalNote: r.internal_note,
      reversesEntryId: r.reverses_entry_id,
      reversedByEntryId: r.reversed_by_entry_id ?? null,
      source: this.sourceOf(r),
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
      dueDate: r.due_date,
      description: r.description,
      reversesEntryId: r.reverses_entry_id,
      reversed: !!r.reversed_by_entry_id,
      source: this.sourceOf(r),
      createdAt: r.created_at.toISOString(),
    };
  }

  private sourceOf(r: EntryRow): LedgerSource | null {
    return r.source_type && r.source_id ? { type: r.source_type, id: r.source_id } : null;
  }
}
