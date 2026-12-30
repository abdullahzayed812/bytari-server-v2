import type {
  ClinicClientKind,
  ClinicClientLinkStatus,
} from '../../clinic-clients/domain/clinic-client.constants.js';
import type { EntryEffect, EntryType } from './client-account.constants.js';

export interface AccountRow {
  client_id: string;
  organization_id: string;
  currency: string;
  total_charged: string;
  total_paid: string;
  total_adjusted: string;
  balance: string;
  entry_count: number;
  last_entry_at: Date | null;
  version: number;
}

/** What owns a ledger entry posted by another module. */
export type LedgerSourceType = 'SALE' | 'SALE_RETURN' | 'SALE_VOID';
export interface LedgerSource {
  type: LedgerSourceType;
  id: string;
}

export interface EntryRow {
  id: string;
  organization_id: string;
  client_id: string;
  entry_type: EntryType;
  effect: EntryEffect;
  amount: string;
  currency: string;
  entry_date: string;
  /** "موعد التسديد" — CHARGE only, optional. */
  due_date: string | null;
  description: string | null;
  internal_note: string | null;
  reverses_entry_id: string | null;
  request_id: string;
  created_by_user_id: string | null;
  created_by_name: string;
  created_at: Date;
  /** The receipt / return that owns this entry (null for a manual entry). */
  source_type?: LedgerSourceType | null;
  source_id?: string | null;
  /** Joined: the reversal that undid this entry, if any. */
  reversed_by_entry_id?: string | null;
}

/** One ledger entry as the organization's staff see it. */
export interface EntryDTO {
  id: string;
  type: EntryType;
  effect: EntryEffect;
  /** Whole dinars, as a decimal string. */
  amount: string;
  currency: 'IQD';
  entryDate: string;
  /** "موعد التسديد" of a charge, else null. */
  dueDate: string | null;
  description: string | null;
  /** Staff-only (an adjustment's reason lives here too). */
  internalNote: string | null;
  reversesEntryId: string | null;
  reversedByEntryId: string | null;
  /** Owned by a sales receipt / return ("وصل #12") — corrected by a return, not a reversal. */
  source: LedgerSource | null;
  createdByName: string;
  createdAt: string;
}

/** One entry as the client sees it — no internal note, no staff attribution. */
export interface ViewerEntryDTO {
  id: string;
  type: EntryType;
  effect: EntryEffect;
  amount: string;
  currency: 'IQD';
  entryDate: string;
  dueDate: string | null;
  description: string | null;
  reversesEntryId: string | null;
  reversed: boolean;
  source: LedgerSource | null;
  createdAt: string;
}

/** A charge that is not fully settled (payments allocated oldest-first, as the design's `balances25`). */
export interface OpenChargeDTO {
  entryId: string;
  entryDate: string;
  description: string | null;
  amount: string;
  remaining: string;
  /** "موعد التسديد", if one was set. */
  dueDate: string | null;
  /** Due date before today (business time zone) and still unpaid. */
  overdue: boolean;
}

export interface AccountTotalsDTO {
  currency: 'IQD';
  /** Net of reversed charges. */
  totalCharged: string;
  /** Net of reversed payments — money received only. */
  totalPaid: string;
  /** Net of reversed adjustments (discounts / write-offs). */
  totalAdjusted: string;
  /** What the client owes now. */
  balance: string;
  entryCount: number;
  lastEntryAt: string | null;
}

export interface AccountClientRef {
  id: string;
  kind: ClinicClientKind;
  displayName: string;
  linkStatus: ClinicClientLinkStatus;
  archived: boolean;
}

/** `GET …/client-accounts/:clientId` — the client's "الديون" section. */
export interface OrgAccountDTO extends AccountTotalsDTO {
  clientId: string;
  client: AccountClientRef;
  /** Whether the relationship accepts a NEW debt (open, not archived / left). */
  acceptsCharges: boolean;
  openCharges: OpenChargeDTO[];
  recentPayments: EntryDTO[];
}

/** `GET …/client-accounts` — the "الديون" page rows. */
export interface DebtorDTO {
  clientId: string;
  kind: ClinicClientKind;
  displayName: string;
  phone: string | null;
  archived: boolean;
  balance: string;
  lastEntryAt: string | null;
  /** Unpaid amount whose due date has passed (0 when none). */
  overdueAmount: string;
  /** Earliest due date among the unpaid charges, if any. */
  nextDueDate: string | null;
}

export interface StatementRowDTO {
  entryId: string;
  entryDate: string;
  type: EntryType;
  description: string | null;
  dueDate: string | null;
  reversesEntryId: string | null;
  debit: string;
  credit: string;
  /** Running balance after this row. */
  balance: string;
}

export interface StatementDTO {
  currency: 'IQD';
  from: string | null;
  to: string | null;
  openingBalance: string;
  closingBalance: string;
  currentBalance: string;
  rows: StatementRowDTO[];
  /** More rows than {@link MAX_STATEMENT_ROWS} in the period — narrow the period. */
  truncated: boolean;
}

/** The client's own view of the account (viewer "الديون"). */
export interface ViewerAccountDTO extends AccountTotalsDTO {
  relationId: string;
  /**
   * Balance carried from before this link's visible history (a re-link only
   * shows entries from the new acceptance on); 0 otherwise.
   */
  openingBalance: string;
  openCharges: OpenChargeDTO[];
  recentPayments: ViewerEntryDTO[];
  unread: number;
}
