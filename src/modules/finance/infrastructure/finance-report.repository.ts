import type { Knex } from 'knex';
import type { JournalKind } from '../domain/finance.constants.js';

export interface Period {
  /** Inclusive business dates; null = unbounded. */
  from: string | null;
  to: string | null;
}

export interface ReportTotalsRow {
  receipts_count: string | number;
  sales_total: string;
  cost_sold: string;
  uncosted_lines: string | number;
  sales_returns: string;
  cost_restocked: string;
  expenses: string;
  purchases_total: string;
  purchase_returns: string;
}

export interface ClientDueRow {
  entry_id: string;
  client_id: string;
  client_name: string;
  due_date: string;
  remaining: string;
  receipt_id: string | null;
  receipt_no: number | null;
}

export interface SupplierDueRow {
  supplier_id: string;
  supplier_name: string;
  due_date: string;
  remaining: string;
}

/** `?::date` bounds for a date column (bindings appended in order). */
function bounds(col: string, p: Period, binds: Array<string | number>): string {
  const parts: string[] = [];
  if (p.from) {
    parts.push(`${col} >= ?::date`);
    binds.push(p.from);
  }
  if (p.to) {
    parts.push(`${col} <= ?::date`);
    binds.push(p.to);
  }
  return parts.length ? ` AND ${parts.join(' AND ')}` : '';
}

/**
 * Read-only aggregates for "التقارير" and "التنبيهات". One server-side
 * computation for every screen ("يجب اعتماد حساب موحد على الخادم"): cash is
 * never mixed with cost — revenue is what was sold (cash or debt), cost is
 * the cost snapshotted on each sold line.
 */
export interface JournalRow {
  kind: JournalKind;
  id: string;
  entry_date: string;
  doc_no: number | null;
  party: string | null;
  description: string | null;
  amount: string;
  ref_id: string | null;
  reversed: boolean;
  created_by_name: string;
  created_at: Date;
}

const JOURNAL_COLUMNS =
  'kind, id, entry_date, doc_no, party, description, amount, ref_id, reversed, created_by_name, created_at';

/** One SELECT per journal kind — every one scoped to the organization (`?` = org id). */
const JOURNAL_SOURCES: Record<JournalKind, string> = {
  SALE: `SELECT 'SALE' AS kind, r.id, r.sale_date AS entry_date, r.receipt_no AS doc_no,
                COALESCE(c.display_name, r.customer_name) AS party, r.note AS description,
                r.total AS amount, r.client_id AS ref_id, (r.voided_at IS NOT NULL) AS reversed,
                r.created_by_name, r.created_at
           FROM sales_receipts r LEFT JOIN clinic_clients c ON c.id = r.client_id
          WHERE r.organization_id = ?`,
  SALE_RETURN: `SELECT 'SALE_RETURN', x.id, x.return_date, x.return_no,
                       COALESCE(c.display_name, r.customer_name), x.reason,
                       x.total, x.receipt_id, (r.voided_at IS NOT NULL), x.created_by_name, x.created_at
                  FROM sales_returns x
                  JOIN sales_receipts r ON r.id = x.receipt_id
                  LEFT JOIN clinic_clients c ON c.id = x.client_id
                 WHERE x.organization_id = ?`,
  CLIENT_PAYMENT: `SELECT 'CLIENT_PAYMENT', e.id, e.entry_date, NULL::int,
                          c.display_name, e.description, e.amount, e.client_id,
                          EXISTS (SELECT 1 FROM client_account_entries rv WHERE rv.reverses_entry_id = e.id),
                          e.created_by_name, e.created_at
                     FROM client_account_entries e JOIN clinic_clients c ON c.id = e.client_id
                    WHERE e.organization_id = ? AND e.entry_type = 'PAYMENT' AND e.source_type IS NULL`,
  PURCHASE: `SELECT 'PURCHASE', p.id, p.purchase_date, p.purchase_no,
                    p.supplier_name, p.note, p.total, p.id, false, p.created_by_name, p.created_at
               FROM purchase_invoices p
              WHERE p.organization_id = ?`,
  PURCHASE_RETURN: `SELECT 'PURCHASE_RETURN', x.id, x.return_date, x.return_no,
                           p.supplier_name, x.reason, x.total, x.purchase_id, false,
                           x.created_by_name, x.created_at
                      FROM purchase_returns x JOIN purchase_invoices p ON p.id = x.purchase_id
                     WHERE x.organization_id = ?`,
  SUPPLIER_PAYMENT: `SELECT 'SUPPLIER_PAYMENT', e.id, e.entry_date, NULL::int,
                            s.name, e.description, e.amount, e.supplier_id, false,
                            e.created_by_name, e.created_at
                       FROM supplier_account_entries e JOIN suppliers s ON s.id = e.supplier_id
                      WHERE e.organization_id = ? AND e.type = 'PAYMENT'`,
  EXPENSE: `SELECT 'EXPENSE', x.id, x.expense_date, NULL::int, NULL, x.description,
                   x.amount, NULL::uuid, false, x.created_by_name, x.created_at
              FROM org_expenses x
             WHERE x.organization_id = ? AND x.deleted_at IS NULL`,
};

