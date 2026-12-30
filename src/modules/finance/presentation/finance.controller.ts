import type { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { pageMeta } from '../../../shared/http/pagination.js';
import { sendSuccess } from '../../../shared/http/response.js';
import { validatedBody, validatedParams, validatedQuery } from '../../../shared/http/validate.js';
import { auditContextFromRequest } from '../../audit/audit-context.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import { requireOrganization } from '../../organizations/presentation/organization.middleware.js';
import type { SalesActor } from '../../sales/application/inventory.service.js';
import type { FinanceReportService } from '../application/finance-report.service.js';
import type { FinanceService } from '../application/finance.service.js';
import type {
  CreateExpenseBody,
  CreatePurchaseBody,
  CreatePurchaseReturnBody,
  CreateSupplierBody,
  ExpensesQuery,
  JournalQuery,
  PurchaseReturnsQuery,
  PurchasesQuery,
  ReportQuery,
  SupplierPaymentBody,
  SuppliersQuery,
  UpdateSupplierBody,
  MarkAlertsReadBody,
} from './finance.schemas.js';

type OrgParams = { organizationId: string };
type SupplierParams = OrgParams & { supplierId: string };
type PurchaseParams = OrgParams & { purchaseId: string };
type ExpenseParams = OrgParams & { expenseId: string };

/** Thin HTTP adapter — every rule lives in the services. */
export class FinanceController {
  constructor(
    private readonly finance: FinanceService,
    private readonly reports: FinanceReportService,
  ) {}

  private actor(req: Request): SalesActor {
    return { principal: requireAuth(req), context: auditContextFromRequest(req) };
  }

  // --- suppliers --------------------------------------------------------
  listSuppliers = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<SuppliersQuery>(req);
    const { items, total, totalDebt } = await this.finance.listSuppliers(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, {
      ...pageMeta(q.page, q.pageSize, total),
      totalDebt,
    });
  };

  getSupplier = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, supplierId } = validatedParams<SupplierParams>(req);
    sendSuccess(res, await this.finance.getSupplier(organizationId, supplierId));
  };

  createSupplier = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<CreateSupplierBody>(req);
    sendSuccess(
      res,
      await this.finance.createSupplier(organizationId, body, this.actor(req)),
      StatusCodes.CREATED,
    );
  };

  updateSupplier = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, supplierId } = validatedParams<SupplierParams>(req);
    const body = validatedBody<UpdateSupplierBody>(req);
    sendSuccess(
      res,
      await this.finance.updateSupplier(organizationId, supplierId, body, this.actor(req)),
    );
  };

  paySupplier = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, supplierId } = validatedParams<SupplierParams>(req);
    const body = validatedBody<SupplierPaymentBody>(req);
    const { created, ...out } = await this.finance.paySupplier(
      organizationId,
      supplierId,
      body,
      this.actor(req),
    );
    sendSuccess(res, out, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  // --- purchases --------------------------------------------------------
  listPurchases = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<PurchasesQuery>(req);
    const { items, total, sum } = await this.finance.listPurchases(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, { ...pageMeta(q.page, q.pageSize, total), sum });
  };

  getPurchase = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, purchaseId } = validatedParams<PurchaseParams>(req);
    sendSuccess(res, await this.finance.getPurchase(organizationId, purchaseId));
  };

  createPurchase = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<CreatePurchaseBody>(req);
    const { purchase, created } = await this.finance.createPurchase(
      organizationId,
      body,
      this.actor(req),
    );
    sendSuccess(res, purchase, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  createPurchaseReturn = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, purchaseId } = validatedParams<PurchaseParams>(req);
    const body = validatedBody<CreatePurchaseReturnBody>(req);
    const { created, ...out } = await this.finance.createReturn(
      organizationId,
      purchaseId,
      body,
      this.actor(req),
    );
    sendSuccess(res, out, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  listPurchaseReturns = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<PurchaseReturnsQuery>(req);
    const { items, total } = await this.finance.listReturns(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  // --- expenses --------------------------------------------------------
  listExpenses = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<ExpensesQuery>(req);
    const { items, total, sum } = await this.finance.listExpenses(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, { ...pageMeta(q.page, q.pageSize, total), sum });
  };

  createExpense = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<CreateExpenseBody>(req);
    const { expense, created } = await this.finance.createExpense(
      organizationId,
      body,
      this.actor(req),
    );
    sendSuccess(res, expense, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  deleteExpense = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, expenseId } = validatedParams<ExpenseParams>(req);
    await this.finance.deleteExpense(organizationId, expenseId, this.actor(req));
    sendSuccess(res, { id: expenseId, deleted: true });
  };

  // --- reports + alerts ------------------------------------------------
  report = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<ReportQuery>(req);
    sendSuccess(
      res,
      await this.reports.report(organizationId, { from: q.from ?? null, to: q.to ?? null }),
    );
  };

  alerts = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    sendSuccess(
      res,
      await this.reports.alerts(organizationId, requireAuth(req), requireOrganization(req).type),
    );
  };

  markAlertsRead = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<MarkAlertsReadBody>(req);
    sendSuccess(
      res,
      await this.reports.markAlertsRead(
        organizationId,
        requireAuth(req),
        requireOrganization(req).type,
        body.keys ?? null,
      ),
    );
  };

  journal = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<JournalQuery>(req);
    const { items, total, kinds } = await this.reports.journal(organizationId, requireAuth(req), q);
    sendSuccess(res, items, StatusCodes.OK, { ...pageMeta(q.page, q.pageSize, total), kinds });
  };
}
