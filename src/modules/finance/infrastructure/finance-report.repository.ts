import type { Knex } from 'knex';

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
export class FinanceReportRepository {
  constructor(private readonly db: Knex) {}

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
          WHERE ${scope('r.organization_id', 'r.sale_date')}) AS receipts_count,
        (SELECT COALESCE(SUM(r.total), 0) FROM sales_receipts r
          WHERE ${scope('r.organization_id', 'r.sale_date')}) AS sales_total,
        (SELECT COALESCE(SUM(l.unit_cost * l.quantity), 0)
           FROM sales_receipt_lines l JOIN sales_receipts r ON r.id = l.receipt_id
          WHERE ${scope('r.organization_id', 'r.sale_date')}) AS cost_sold,
        (SELECT COUNT(*)
           FROM sales_receipt_lines l JOIN sales_receipts r ON r.id = l.receipt_id
          WHERE ${scope('r.organization_id', 'r.sale_date')}
            AND l.is_manual = false AND l.unit_cost IS NULL) AS uncosted_lines,
        (SELECT COALESCE(SUM(t.total), 0) FROM sales_returns t
          WHERE ${scope('t.organization_id', 't.return_date')}) AS sales_returns,
        (SELECT COALESCE(SUM(l.unit_cost * rl.quantity), 0)
           FROM sales_return_lines rl
           JOIN sales_returns t ON t.id = rl.return_id
           JOIN sales_receipt_lines l ON l.id = rl.receipt_line_id
          WHERE ${scope('t.organization_id', 't.return_date')} AND rl.restocked = true) AS cost_restocked,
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
            WHERE r.organization_id = ?${sold}
           UNION ALL
           SELECT COALESCE(l.item_id::text, 'm:' || lower(l.name)), l.name,
                  -rl.quantity, -rl.amount
             FROM sales_return_lines rl
             JOIN sales_returns t ON t.id = rl.return_id
             JOIN sales_receipt_lines l ON l.id = rl.receipt_line_id
            WHERE t.organization_id = ?${returned}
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
}