export class FinanceReportRepository {
  constructor(private readonly db: Knex) {}

  /** The caller's "تحديد كمقروء" marks: alert key → fingerprint when read. */
  async alertReads(organizationId: string, userId: string): Promise<Map<string, string>> {
    const rows = await this.db('finance_alert_reads')
      .where({ organization_id: organizationId, user_id: userId })
      .select<{ alert_key: string; fingerprint: string }[]>('alert_key', 'fingerprint');
    return new Map(rows.map((r) => [r.alert_key, r.fingerprint]));
  }

  /**
   * Marks these alerts read at their current fingerprint (re-marking updates
   * it). `pruneOthers` (mark all) drops the caller's marks of alerts that are
   * no longer raised, so the table only holds live ones.
   */
  async markAlertsRead(
    organizationId: string,
    userId: string,
    marks: { key: string; fingerprint: string }[],
    pruneOthers: boolean,
  ): Promise<void> {
    await this.db.transaction(async (trx) => {
      if (pruneOthers) {
        await trx('finance_alert_reads')
          .where({ organization_id: organizationId, user_id: userId })
          .whereNotIn(
            'alert_key',
            marks.map((m) => m.key),
          )
          .del();
      }
      if (marks.length === 0) return;
      await trx('finance_alert_reads')
        .insert(
          marks.map((m) => ({
            organization_id: organizationId,
            user_id: userId,
            alert_key: m.key,
            fingerprint: m.fingerprint,
            read_at: trx.fn.now(),
          })),
        )
        .onConflict(['organization_id', 'user_id', 'alert_key'])
        .merge(['fingerprint', 'read_at']);
    });
  }

  async totals(organizationId: string, p: Period): Promise<ReportTotalsRow> {
    const binds: Array<string | number> = [];
    /** `organization_id = ?` + the period bounds of `col`, bound in order. */
    const scope = (orgCol: string, col: string): string => {
      binds.push(organizationId);
      return `${orgCol} = ?${bounds(col, p, binds)}`;
    };
    const sql = `
      SELECT
        (SELECT COUNT(*) FROM sales_receipts r
          WHERE ${scope('r.organization_id', 'r.sale_date')} AND r.voided_at IS NULL) AS receipts_count,
        (SELECT COALESCE(SUM(r.total), 0) FROM sales_receipts r
          WHERE ${scope('r.organization_id', 'r.sale_date')} AND r.voided_at IS NULL) AS sales_total,
        (SELECT COALESCE(SUM(l.unit_cost * l.quantity), 0)
           FROM sales_receipt_lines l JOIN sales_receipts r ON r.id = l.receipt_id
          WHERE ${scope('r.organization_id', 'r.sale_date')} AND r.voided_at IS NULL) AS cost_sold,
        (SELECT COUNT(*)
           FROM sales_receipt_lines l JOIN sales_receipts r ON r.id = l.receipt_id
          WHERE ${scope('r.organization_id', 'r.sale_date')} AND r.voided_at IS NULL
            AND l.is_manual = false AND l.unit_cost IS NULL) AS uncosted_lines,
        (SELECT COALESCE(SUM(t.total), 0)
           FROM sales_returns t JOIN sales_receipts r ON r.id = t.receipt_id
          WHERE ${scope('t.organization_id', 't.return_date')} AND r.voided_at IS NULL) AS sales_returns,
        (SELECT COALESCE(SUM(l.unit_cost * rl.quantity), 0)
           FROM sales_return_lines rl
           JOIN sales_returns t ON t.id = rl.return_id
           JOIN sales_receipt_lines l ON l.id = rl.receipt_line_id
           JOIN sales_receipts r ON r.id = t.receipt_id
          WHERE ${scope('t.organization_id', 't.return_date')} AND rl.restocked = true
            AND r.voided_at IS NULL) AS cost_restocked,
        (SELECT COALESCE(SUM(x.amount), 0) FROM org_expenses x
          WHERE ${scope('x.organization_id', 'x.expense_date')} AND x.deleted_at IS NULL) AS expenses,
        (SELECT COALESCE(SUM(pi.total), 0) FROM purchase_invoices pi
          WHERE ${scope('pi.organization_id', 'pi.purchase_date')}) AS purchases_total,
        (SELECT COALESCE(SUM(pr.total), 0) FROM purchase_returns pr
          WHERE ${scope('pr.organization_id', 'pr.return_date')}) AS purchase_returns
    `;
    const res = await this.db.raw<{ rows: ReportTotalsRow[] }>(sql, binds);
    return res.rows[0]!;
  }

