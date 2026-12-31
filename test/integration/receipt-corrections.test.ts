/**
 * Receipt corrections + receipt currency + unnamed customers (Clinic V36 /
 * Office V47 dashboards, 2026-12-30).
 *
 * "حذف الوصل" never deletes: the receipt is voided once — stock comes back,
 * the outstanding debt is credited, what was paid is reported as a refund,
 * and reports drop it. "تعديل الوصل" = void + a corrected receipt in one
 * transaction; payments already received carry over to the corrected debt.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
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

const org = (orgId: string) => `${API}/organizations/${orgId}`;
const items = (orgId: string) => `${org(orgId)}/inventory/items`;
const sales = (orgId: string) => `${org(orgId)}/sales`;
const accounts = (orgId: string) => `${org(orgId)}/client-accounts`;

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const officeOwner = await registerApprovedVet(app);
  const outsider = await registerApprovedVet(app);
  const clinic = await createActiveOrganization(app, owner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Rahma Clinic',
  });
  const office = await createActiveOrganization(app, officeOwner.accessToken, admin.accessToken, {
    type: 'VETERINARY_OFFICE',
    name: 'Rahma Office',
  });
  const otherClinic = await createActiveOrganization(app, outsider.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Other Clinic',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: staff.id,
    role: 'STAFF',
  });
  return { owner, staff, officeOwner, outsider, clinic, office, otherClinic };
}

async function breeder(token: string, orgId: string, name = 'Abu Ali'): Promise<string> {
  const res = await request(app)
    .post(`${org(orgId)}/clinic-clients/breeders`)
    .set(bearer(token))
    .send({ displayName: name, phone: '07700000009', address: 'Mosul', animalTypes: 'Sheep' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id as string;
}

async function createItem(
  token: string,
  orgId: string,
  over: Record<string, unknown> = {},
): Promise<{ id: string; batchId: string }> {
  const res = await request(app)
    .post(items(orgId))
    .set(bearer(token))
    .send({
      name: 'Newcastle vaccine',
      itemType: 'VACCINE',
      unit: 'vial',
      barcode: null,
      salePrice: '5000',
      purchasePrice: '3000',
      batch: { batchNo: 'B-1', expiryDate: '2099-01-01', quantity: 10 },
      ...over,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.data.id, batchId: res.body.data.batches[0].id };
}

function sell(token: string, orgId: string, body: Record<string, unknown>) {
  return request(app)
    .post(`${sales(orgId)}/receipts`)
    .set(bearer(token))
    .send({ requestId: randomUUID(), saleDate: '2026-12-01', paidAmount: '0', ...body });
}

const voidReceipt = (token: string, orgId: string, id: string, reason = 'Wrong customer') =>
  request(app)
    .post(`${sales(orgId)}/receipts/${id}/void`)
    .set(bearer(token))
    .send({ reason });

const batchQty = async (batchId: string): Promise<number> =>
  (await getTestDb()('inventory_batches').where({ id: batchId }).first()).quantity as number;

const balance = async (token: string, orgId: string, clientId: string): Promise<string> =>
  (
    await request(app)
      .get(`${accounts(orgId)}/${clientId}`)
      .set(bearer(token))
  ).body.data.balance as string;

describe('"حذف الوصل" — void', () => {
  it('restores stock, credits the open debt, reports the paid part as a refund, and keeps history', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await breeder(o, s.clinic.id);
    const vac = await createItem(o, s.clinic.id);

    const sale = await sell(o, s.clinic.id, {
      clientId: bId,
      paidAmount: '5000',
      dueDate: '2026-12-20',
      lines: [
        { itemId: vac.id, batchId: vac.batchId, quantity: 4 },
        { manual: true, name: 'Farm visit', quantity: 1, unitPrice: '2000' },
      ],
    });
    expect(sale.status, JSON.stringify(sale.body)).toBe(201);
    const r = sale.body.data;
    expect(r.currency).toBe('IQD');
    expect(r.voided).toBeNull();
    expect(await batchQty(vac.batchId)).toBe(6);
    expect(await balance(o, s.clinic.id, bId)).toBe('17000'); // 22000 − 5000

    // A later payment of 7000 against the account.
    const paid = await request(app)
      .post(`${accounts(s.clinic.id)}/${bId}/payments`)
      .set(bearer(o))
      .send({ amount: '7000', entryDate: '2026-12-02', requestId: randomUUID() });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect(await balance(o, s.clinic.id, bId)).toBe('10000');

    // Staff hold sale.create / sale.return but not sale.delete.
    const denied = await voidReceipt(s.staff.accessToken, s.clinic.id, r.id);
    expect(denied.status).toBe(403);
    // Another organization never sees it.
    const foreign = await voidReceipt(s.outsider.accessToken, s.otherClinic.id, r.id);
    expect(foreign.status).toBe(404);
    // A reason is required.
    const noReason = await voidReceipt(o, s.clinic.id, r.id, '  ');
    expect(noReason.status).toBe(422);

    const v = await voidReceipt(o, s.clinic.id, r.id);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.data.voided).toMatchObject({
      reason: 'Wrong customer',
      debtCredit: '10000', // capped at the balance: 17000 owed − 7000 paid later
      refund: '12000', // 5000 at the sale + 7000 later
    });
    expect(v.body.data.remaining).toBe('0');
    expect(await batchQty(vac.batchId)).toBe(10);
    expect(await balance(o, s.clinic.id, bId)).toBe('0');

    // The ledger credit is sourced; the movement is SALE_VOID; the dispensing record shows it returned.
    const db = getTestDb();
    const entry = await db('client_account_entries')
      .where({ source_type: 'SALE_VOID', source_id: r.id })
      .first();
    expect(entry).toMatchObject({ entry_type: 'ADJUSTMENT', effect: 'CREDIT' });
    expect(
      await db('inventory_movements').where({ kind: 'SALE_VOID', receipt_id: r.id }),
    ).toHaveLength(1);
    const rec = await db('clinic_client_records').where({ clinic_client_id: bId }).first();
    expect(rec).toMatchObject({ dispensed_quantity: 4, returned_quantity: 4 });

    // The row is still there (history) and still immutable.
    expect(await db('sales_receipts').where({ id: r.id }).first()).toBeTruthy();
    await expect(db('sales_receipts').where({ id: r.id }).del()).rejects.toThrow(/immutable/);
    await expect(
      db('sales_receipts').where({ id: r.id }).update({ void_reason: 'changed' }),
    ).rejects.toThrow(/immutable/);

    // Once only; no return or correction afterwards.
    const again = await voidReceipt(o, s.clinic.id, r.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('SALE_RECEIPT_VOIDED');
    const line = r.lines.find((l: { manual: boolean }) => !l.manual);
    const ret = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/returns`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        returnDate: '2026-12-02',
        reason: 'x',
        lines: [{ lineId: line.id, quantity: 1, restock: true }],
      });
    expect(ret.status).toBe(409);
    expect(ret.body.error.code).toBe('SALE_RECEIPT_VOIDED');

    // Listed (marked) but out of the report, the debt filter and the client's materials.
    const list = await request(app)
      .get(`${sales(s.clinic.id)}/receipts`)
      .set(bearer(o));
    expect(list.body.data[0].voided).not.toBeNull();
    const withDebt = await request(app)
      .get(`${sales(s.clinic.id)}/receipts?withDebt=true`)
      .set(bearer(o));
    expect(withDebt.body.data).toHaveLength(0);
    const report = await request(app)
      .get(`${org(s.clinic.id)}/finance/reports?from=2026-12-01&to=2026-12-31`)
      .set(bearer(o));
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect(report.body.data.salesTotal).toBe('0');
    expect(report.body.data.topItems).toEqual([]);
    const mats = await request(app)
      .get(`${sales(s.clinic.id)}/clients/${bId}/items`)
      .set(bearer(o));
    expect(mats.body.data).toHaveLength(0);

    // Audited.
    const audit = await db('audit_logs').where({ action: 'SALES_RECEIPT_VOIDED', entity_id: r.id });
    expect(audit).toHaveLength(1);
  });

  it('voids a receipt with a return: only the un-returned stock comes back, the return stays counted once', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const vac = await createItem(o, s.clinic.id);
    const sale = await sell(o, s.clinic.id, {
      clientId: null,
      paidAmount: '15000',
      lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 3 }],
    });
    expect(sale.status, JSON.stringify(sale.body)).toBe(201);
    const r = sale.body.data;
    const ret = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/returns`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        returnDate: '2026-12-02',
        reason: 'Broken',
        lines: [{ lineId: r.lines[0].id, quantity: 1, restock: false }],
      });
    expect(ret.status).toBe(201);
    expect(await batchQty(vac.batchId)).toBe(7);

    const v = await voidReceipt(o, s.clinic.id, r.id);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect(v.body.data.voided).toMatchObject({ debtCredit: '0', refund: '10000' });
    expect(await batchQty(vac.batchId)).toBe(9); // 2 un-returned units back

    const report = await request(app)
      .get(`${org(s.clinic.id)}/finance/reports?from=2026-12-01&to=2026-12-31`)
      .set(bearer(o));
    expect(report.body.data.salesTotal).toBe('0');
    expect(report.body.data.salesReturns).toBe('0');
  });
});

describe('"تعديل الوصل" — void + reissue', () => {
  it('issues a corrected receipt in one transaction; payments carry over to the corrected debt', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await breeder(o, s.clinic.id);
    const vac = await createItem(o, s.clinic.id);

    const sale = await sell(o, s.clinic.id, {
      clientId: bId,
      paidAmount: '0',
      lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 4 }],
    });
    const r = sale.body.data;
    await request(app)
      .post(`${accounts(s.clinic.id)}/${bId}/payments`)
      .set(bearer(o))
      .send({ amount: '6000', entryDate: '2026-12-02', requestId: randomUUID() });
    expect(await balance(o, s.clinic.id, bId)).toBe('14000');

    const body = {
      requestId: randomUUID(),
      clientId: bId,
      saleDate: '2026-12-01',
      paidAmount: '0',
      reason: 'Quantity was 3',
      lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 3 }],
    };
    const denied = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/reissue`)
      .set(bearer(s.staff.accessToken))
      .send(body);
    expect(denied.status).toBe(403);

    const fixed = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/reissue`)
      .set(bearer(o))
      .send(body);
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(201);
    const n = fixed.body.data;
    expect(n).toMatchObject({
      receiptNo: 2,
      total: '15000',
      debtAmount: '15000',
      replaces: { id: r.id, receiptNo: 1 },
      voided: null,
    });
    expect(n.id).not.toBe(r.id);
    // 15000 new debt − the 6000 already paid.
    expect(await balance(o, s.clinic.id, bId)).toBe('9000');
    expect(await batchQty(vac.batchId)).toBe(7);

    const old = await request(app)
      .get(`${sales(s.clinic.id)}/receipts/${r.id}`)
      .set(bearer(o));
    expect(old.body.data.voided).toMatchObject({
      reason: 'Quantity was 3',
      debtCredit: '20000',
      refund: '0',
    });
    expect(old.body.data.replacedBy).toEqual({ id: n.id, receiptNo: 2 });

    // A retry returns the same corrected receipt; a second correction of the original is refused.
    const retry = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/reissue`)
      .set(bearer(o))
      .send(body);
    expect(retry.status).toBe(200);
    expect(retry.body.data.id).toBe(n.id);
    const twice = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/reissue`)
      .set(bearer(o))
      .send({ ...body, requestId: randomUUID() });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('SALE_RECEIPT_VOIDED');

    // Only the corrected receipt counts.
    const report = await request(app)
      .get(`${org(s.clinic.id)}/finance/reports?from=2026-12-01&to=2026-12-31`)
      .set(bearer(o));
    expect(report.body.data.salesTotal).toBe('15000');
    expect(report.body.data.receiptsCount).toBe(1);
  });

  it('rolls back the whole correction when the corrected receipt is invalid, and refuses one with returns', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const vac = await createItem(o, s.clinic.id);
    const sale = await sell(o, s.clinic.id, {
      clientId: null,
      paidAmount: '10000',
      lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 2 }],
    });
    const r = sale.body.data;

    // 12 units > the 10 that exist even after the original's 2 come back.
    const tooMany = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/reissue`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        clientId: null,
        saleDate: '2026-12-01',
        paidAmount: '60000',
        reason: 'x',
        lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 12 }],
      });
    expect(tooMany.status).toBe(409);
    expect(await batchQty(vac.batchId)).toBe(8);
    const still = await request(app)
      .get(`${sales(s.clinic.id)}/receipts/${r.id}`)
      .set(bearer(o));
    expect(still.body.data.voided).toBeNull();

    await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/returns`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        returnDate: '2026-12-02',
        reason: 'Broken',
        lines: [{ lineId: r.lines[0].id, quantity: 1, restock: true }],
      });
    const withReturn = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/reissue`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        clientId: null,
        saleDate: '2026-12-01',
        paidAmount: '5000',
        reason: 'x',
        lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 1 }],
      });
    expect(withReturn.status).toBe(409);
    expect(withReturn.body.error.code).toBe('SALE_RECEIPT_HAS_RETURNS');
  });
});

describe('unnamed customer ("بدون اسم" + a typed name)', () => {
  it('saves and shows the typed name; still cash only; refused together with a client', async () => {
    const s = await setup();
    const oo = s.officeOwner.accessToken;
    const item = await createItem(oo, s.office.id, { itemType: 'FEED', name: 'Feed', unit: 'bag' });
    const ok = await sell(oo, s.office.id, {
      clientId: null,
      customerName: '  Haji Mahmoud  ',
      paidAmount: '5000',
      lines: [{ itemId: item.id, batchId: item.batchId, quantity: 1 }],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.data).toMatchObject({ clientId: null, customerName: 'Haji Mahmoud' });

    const found = await request(app)
      .get(`${sales(s.office.id)}/receipts?search=Mahmoud`)
      .set(bearer(oo));
    expect(found.body.data.map((x: { id: string }) => x.id)).toEqual([ok.body.data.id]);

    const debt = await sell(oo, s.office.id, {
      clientId: null,
      customerName: 'Haji Mahmoud',
      paidAmount: '0',
      lines: [{ itemId: item.id, batchId: item.batchId, quantity: 1 }],
    });
    expect(debt.status).toBe(400);
    expect(debt.body.error.code).toBe('SALE_DEBT_NEEDS_CLIENT');

    const customer = await request(app)
      .post(`${org(s.office.id)}/office-customers`)
      .set(bearer(oo))
      .send({ displayName: 'Ali', phone: '07700000001', customerType: 'BREEDER' });
    expect(customer.status, JSON.stringify(customer.body)).toBe(201);
    const both = await sell(oo, s.office.id, {
      clientId: customer.body.data.id,
      customerName: 'Someone else',
      paidAmount: '5000',
      lines: [{ itemId: item.id, batchId: item.batchId, quantity: 1 }],
    });
    expect(both.status).toBe(422);
  });
});

describe('receipt currency ("عملة الوصل")', () => {
  it('is set in receipt settings, snapshotted on new receipts only, and kept by a correction', async () => {
    const s = await setup();
    const oo = s.officeOwner.accessToken;
    const base = `${org(s.office.id)}/receipt-settings`;
    const item = await createItem(oo, s.office.id, { itemType: 'FEED', name: 'Feed', unit: 'bag' });

    const before = await sell(oo, s.office.id, {
      clientId: null,
      paidAmount: '5000',
      lines: [{ itemId: item.id, batchId: item.batchId, quantity: 1 }],
    });
    expect(before.body.data.currency).toBe('IQD');

    const get = await request(app).get(base).set(bearer(oo));
    expect(get.body.data.currency).toBe('IQD');
    const colours = {
      template: get.body.data.template,
      lineColor: get.body.data.lineColor,
      secondaryColor: get.body.data.secondaryColor,
      softColor: get.body.data.softColor,
      bgColor: get.body.data.bgColor,
    };
    const bad = await request(app)
      .put(base)
      .set(bearer(oo))
      .send({ ...colours, currency: 'EUR' });
    expect(bad.status).toBe(422);
    const put = await request(app)
      .put(base)
      .set(bearer(oo))
      .send({ ...colours, currency: 'USD' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.data.currency).toBe('USD');
    // Omitted = kept (older clients send no currency).
    const keep = await request(app).put(base).set(bearer(oo)).send(colours);
    expect(keep.body.data.currency).toBe('USD');

    const after = await sell(oo, s.office.id, {
      clientId: null,
      paidAmount: '5000',
      lines: [{ itemId: item.id, batchId: item.batchId, quantity: 1 }],
    });
    expect(after.body.data.currency).toBe('USD');
    // Existing receipts keep theirs.
    const old = await request(app)
      .get(`${sales(s.office.id)}/receipts/${before.body.data.id}`)
      .set(bearer(oo));
    expect(old.body.data.currency).toBe('IQD');

    // A correction of the IQD receipt stays IQD.
    const fixed = await request(app)
      .post(`${sales(s.office.id)}/receipts/${before.body.data.id}/reissue`)
      .set(bearer(oo))
      .send({
        requestId: randomUUID(),
        clientId: null,
        saleDate: '2026-12-01',
        paidAmount: '10000',
        reason: 'Two bags',
        lines: [{ itemId: item.id, batchId: item.batchId, quantity: 2 }],
      });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(201);
    expect(fixed.body.data.currency).toBe('IQD');

    const none = await request(app)
      .put(base)
      .set(bearer(oo))
      .send({ ...colours, currency: 'NONE' });
    expect(none.body.data.currency).toBe('NONE');
  });
});

describe('"التنبيهات" — mark read / mark all read', () => {
  it('is per member, survives reloads, and an alert that changes condition is unread again', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const alerts = `${org(s.clinic.id)}/finance/alerts`;
    const low = await createItem(o, s.clinic.id, {
      name: 'Low item',
      lowStockThreshold: 5,
      batch: { batchNo: 'L-1', expiryDate: '2099-01-01', quantity: 2 },
    });
    await createItem(o, s.clinic.id, {
      name: 'Gone item',
      batch: { batchNo: 'G-1', expiryDate: '2099-01-01', quantity: 0 },
    });

    const first = await request(app).get(alerts).set(bearer(o));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data).toMatchObject({ total: 2, unread: 2 });
    const lowAlert = first.body.data.stock.find((a: { id: string }) => a.id === low.id);
    expect(lowAlert).toMatchObject({ key: `STOCK:${low.id}`, read: false });

    // One alert.
    const one = await request(app)
      .post(`${alerts}/read`)
      .set(bearer(o))
      .send({ keys: [lowAlert.key] });
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(one.body.data.unread).toBe(1);
    const again = await request(app).get(alerts).set(bearer(o));
    expect(again.body.data.unread).toBe(1);
    expect(again.body.data.stock.find((a: { id: string }) => a.id === low.id).read).toBe(true);

    // Another member's state is their own.
    const staff = await request(app).get(alerts).set(bearer(s.staff.accessToken));
    expect(staff.body.data.unread).toBe(2);

    // Low → out: the condition changed, so it is unread again.
    const corr = await request(app)
      .patch(`${items(s.clinic.id)}/${low.id}/batches/${low.batchId}`)
      .set(bearer(o))
      .send({ quantity: 0, reason: 'count' });
    expect(corr.status, JSON.stringify(corr.body)).toBe(200);
    const changed = await request(app).get(alerts).set(bearer(o));
    expect(changed.body.data.unread).toBe(2);

    // Mark all; bad bodies are refused; outsiders cannot.
    const all = await request(app).post(`${alerts}/read`).set(bearer(o)).send({});
    expect(all.status).toBe(200);
    expect(all.body.data).toMatchObject({ total: 2, unread: 0 });
    const bad = await request(app).post(`${alerts}/read`).set(bearer(o)).send({ keys: [] });
    expect(bad.status).toBe(422);
    const outsider = await request(app)
      .post(`${alerts}/read`)
      .set(bearer(s.outsider.accessToken))
      .send({});
    expect(outsider.status).toBe(403);
  });

  it('two due purchases of one supplier are two alerts, each marked on its own', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const alerts = `${org(s.clinic.id)}/finance/alerts`;
    const it1 = await createItem(o, s.clinic.id, { lowStockThreshold: 0 });
    const supplier = await request(app)
      .post(`${org(s.clinic.id)}/suppliers`)
      .set(bearer(o))
      .send({ name: 'Noor' });
    for (const dueDate of ['2026-01-10', '2026-01-20']) {
      const p = await request(app)
        .post(`${org(s.clinic.id)}/purchases`)
        .set(bearer(o))
        .send({
          requestId: randomUUID(),
          supplierId: supplier.body.data.id,
          purchaseDate: '2026-01-01',
          paidAmount: '0',
          dueDate,
          lines: [{ itemId: it1.id, quantity: 1, unitCost: '3000' }],
        });
      expect(p.status, JSON.stringify(p.body)).toBe(201);
    }

    const first = await request(app).get(alerts).set(bearer(o));
    const dues = first.body.data.supplierDues as { id: string; key: string }[];
    expect(first.body.data.unread).toBe(2);
    expect(dues.map((d) => d.id)).toEqual([supplier.body.data.id, supplier.body.data.id]);
    expect(new Set(dues.map((d) => d.key)).size).toBe(2);
    expect(dues[0]).not.toHaveProperty('keyId');

    const one = await request(app)
      .post(`${alerts}/read`)
      .set(bearer(o))
      .send({ keys: [dues[0]!.key] });
    expect(one.body.data.unread).toBe(1);
    const all = await request(app).post(`${alerts}/read`).set(bearer(o)).send({});
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    expect(all.body.data.unread).toBe(0);
    expect((await request(app).get(alerts).set(bearer(o))).body.data.unread).toBe(0);
  });
});
