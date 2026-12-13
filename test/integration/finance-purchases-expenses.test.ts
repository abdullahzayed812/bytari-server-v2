/**
 * Finance slice B (Clinic V36 / Office V47): suppliers, purchases, purchase
 * returns, expenses, reports and the alerts centre.
 *
 * A purchase adds stock + updates the weighted cost in one transaction; the
 * unpaid part lands on the SUPPLIER ledger (never a client's); a purchase
 * return takes the stock back out and lowers that debt first; reports are
 * one server-side computation; everything is owner-only unless granted.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { businessToday } from '../../src/shared/time/business-date.js';
import { addDays } from '../../src/modules/sales/application/inventory.service.js';
import { roundDiv, weightedCost } from '../../src/modules/finance/application/finance.service.js';
import { buildTestApp } from '../helpers/app.js';
import { closeTestDb, ensureSchema, getTestDb, resetDb } from '../helpers/db.js';
import {
  addOrganizationMember,
  bearer,
  createActiveOrganization,
  registerAdmin,
  registerApprovedVet,
  registerUser,
} from '../helpers/factories.js';

const { app } = buildTestApp();
const API = '/api/v1';

beforeAll(() => ensureSchema());
beforeEach(() => resetDb());
afterAll(() => closeTestDb());

const org = (id: string) => `${API}/organizations/${id}`;

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const supervisor = await registerApprovedVet(app);
  const outsider = await registerApprovedVet(app);
  const clinic = await createActiveOrganization(app, owner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Rahma Clinic',
  });
  const otherClinic = await createActiveOrganization(app, outsider.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Other Clinic',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: staff.id,
    role: 'STAFF',
  });
  return { admin, owner, staff, supervisor, outsider, clinic, otherClinic };
}

async function createItem(
  token: string,
  orgId: string,
  over: Record<string, unknown> = {},
): Promise<{ id: string; batchId: string }> {
  const res = await request(app)
    .post(`${org(orgId)}/inventory/items`)
    .set(bearer(token))
    .send({
      name: 'Newcastle vaccine',
      itemType: 'VACCINE',
      unit: 'vial',
      salePrice: '5000',
      purchasePrice: '3000',
      batch: { batchNo: 'B-1', expiryDate: '2099-01-01', quantity: 10 },
      ...over,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.id, batchId: res.body.data.batches[0].id };
}

async function supplier(token: string, orgId: string, name = 'Al-Noor Pharma'): Promise<string> {
  const res = await request(app)
    .post(`${org(orgId)}/suppliers`)
    .set(bearer(token))
    .send({ name, phone: '07701234567' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
}

function buy(token: string, orgId: string, body: Record<string, unknown>) {
  return request(app)
    .post(`${org(orgId)}/purchases`)
    .set(bearer(token))
    .send({ requestId: randomUUID(), purchaseDate: '2026-12-01', paidAmount: '0', ...body });
}

const batchQty = async (batchId: string): Promise<number> =>
  (await getTestDb()('inventory_batches').where({ id: batchId }).first()).quantity as number;

describe('weighted cost', () => {
  it('rounds half up and falls back to the purchase price', () => {
    expect(roundDiv(7n, 2n)).toBe(4n);
    expect(roundDiv(5n, 3n)).toBe(2n);
    expect(weightedCost(10, 3000n, 10, 4000n)).toBe(3500n);
    expect(weightedCost(0, 3000n, 5, 4000n)).toBe(4000n);
    expect(weightedCost(10, null, 5, 4000n)).toBe(4000n);
    expect(weightedCost(3, 1000n, 1, 1001n)).toBe(1000n);
  });
});

describe('suppliers and purchases', () => {
  it('adds stock to the batch, averages the cost and puts the debt on the supplier ledger only', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const item = await createItem(o, s.clinic.id);
    const sup = await supplier(o, s.clinic.id);

    const requestId = randomUUID();
    const body = {
      requestId,
      supplierId: sup,
      supplierInvoiceNo: 'INV-77',
      lines: [
        // Existing batch number → same batch.
        { itemId: item.id, quantity: 10, unitCost: '4000', batchNo: 'b-1' },
        // New batch.
        {
          itemId: item.id,
          quantity: 5,
          unitCost: '4000',
          batchNo: 'B-2',
          expiryDate: '2099-06-01',
        },
      ],
      paidAmount: '20000',
      dueDate: addDays(businessToday(), 3),
    };
    const res = await buy(o, s.clinic.id, body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const p = res.body.data;
    expect(p.purchaseNo).toBe(1);
    expect(p.total).toBe('60000');
    expect(p.debtAmount).toBe('40000');
    expect(p.supplierBalance).toBe('40000');
    expect(p.lines).toHaveLength(2);
    expect(p.lines[0].batchId).toBe(item.batchId);
    expect(p.lines[0].expiryDate).toBe('2099-01-01');
    expect(await batchQty(item.batchId)).toBe(20);
    expect(await batchQty(p.lines[1].batchId)).toBe(5);

    // (10×3000 + 10×4000) / 20 = 3500, then (20×3500 + 5×4000) / 25 = 3600.
    const detail = await request(app)
      .get(`${org(s.clinic.id)}/inventory/items/${item.id}`)
      .set(bearer(o));
    expect(detail.body.data.purchasePrice).toBe('3600');
    expect(detail.body.data.totalQuantity).toBe(25);
    const kinds = detail.body.data.movements.map((m: { kind: string }) => m.kind);
    expect(kinds.filter((k: string) => k === 'PURCHASE')).toHaveLength(2);
    expect(detail.body.data.movements[0].purchaseNo).toBe(1);

    // Retry → the same purchase, 200, nothing posted twice.
    const again = await buy(o, s.clinic.id, body);
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(p.id);
    expect(await batchQty(item.batchId)).toBe(20);
    // The same request id with other content is refused.
    const reused = await buy(o, s.clinic.id, {
      ...body,
      supplierId: await supplier(o, s.clinic.id, 'B'),
    });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('FINANCE_REQUEST_REUSED');

    // Supplier debt never touches client accounts.
    expect(await getTestDb()('client_account_entries').count('* as n').first()).toEqual({ n: '0' });
    const sp = await request(app)
      .get(`${org(s.clinic.id)}/suppliers/${sup}`)
      .set(bearer(o));
    expect(sp.status, JSON.stringify(sp.body)).toBe(200);
    expect(sp.body.data.balance).toBe('40000');
    expect(sp.body.data.purchasesTotal).toBe('60000');
    expect(sp.body.data.entries.map((e: { type: string }) => e.type)).toEqual(['PURCHASE']);

    const list = await request(app)
      .get(`${org(s.clinic.id)}/suppliers`)
      .set(bearer(o));
    expect(list.body.meta.totalDebt).toBe('40000');
    const purchases = await request(app)
      .get(`${org(s.clinic.id)}/purchases`)
      .set(bearer(o));
    expect(purchases.body.meta.sum).toBe('60000');
    expect(purchases.body.data[0].supplierName).toBe('Al-Noor Pharma');
  });

  it('refuses a batch number with another expiry, a paid amount above the total, archived suppliers and another org’s supplier', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const item = await createItem(o, s.clinic.id);
    const sup = await supplier(o, s.clinic.id);

    const mismatch = await buy(o, s.clinic.id, {
      supplierId: sup,
      lines: [
        { itemId: item.id, quantity: 1, unitCost: '1', batchNo: 'B-1', expiryDate: '2098-01-01' },
      ],
    });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('PURCHASE_BATCH_EXPIRY_MISMATCH');
    expect(await batchQty(item.batchId)).toBe(10);

    const over = await buy(o, s.clinic.id, {
      supplierId: sup,
      lines: [{ itemId: item.id, quantity: 1, unitCost: '100' }],
      paidAmount: '101',
    });
    expect(over.status).toBe(400);
    expect(over.body.error.code).toBe('PURCHASE_PAID_INVALID');

    const future = await buy(o, s.clinic.id, {
      supplierId: sup,
      purchaseDate: addDays(businessToday(), 1),
      lines: [{ itemId: item.id, quantity: 1, unitCost: '100' }],
    });
    expect(future.status).toBe(400);

    const foreign = await supplier(s.outsider.accessToken, s.otherClinic.id);
    const cross = await buy(o, s.clinic.id, {
      supplierId: foreign,
      lines: [{ itemId: item.id, quantity: 1, unitCost: '100' }],
    });
    expect(cross.status).toBe(404);

    await request(app)
      .patch(`${org(s.clinic.id)}/suppliers/${sup}`)
      .set(bearer(o))
      .send({ archived: true })
      .expect(200);
    const archived = await buy(o, s.clinic.id, {
      supplierId: sup,
      lines: [{ itemId: item.id, quantity: 1, unitCost: '100' }],
    });
    expect(archived.status).toBe(409);
    expect(archived.body.error.code).toBe('SUPPLIER_ARCHIVED');
  });

  it('returns stock to the supplier: debt first, then refund; never beyond what is returnable or in stock', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const item = await createItem(o, s.clinic.id, { batch: { batchNo: 'B-1', quantity: 0 } });
    const sup = await supplier(o, s.clinic.id);
    const p = (
      await buy(o, s.clinic.id, {
        supplierId: sup,
        lines: [{ itemId: item.id, quantity: 10, unitCost: '1000', batchNo: 'B-1' }],
        paidAmount: '7000',
      })
    ).body.data;
    expect(p.debtAmount).toBe('3000');
    const lineId = p.lines[0].id as string;
    const ret = (body: Record<string, unknown>) =>
      request(app)
        .post(`${org(s.clinic.id)}/purchases/${p.id}/returns`)
        .set(bearer(o))
        .send({ requestId: randomUUID(), returnDate: '2026-12-02', reason: 'Damaged', ...body });

    const tooMany = await ret({ lines: [{ lineId, quantity: 11 }] });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.code).toBe('PURCHASE_RETURN_EXCEEDS');
    const early = await ret({ returnDate: '2026-11-30', lines: [{ lineId, quantity: 1 }] });
    expect(early.status).toBe(400);

    // 5 × 1000 = 5000 → 3000 off the debt, 2000 refunded.
    const first = await ret({ lines: [{ lineId, quantity: 5 }] });
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const r1 = first.body.data.purchase.returns[0];
    expect(r1.total).toBe('5000');
    expect(r1.debtCredit).toBe('3000');
    expect(r1.refundAmount).toBe('2000');
    expect(first.body.data.purchase.supplierBalance).toBe('0');
    expect(first.body.data.purchase.lines[0].returnableQuantity).toBe(5);
    expect(await batchQty(item.batchId)).toBe(5);

    // Stock sold meanwhile can't be returned.
    await request(app)
      .post(`${org(s.clinic.id)}/sales/receipts`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        clientId: null,
        saleDate: '2026-12-03',
        paidAmount: '20000',
        lines: [{ itemId: item.id, batchId: item.batchId, quantity: 4 }],
      })
      .expect(201);
    const noStock = await ret({ lines: [{ lineId, quantity: 2 }] });
    expect(noStock.status).toBe(409);
    expect(noStock.body.error.code).toBe('INVENTORY_INSUFFICIENT_STOCK');

    const list = await request(app)
      .get(`${org(s.clinic.id)}/purchase-returns`)
      .set(bearer(o));
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].purchaseNo).toBe(1);
    const sp = await request(app)
      .get(`${org(s.clinic.id)}/suppliers/${sup}`)
      .set(bearer(o));
    expect(sp.body.data.entries.map((e: { type: string }) => e.type).sort()).toEqual([
      'PURCHASE',
      'RETURN',
    ]);
  });

  it('records supplier payments up to the balance, idempotently', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const item = await createItem(o, s.clinic.id);
    const sup = await supplier(o, s.clinic.id);
    await buy(o, s.clinic.id, {
      supplierId: sup,
      lines: [{ itemId: item.id, quantity: 2, unitCost: '5000' }],
    }).expect(201);
    const pay = (body: Record<string, unknown>) =>
      request(app)
        .post(`${org(s.clinic.id)}/suppliers/${sup}/payments`)
        .set(bearer(o))
        .send({ requestId: randomUUID(), paymentDate: '2026-12-05', ...body });

    const over = await pay({ amount: '10001' });
    expect(over.status).toBe(400);
    expect(over.body.error.code).toBe('SUPPLIER_OVERPAYMENT');
    const requestId = randomUUID();
    const ok = await pay({ requestId, amount: '4000', note: 'cash' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.supplier.balance).toBe('6000');
    const again = await pay({ requestId, amount: '4000' });
    expect(again.status).toBe(200);
    expect(again.body.data.supplier.balance).toBe('6000');
    const zero = await pay({ amount: '0' });
    expect(zero.status).toBe(422);
  });
});

describe('expenses, reports and alerts', () => {
  it('computes net sales, cost, expenses and profit on the server', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const item = await createItem(o, s.clinic.id); // cost 3000, price 5000, qty 10
    const receipt = await request(app)
      .post(`${org(s.clinic.id)}/sales/receipts`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        clientId: null,
        saleDate: '2026-12-02',
        paidAmount: '22000',
        lines: [
          { itemId: item.id, batchId: item.batchId, quantity: 4 },
          { manual: true, name: 'Consultation', quantity: 1, unitPrice: '2000' },
        ],
      });
    expect(receipt.status, JSON.stringify(receipt.body)).toBe(201);
    const stockLine = receipt.body.data.lines.find((l: { manual: boolean }) => !l.manual);
    // Return 1 restocked (cost back) on the 3rd.
    await request(app)
      .post(`${org(s.clinic.id)}/sales/receipts/${receipt.body.data.id}/returns`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        returnDate: '2026-12-03',
        reason: 'Unused',
        lines: [{ lineId: stockLine.id, quantity: 1, restock: true }],
      })
      .expect(201);

    const exp = (body: Record<string, unknown>) =>
      request(app)
        .post(`${org(s.clinic.id)}/expenses`)
        .set(bearer(o))
        .send({ requestId: randomUUID(), ...body });
    expect(
      (
        await exp({
          expenseDate: '2026-12-02',
          category: 'RENT',
          description: 'Rent',
          amount: '3000',
        })
      ).status,
    ).toBe(201);
    const removed = await exp({
      expenseDate: '2026-12-02',
      category: 'OTHER',
      description: 'Typo',
      amount: '999',
    });
    await request(app)
      .delete(`${org(s.clinic.id)}/expenses/${removed.body.data.id}`)
      .set(bearer(o))
      .expect(200);
    await exp({
      expenseDate: '2026-11-01',
      category: 'UTILITIES',
      description: 'Power (outside the period)',
      amount: '500',
    }).expect(201);
    const future = await exp({
      expenseDate: addDays(businessToday(), 1),
      category: 'RENT',
      description: 'x',
      amount: '1',
    });
    expect(future.status).toBe(400);

    const expenses = await request(app)
      .get(`${org(s.clinic.id)}/expenses?from=2026-12-01&to=2026-12-31`)
      .set(bearer(o));
    expect(expenses.body.data).toHaveLength(1);
    expect(expenses.body.meta.sum).toBe('3000');

    const report = await request(app)
      .get(`${org(s.clinic.id)}/finance/reports?from=2026-12-01&to=2026-12-31`)
      .set(bearer(o));
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    const r = report.body.data;
    expect(r.salesTotal).toBe('22000'); // 4×5000 + 2000
    expect(r.salesReturns).toBe('5000');
    expect(r.netSales).toBe('17000');
    expect(r.costOfSales).toBe('9000'); // 4×3000 − 1×3000 restocked
    expect(r.expenses).toBe('3000');
    expect(r.netProfit).toBe('5000');
    expect(r.uncostedLines).toBe(0);
    expect(r.topItems[0]).toEqual({ name: 'Newcastle vaccine', quantity: 3, amount: '15000' });
    expect(r.expensesByCategory).toEqual([{ category: 'RENT', amount: '3000' }]);

    const all = await request(app)
      .get(`${org(s.clinic.id)}/finance/reports`)
      .set(bearer(o));
    expect(all.body.data.expenses).toBe('3500');
    const bad = await request(app)
      .get(`${org(s.clinic.id)}/finance/reports?from=2026-12-31&to=2026-12-01`)
      .set(bearer(o));
    expect(bad.status).toBe(422);
  });

  it('lists stock, client and supplier dues in the alerts centre, filtered by permission', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const today = businessToday();
    const low = await createItem(o, s.clinic.id, {
      name: 'Low item',
      batch: { batchNo: 'L', quantity: 2 },
    });
    await createItem(o, s.clinic.id, { name: 'Plenty', batch: { batchNo: 'P', quantity: 50 } });
    const sup = await supplier(o, s.clinic.id);
    await buy(o, s.clinic.id, {
      supplierId: sup,
      purchaseDate: today,
      lines: [{ itemId: low.id, quantity: 1, unitCost: '1000' }],
      dueDate: addDays(today, 2),
    }).expect(201);
    // A client debt due tomorrow.
    const breeder = await request(app)
      .post(`${org(s.clinic.id)}/clinic-clients/breeders`)
      .set(bearer(o))
      .send({
        displayName: 'Abu Ali',
        phone: '07700000009',
        address: 'Mosul',
        animalTypes: 'Sheep',
      });
    await request(app)
      .post(`${org(s.clinic.id)}/sales/receipts`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        clientId: breeder.body.data.id,
        saleDate: today,
        paidAmount: '0',
        dueDate: addDays(today, 1),
        lines: [{ itemId: low.id, batchId: low.batchId, quantity: 1 }],
      })
      .expect(201);

    const ownerView = await request(app)
      .get(`${org(s.clinic.id)}/finance/alerts`)
      .set(bearer(o));
    expect(ownerView.status, JSON.stringify(ownerView.body)).toBe(200);
    const a = ownerView.body.data;
    expect(a.stock.map((x: { title: string }) => x.title)).toEqual(['Low item']);
    expect(a.stock[0].flags).toEqual(['LOW']);
    expect(a.clientDues).toHaveLength(1);
    expect(a.clientDues[0]).toMatchObject({ title: 'Abu Ali', amount: '5000', receiptNo: 1 });
    expect(a.supplierDues).toHaveLength(1);
    expect(a.supplierDues[0]).toMatchObject({ title: 'Al-Noor Pharma', amount: '1000' });
    expect(a.total).toBe(3);

    // STAFF: stock + client dues (role grants), never supplier dues.
    const staffView = await request(app)
      .get(`${org(s.clinic.id)}/finance/alerts`)
      .set(bearer(s.staff.accessToken));
    expect(staffView.status).toBe(200);
    expect(staffView.body.data.supplierDues).toEqual([]);
    expect(staffView.body.data.stock).toHaveLength(1);

    const outsider = await request(app)
      .get(`${org(s.clinic.id)}/finance/alerts`)
      .set(bearer(s.outsider.accessToken));
    expect(outsider.status).toBe(403);
  });
});

describe('permissions', () => {
  it('keeps suppliers, purchases, expenses and reports with the owner unless granted', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const st = s.staff.accessToken;
    for (const path of [
      'suppliers',
      'purchases',
      'purchase-returns',
      'expenses',
      'finance/reports',
    ]) {
      const res = await request(app)
        .get(`${org(s.clinic.id)}/${path}`)
        .set(bearer(st));
      expect(res.status, path).toBe(403);
    }
    const outsider = await request(app)
      .get(`${org(s.clinic.id)}/suppliers`)
      .set(bearer(s.outsider.accessToken));
    expect(outsider.status).toBe(403);

    // An explicit grant opens exactly that operation.
    const grant = await request(app)
      .post(`${org(s.clinic.id)}/supervisors`)
      .set(bearer(o))
      .send({ email: s.supervisor.email, permissions: ['expense.read', 'expense.manage'] });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    const sv = s.supervisor.accessToken;
    expect(
      (
        await request(app)
          .post(`${org(s.clinic.id)}/expenses`)
          .set(bearer(sv))
          .send({
            requestId: randomUUID(),
            expenseDate: '2026-12-01',
            category: 'SALARIES',
            description: 'Salary',
            amount: '100000',
          })
      ).status,
    ).toBe(201);
    expect(
      (
        await request(app)
          .get(`${org(s.clinic.id)}/finance/reports`)
          .set(bearer(sv))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`${org(s.clinic.id)}/suppliers`)
          .set(bearer(sv))
      ).status,
    ).toBe(403);

    // Farms have no finance module.
    const farmOwner = await registerApprovedVet(app);
    const farm = await createActiveOrganization(app, farmOwner.accessToken, s.admin.accessToken, {
      type: 'FARM',
      name: 'Farm',
    });
    const farmRes = await request(app)
      .get(`${org(farm.id)}/suppliers`)
      .set(bearer(farmOwner.accessToken));
    expect(farmRes.status).toBe(400);
  });
});