  async expensesByCategory(
    organizationId: string,
    p: Period,
  ): Promise<Array<{ category: string; amount: string }>> {
    const b: Array<string | number> = [organizationId];
    const where = bounds('x.expense_date', p, b);
    const res = await this.db.raw<{ rows: Array<{ category: string; amount: string }> }>(
      `SELECT x.category, SUM(x.amount) AS amount FROM org_expenses x
        WHERE x.organization_id = ? AND x.deleted_at IS NULL${where}
        GROUP BY x.category ORDER BY SUM(x.amount) DESC, x.category`,
      b,
    );
    return res.rows;
  }

  /** "المواد الأكثر مبيعاً (صافي الكميات)": sold − returned in the period, per item. */
  async topItems(
    organizationId: string,
    p: Period,
    limit: number,
  ): Promise<Array<{ name: string; quantity: string | number; amount: string }>> {
    const b: Array<string | number> = [organizationId];
    const sold = bounds('r.sale_date', p, b);
    b.push(organizationId);
    const returned = bounds('t.return_date', p, b);
    b.push(limit);
    const res = await this.db.raw<{
      rows: Array<{ name: string; quantity: string | number; amount: string }>;
    }>(
      `SELECT MIN(z.name) AS name, SUM(z.qty) AS quantity, SUM(z.amount) AS amount
         FROM (
           SELECT COALESCE(l.item_id::text, 'm:' || lower(l.name)) AS k, l.name,
                  l.quantity AS qty, l.line_total AS amount
             FROM sales_receipt_lines l JOIN sales_receipts r ON r.id = l.receipt_id
            WHERE r.organization_id = ? AND r.voided_at IS NULL${sold}
           UNION ALL
           SELECT COALESCE(l.item_id::text, 'm:' || lower(l.name)), l.name,
                  -rl.quantity, -rl.amount
             FROM sales_return_lines rl
             JOIN sales_returns t ON t.id = rl.return_id
             JOIN sales_receipt_lines l ON l.id = rl.receipt_line_id
             JOIN sales_receipts r ON r.id = t.receipt_id
            WHERE t.organization_id = ? AND r.voided_at IS NULL${returned}
         ) z
        GROUP BY z.k
       HAVING SUM(z.qty) > 0
        ORDER BY SUM(z.qty) DESC, SUM(z.amount) DESC, MIN(z.name)
        LIMIT ?`,
      b,
    );
    return res.rows;
  }

  /** What clients owe now (all periods) — the client-account projections. */
  async customerDebt(organizationId: string): Promise<string> {
    const row = await this.db('client_accounts')
      .where({ organization_id: organizationId })
      .andWhere('balance', '>', 0)
      .first(this.db.raw('COALESCE(SUM(balance), 0) AS total'));
    return String(row?.total ?? '0');
  }

  /** What the organization owes its suppliers now (positive balances only). */
  async supplierDebt(organizationId: string): Promise<string> {
    const res = await this.db.raw<{ rows: Array<{ total: string }> }>(
      `SELECT COALESCE(SUM(b.balance), 0) AS total FROM (
         SELECT SUM(CASE WHEN e.type = 'PURCHASE' THEN e.amount ELSE -e.amount END) AS balance
           FROM supplier_account_entries e WHERE e.organization_id = ?
          GROUP BY e.supplier_id) b
        WHERE b.balance > 0`,
      [organizationId],
    );
    return String(res.rows[0]?.total ?? '0');
  }

