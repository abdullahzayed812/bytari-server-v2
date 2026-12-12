/**
 * Client accounts, debt ledger & collections (Clinic Dashboard V36 / Veterinary
 * Office Dashboard V47 "الديون" · "تسجيل تسديد" · "كشف الحساب").
 *
 * TypeScript sets here + Zod schemas + the Postgres CHECK constraints in
 * `20261212010000_client_accounts` encode the same closed sets.
 */

/** CHARGE = amount owed (debit), PAYMENT = money received (credit), REVERSAL = undo of one entry. */
export const ENTRY_TYPES = ['CHARGE', 'PAYMENT', 'REVERSAL'] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

/** DEBIT raises what the client owes, CREDIT lowers it. */
export type EntryEffect = 'DEBIT' | 'CREDIT';

/** The only currency (design: "بالدينار العراقي"). */
export const ACCOUNT_CURRENCY = 'IQD' as const;

/** Upper bound of one entry, whole dinars (fits `numeric(14,0)` with ample headroom for sums). */
export const MAX_ENTRY_AMOUNT = 1_000_000_000n;

/** Statement rows returned at most per request (the period filter narrows it further). */
export const MAX_STATEMENT_ROWS = 1000;

export const ClientAccountPermission = {
  READ: 'client.account.read',
  CHARGE: 'client.account.charge',
  PAYMENT: 'client.account.payment',
  REVERSE: 'client.account.reverse',
} as const;

/** Organization types that keep client accounts. */
export const ACCOUNT_ORGANIZATION_TYPES = ['CLINIC', 'VETERINARY_OFFICE'] as const;

export const ClientAccountAuditAction = {
  CHARGE_RECORDED: 'CLIENT_ACCOUNT_CHARGE_RECORDED',
  PAYMENT_RECORDED: 'CLIENT_ACCOUNT_PAYMENT_RECORDED',
  ENTRY_REVERSED: 'CLIENT_ACCOUNT_ENTRY_REVERSED',
} as const;

export const ClientAccountAuditEntity = { ENTRY: 'CLIENT_ACCOUNT_ENTRY' } as const;

/** Domain events, published after commit. */
export const ClientAccountEvent = {
  /** A new entry is visible to the linked client (ids only — never amounts or text). */
  ENTRY_POSTED: 'client.account.entry.posted',
} as const;

/** The viewer section keys that expose the account (server-gated per endpoint). */
export const ACCOUNT_VIEWER_SECTIONS = {
  /** "الديون" — summary, open debts, later payments. */
  DEBT: 'debt',
  /** "التسديدات" (V17) / owner payments (V18). */
  PAYMENTS: 'owner_payments',
  /** "كشف الحساب". */
  STATEMENT: 'finstatement',
} as const;
