import type { Request, Response } from 'express';
import { StatusCodes } from 'http-status-codes';
import { pageMeta } from '../../../shared/http/pagination.js';
import { sendSuccess } from '../../../shared/http/response.js';
import { validatedBody, validatedParams, validatedQuery } from '../../../shared/http/validate.js';
import { auditContextFromRequest } from '../../audit/audit-context.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import type { InventoryService, SalesActor } from '../application/inventory.service.js';
import type { SaleLineInput, SalesService } from '../application/sales.service.js';
import type {
  AddBatchBody,
  CorrectStockBody,
  CreateItemBody,
  CreateReceiptBody,
  ReissueReceiptBody,
  VoidReceiptBody,
  CreateReturnBody,
  ImageUploadBody,
  ItemsQuery,
  PageQuery,
  ReceiptsQuery,
  ReturnsQuery,
  SellableQuery,
  ViewerItemsQuery,
  UpdateItemBody,
} from './sales.schemas.js';

type OrgParams = { organizationId: string };
type ItemParams = OrgParams & { itemId: string };
type BatchParams = ItemParams & { batchId: string };
type ReceiptParams = OrgParams & { receiptId: string };
type ClientParams = OrgParams & { clientId: string };
type ViewerParams = { relationId: string };

/** Thin HTTP adapter — every rule lives in the services. */
export class SalesController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly sales: SalesService,
  ) {}

  private actor(req: Request): SalesActor {
    return { principal: requireAuth(req), context: auditContextFromRequest(req) };
  }

  // --- inventory --------------------------------------------------------
  listItems = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<ItemsQuery>(req);
    const { items, total } = await this.inventory.list(organizationId, requireAuth(req), q);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  getItem = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, itemId } = validatedParams<ItemParams>(req);
    sendSuccess(res, await this.inventory.get(organizationId, itemId, requireAuth(req)));
  };

  createItem = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<CreateItemBody>(req);
    const { item, created } = await this.inventory.create(
      organizationId,
      {
        ...body,
        batch: {
          batchNo: body.batch.batchNo ?? null,
          expiryDate: body.batch.expiryDate ?? null,
          quantity: body.batch.quantity,
        },
      },
      this.actor(req),
    );
    sendSuccess(res, item, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  updateItem = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, itemId } = validatedParams<ItemParams>(req);
    sendSuccess(
      res,
      await this.inventory.update(
        organizationId,
        itemId,
        validatedBody<UpdateItemBody>(req),
        this.actor(req),
      ),
    );
  };

  addBatch = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, itemId } = validatedParams<ItemParams>(req);
    const body = validatedBody<AddBatchBody>(req);
    sendSuccess(
      res,
      await this.inventory.addBatch(
        organizationId,
        itemId,
        {
          batchNo: body.batchNo ?? null,
          expiryDate: body.expiryDate ?? null,
          quantity: body.quantity,
        },
        this.actor(req),
      ),
      StatusCodes.CREATED,
    );
  };

  correctStock = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, itemId, batchId } = validatedParams<BatchParams>(req);
    sendSuccess(
      res,
      await this.inventory.correctStock(
        organizationId,
        itemId,
        batchId,
        validatedBody<CorrectStockBody>(req),
        this.actor(req),
      ),
    );
  };

  archiveItem = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, itemId } = validatedParams<ItemParams>(req);
    sendSuccess(res, await this.inventory.archive(organizationId, itemId, this.actor(req)));
  };

  restoreItem = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, itemId } = validatedParams<ItemParams>(req);
    sendSuccess(res, await this.inventory.restore(organizationId, itemId, this.actor(req)));
  };

  deleteItem = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, itemId } = validatedParams<ItemParams>(req);
    await this.inventory.remove(organizationId, itemId, this.actor(req));
    res.status(StatusCodes.NO_CONTENT).end();
  };

  imageUpload = async (req: Request, res: Response): Promise<void> => {
    sendSuccess(
      res,
      await this.inventory.requestImageUpload(validatedBody<ImageUploadBody>(req)),
      StatusCodes.CREATED,
    );
  };

  sellable = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<SellableQuery>(req);
    const { items, total } = await this.inventory.sellable(
      organizationId,
      requireAuth(req),
      q.search,
      q.page,
      q.pageSize,
    );
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  // --- receipts -----------------------------------------------------------
  listReceipts = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<ReceiptsQuery>(req);
    const { items, total } = await this.sales.listReceipts(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  getReceipt = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, receiptId } = validatedParams<ReceiptParams>(req);
    sendSuccess(res, await this.sales.getReceipt(organizationId, receiptId, requireAuth(req)));
  };

  createReceipt = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const body = validatedBody<CreateReceiptBody>(req);
    const { receipt, created } = await this.sales.createReceipt(
      organizationId,
      { ...body, lines: toLineInputs(body.lines) },
      this.actor(req),
    );
    sendSuccess(res, receipt, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  reissueReceipt = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, receiptId } = validatedParams<ReceiptParams>(req);
    const body = validatedBody<ReissueReceiptBody>(req);
    const { receipt, created } = await this.sales.reissueReceipt(
      organizationId,
      receiptId,
      { ...body, lines: toLineInputs(body.lines) },
      this.actor(req),
    );
    sendSuccess(res, receipt, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  voidReceipt = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, receiptId } = validatedParams<ReceiptParams>(req);
    sendSuccess(
      res,
      await this.sales.voidReceipt(
        organizationId,
        receiptId,
        validatedBody<VoidReceiptBody>(req),
        this.actor(req),
      ),
    );
  };

  createReturn = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, receiptId } = validatedParams<ReceiptParams>(req);
    const { receipt, created } = await this.sales.createReturn(
      organizationId,
      receiptId,
      validatedBody<CreateReturnBody>(req),
      this.actor(req),
    );
    sendSuccess(res, receipt, created ? StatusCodes.CREATED : StatusCodes.OK);
  };

  listReturns = async (req: Request, res: Response): Promise<void> => {
    const { organizationId } = validatedParams<OrgParams>(req);
    const q = validatedQuery<ReturnsQuery>(req);
    const { items, total } = await this.sales.listReturns(organizationId, q);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  clientItems = async (req: Request, res: Response): Promise<void> => {
    const { organizationId, clientId } = validatedParams<ClientParams>(req);
    const q = validatedQuery<PageQuery>(req);
    const { items, total } = await this.sales.clientItems(
      organizationId,
      clientId,
      requireAuth(req),
      q.page,
      q.pageSize,
    );
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };

  // --- client viewer -----------------------------------------------------------
  viewerReceipts = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<ViewerParams>(req);
    const q = validatedQuery<PageQuery>(req);
    const { items, total, paper } = await this.sales.viewerReceipts(
      requireAuth(req).userId,
      relationId,
      q.page,
      q.pageSize,
    );
    sendSuccess(res, items, StatusCodes.OK, { ...pageMeta(q.page, q.pageSize, total), paper });
  };

  viewerItems = async (req: Request, res: Response): Promise<void> => {
    const { relationId } = validatedParams<ViewerParams>(req);
    const q = validatedQuery<ViewerItemsQuery>(req);
    const { items, total } = await this.sales.viewerItems(requireAuth(req).userId, relationId, q);
    sendSuccess(res, items, StatusCodes.OK, pageMeta(q.page, q.pageSize, total));
  };
}

function toLineInputs(lines: CreateReceiptBody['lines']): SaleLineInput[] {
  return lines.map((l) =>
    l.manual
      ? {
          manual: true,
          name: l.name,
          unit: l.unit ?? null,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
        }
      : {
          itemId: l.itemId,
          batchId: l.batchId,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
        },
  );
}