  /**
   * Client charges still (partly) unpaid with a due date on or before `until`
   * — FIFO allocation of each account's credits over its unreversed charges,
   * the same rule as the client-account module. Oldest due first.
   */
  async clientDues(organizationId: string, until: string, limit: number): Promise<ClientDueRow[]> {
    const res = await this.db.raw<{ rows: ClientDueRow[] }>(
      `SELECT x.entry_id, x.client_id, c.display_name AS client_name,
              to_char(x.due_date, 'YYYY-MM-DD') AS due_date, x.remaining,
              r.id AS receipt_id, r.receipt_no
         FROM (
           SELECT e.id AS entry_id, e.client_id, e.due_date, e.source_type, e.source_id,
                  LEAST(e.amount,
                        SUM(e.amount) OVER (PARTITION BY e.client_id
                                            ORDER BY e.entry_date, e.created_at, e.id)
                          - (a.total_paid + a.total_adjusted)) AS remaining
             FROM client_account_entries e
             JOIN client_accounts a ON a.client_id = e.client_id
            WHERE e.organization_id = ? AND e.entry_type = 'CHARGE'
              AND NOT EXISTS (SELECT 1 FROM client_account_entries rv
                               WHERE rv.reverses_entry_id = e.id)
         ) x
         JOIN clinic_clients c ON c.id = x.client_id
         LEFT JOIN sales_receipts r ON x.source_type = 'SALE' AND r.id = x.source_id
        WHERE x.remaining > 0 AND x.due_date IS NOT NULL AND x.due_date <= ?::date
        ORDER BY x.due_date, c.display_name
        LIMIT ?`,
      [organizationId, until, limit],
    );
    return res.rows;
  }

  /**
   * Supplier purchases still (partly) unpaid with a due date on or before
   * `until`: each supplier's payments + returns settle its oldest purchase
   * debts first. One row per open purchase debt.
   */
  async supplierDues(
    organizationId: string,
    until: string,
    limit: number,
  ): Promise<Array<SupplierDueRow & { purchase_id: string; purchase_no: number }>> {
    const res = await this.db.raw<{
      rows: Array<SupplierDueRow & { purchase_id: string; purchase_no: number }>;
    }>(
      `SELECT x.supplier_id, s.name AS supplier_name, x.purchase_id, p.purchase_no,
              to_char(p.due_date, 'YYYY-MM-DD') AS due_date, x.remaining
         FROM (
           SELECT e.supplier_id, e.purchase_id,
                  LEAST(e.amount,
                        SUM(e.amount) OVER (PARTITION BY e.supplier_id
                                            ORDER BY e.entry_date, e.created_at, e.id)
                          - COALESCE((SELECT SUM(c.amount) FROM supplier_account_entries c
                                       WHERE c.supplier_id = e.supplier_id
                                         AND c.type <> 'PURCHASE'), 0)) AS remaining
             FROM supplier_account_entries e
            WHERE e.organization_id = ? AND e.type = 'PURCHASE'
         ) x
         JOIN purchase_invoices p ON p.id = x.purchase_id
         JOIN suppliers s ON s.id = x.supplier_id
        WHERE x.remaining > 0 AND p.due_date IS NOT NULL AND p.due_date <= ?::date
        ORDER BY p.due_date, s.name
        LIMIT ?`,
      [organizationId, until, limit],
    );
    return res.rows;
  }

  /**
   * "السجلات" — every recorded money movement of the given kinds, newest first.
   * `kinds` is already reduced to what the caller may read.
   */
  async journal(
    organizationId: string,
    kinds: readonly JournalKind[],
    page: number,
    pageSize: number,
  ): Promise<{ items: JournalRow[]; total: number }> {
    if (kinds.length === 0) return { items: [], total: 0 };
    const union = kinds
      .map((k) => `SELECT * FROM (${JOURNAL_SOURCES[k]}) AS s(${JOURNAL_COLUMNS})`)
      .join('\n UNION ALL \n');
    const binds = kinds.map(() => organizationId);
    const countRes = await this.db.raw<{ rows: Array<{ count: string }> }>(
      `SELECT count(*)::text AS count FROM (${union}) j`,
      binds,
    );
    const res = await this.db.raw<{ rows: JournalRow[] }>(
      `SELECT j.kind, j.id, to_char(j.entry_date, 'YYYY-MM-DD') AS entry_date, j.doc_no,
              j.party, j.description, j.amount::text AS amount, j.ref_id, j.reversed,
              j.created_by_name, j.created_at
         FROM (${union}) j
        ORDER BY j.entry_date DESC, j.created_at DESC, j.id DESC
        LIMIT ? OFFSET ?`,
      [...binds, pageSize, (page - 1) * pageSize],
    );
    return { items: res.rows, total: Number(countRes.rows[0]?.count ?? 0) };
  }
}
