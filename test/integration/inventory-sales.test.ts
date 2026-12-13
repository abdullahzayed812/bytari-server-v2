/**
 * Inventory, sales receipts & returns (Clinic V36 / Office V47) — slice A.
 *
 * Stock, the ledger and the clinic dispensing records must move together in
 * one transaction; cost stays with management; retries never double-post;
 * concurrent sales of the last units can't both pass; a return lowers the
 * receipt's debt first and updates — never deletes — the dispensing record.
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

const items = (orgId: string) => `${API}/organizations/${orgId}/inventory/items`;
const sales = (orgId: string) => `${API}/organizations/${orgId}/sales`;
const accounts = (orgId: string) => `${API}/organizations/${orgId}/client-accounts`;
const clinicClients = (orgId: string) => `${API}/organizations/${orgId}/clinic-clients`;
const officeCustomers = (orgId: string) => `${API}/organizations/${orgId}/office-customers`;
const records = (orgId: string, clientId: string) =>
  `${API}/organizations/${orgId}/clinic-clients/${clientId}/records`;

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const breederUser = await registerUser(app);
  const outsider = await registerApprovedVet(app);
  const officeOwner = await registerApprovedVet(app);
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
  return { admin, owner, staff, breederUser, outsider, officeOwner, clinic, office, otherClinic };
}

async function breeder(token: string, orgId: string, name = 'Abu Ali'): Promise<string> {
  const res = await request(app)
    .post(`${clinicClients(orgId)}/breeders`)
    .set(bearer(token))
    .send({ displayName: name, phone: '07700000009', address: 'Mosul', animalTypes: 'Sheep' });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function createItem(
  token: string,
  orgId: string,
  over: Record<string, unknown> = {},
): Promise<{ id: string; batchId: string; body: Record<string, unknown> }> {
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
  return { id: res.body.data.id, batchId: res.body.data.batches[0].id, body: res.body.data };
}

function sell(token: string, orgId: string, body: Record<string, unknown>) {
  return request(app)
    .post(`${sales(orgId)}/receipts`)
    .set(bearer(token))
    .send({ requestId: randomUUID(), saleDate: '2026-12-01', paidAmount: '0', ...body });
}

const batchQty = async (batchId: string): Promise<number> =>
  (await getTestDb()('inventory_batches').where({ id: batchId }).first()).quantity as number;

describe('inventory items', () => {
  it('requires the item type, keeps cost with management, and refuses a duplicate barcode', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const noType = await request(app)
      .post(items(s.clinic.id))
      .set(bearer(o))
      .send({ name: 'X', unit: 'box', salePrice: '100', batch: { quantity: 1 } });
    expect(noType.status).toBe(422);

    // A type without any dose info is accepted.
    const vit = await createItem(o, s.clinic.id, {
      name: 'Vitamin AD3E',
      itemType: 'VITAMINS',
      barcode: '6281000000017',
      purchasePrice: null,
    });
    expect(vit.body.totalQuantity).toBe(10);

    const dup = await request(app)
      .post(items(s.clinic.id))
      .set(bearer(o))
      .send({
        name: 'Other',
        itemType: 'OTHER',
        unit: 'box',
        barcode: '6281000000017',
        salePrice: '1',
        batch: { quantity: 1 },
      });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('INVENTORY_BARCODE_TAKEN');

    // Staff see no purchase price and may not set one.
    const vac = await createItem(o, s.clinic.id);
    expect(vac.body.purchasePrice).toBe('3000');
    const asStaff = await request(app)
      .get(`${items(s.clinic.id)}/${vac.id}`)
      .set(bearer(s.staff.accessToken));
    expect(asStaff.status).toBe(200);
    expect(asStaff.body.data.purchasePrice).toBeNull();
    const staffCost = await request(app)
      .patch(`${items(s.clinic.id)}/${vac.id}`)
      .set(bearer(s.staff.accessToken))
      .send({ purchasePrice: '1' });
    expect(staffCost.status).toBe(403);

    // Another clinic can't read it.
    const foreign = await request(app)
      .get(`${items(s.otherClinic.id)}/${vac.id}`)
      .set(bearer(s.outsider.accessToken));
    expect(foreign.status).toBe(404);
  });

  it('adds a separate batch, corrects stock (owner only) and deletes only archived items', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const it1 = await createItem(o, s.clinic.id);
    const nb = await request(app)
      .post(`${items(s.clinic.id)}/${it1.id}/batches`)
      .set(bearer(o))
      .send({ batchNo: 'B-2', expiryDate: '2099-06-01', quantity: 5 });
    expect(nb.status).toBe(201);
    expect(nb.body.data.totalQuantity).toBe(15);
    expect(await batchQty(it1.batchId)).toBe(10);
    const same = await request(app)
      .post(`${items(s.clinic.id)}/${it1.id}/batches`)
      .set(bearer(o))
      .send({ batchNo: 'b-2', quantity: 1 });
    expect(same.status).toBe(409);

    const staffFix = await request(app)
      .patch(`${items(s.clinic.id)}/${it1.id}/batches/${it1.batchId}`)
      .set(bearer(s.staff.accessToken))
      .send({ quantity: 3, reason: 'count' });
    expect(staffFix.status).toBe(403);
    const fix = await request(app)
      .patch(`${items(s.clinic.id)}/${it1.id}/batches/${it1.batchId}`)
      .set(bearer(o))
      .send({ quantity: 7, reason: 'broken vials' });
    expect(fix.status).toBe(200);
    expect(fix.body.data.totalQuantity).toBe(12);
    expect(fix.body.data.movements[0]).toMatchObject({ kind: 'CORRECTION', quantityDelta: -3 });

    // Sold once, then archived + permanently deleted: the receipt keeps its line.
    const sale = await sell(o, s.clinic.id, {
      clientId: null,
      paidAmount: '5000',
      lines: [{ itemId: it1.id, batchId: it1.batchId, quantity: 1 }],
    });
    expect(sale.status).toBe(201);
    const notArchived = await request(app)
      .delete(`${items(s.clinic.id)}/${it1.id}`)
      .set(bearer(o));
    expect(notArchived.status).toBe(409);
    expect(
      (
        await request(app)
          .post(`${items(s.clinic.id)}/${it1.id}/archive`)
          .set(bearer(o))
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .delete(`${items(s.clinic.id)}/${it1.id}`)
          .set(bearer(o))
      ).status,
    ).toBe(204);
    const receipt = await request(app)
      .get(`${sales(s.clinic.id)}/receipts/${sale.body.data.id}`)
      .set(bearer(o));
    expect(receipt.body.data.lines[0]).toMatchObject({ name: 'Newcastle vaccine', itemId: null });
    const movements = await getTestDb()('inventory_movements').where({
      organization_id: s.clinic.id,
    });
    expect(movements.length).toBeGreaterThan(0);
    expect(movements.every((m: { item_id: string | null }) => m.item_id === null)).toBe(true);
  });
  it('flags low stock at the design default (≤ 5) unless the item sets its own threshold', async () => {
    const { owner, clinic } = await setup();
    const t = owner.accessToken;
    const low = await createItem(t, clinic.id, {
      name: 'Low default',
      batch: { batchNo: 'L', expiryDate: '2099-01-01', quantity: 5 },
    });
    expect(low.body.lowStock).toBe(true);
    const fine = await createItem(t, clinic.id, {
      name: 'Plenty',
      batch: { batchNo: 'P', expiryDate: '2099-01-01', quantity: 6 },
    });
    expect(fine.body.lowStock).toBe(false);
    const custom = await createItem(t, clinic.id, {
      name: 'Custom threshold',
      lowStockThreshold: 2,
      batch: { batchNo: 'C', expiryDate: '2099-01-01', quantity: 4 },
    });
    expect(custom.body.lowStock).toBe(false);
    const alerts = await request(app)
      .get(items(clinic.id))
      .query({ status: 'alerts' })
      .set(bearer(t));
    expect(alerts.status).toBe(200);
    expect(alerts.body.data.map((i: { id: string }) => i.id)).toEqual([low.id]);
  });
});

describe('sales receipts', () => {
  it('a credit vaccine sale to a breeder: stock out, one ledger charge, one dispensing record', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await breeder(o, s.clinic.id);
    const vac = await createItem(o, s.clinic.id);
    const feed = await createItem(o, s.clinic.id, {
      name: 'Layer feed',
      itemType: 'FEED',
      unit: 'bag',
      salePrice: '20000',
      batch: { quantity: 3 },
    });

    const res = await sell(s.staff.accessToken, s.clinic.id, {
      clientId: bId,
      paidAmount: '10000',
      dueDate: '2026-12-15',
      lines: [
        { itemId: vac.id, batchId: vac.batchId, quantity: 4 },
        { itemId: feed.id, batchId: feed.batchId, quantity: 1, unitPrice: '18000' },
        { manual: true, name: 'Farm visit', quantity: 1, unitPrice: '7000' },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const r = res.body.data;
    expect(r).toMatchObject({
      receiptNo: 1,
      customerName: 'Abu Ali',
      total: '45000',
      paidAmount: '10000',
      debtAmount: '35000',
      remaining: '35000',
      paymentMethod: 'PARTIAL',
      dueDate: '2026-12-15',
    });
    // Staff never get the cost.
    expect(r.lines.every((l: { unitCost: string | null }) => l.unitCost === null)).toBe(true);
    expect(await batchQty(vac.batchId)).toBe(6);
    expect(await batchQty(feed.batchId)).toBe(2);

    const acc = await request(app)
      .get(`${accounts(s.clinic.id)}/${bId}`)
      .set(bearer(o));
    expect(acc.body.data.balance).toBe('35000');
    expect(acc.body.data.openCharges[0]).toMatchObject({
      description: 'وصل #1',
      dueDate: '2026-12-15',
    });

    // The charge belongs to the receipt: the generic reverse refuses it.
    const entryId = acc.body.data.openCharges[0].entryId as string;
    const rev = await request(app)
      .post(`${accounts(s.clinic.id)}/${bId}/entries/${entryId}/reverse`)
      .set(bearer(o))
      .send({ reason: 'oops', requestId: randomUUID() });
    expect(rev.status).toBe(409);
    expect(rev.body.error.code).toBe('CLIENT_ACCOUNT_ENTRY_SOURCED');

    // Vaccine → one vacc dispensing record; feed and the manual line → nothing.
    const recs = await getTestDb()('clinic_client_records').where({ clinic_client_id: bId });
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ section: 'vacc', dispensed_quantity: 4, returned_quantity: 0 });
    // A breeder's medical sections are clinic-only.
    expect(recs[0].shared).toBe(false);
    const list = await request(app)
      .get(records(s.clinic.id, bId))
      .query({ section: 'vacc' })
      .set(bearer(o));
    expect(list.status).toBe(200);

    // Partial return of 2 vaccines back to stock: lowers the debt, updates the record.
    const vLine = r.lines.find((l: { itemId: string }) => l.itemId === vac.id);
    const ret = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/returns`)
      .set(bearer(s.staff.accessToken))
      .send({
        requestId: randomUUID(),
        returnDate: '2026-12-02',
        reason: 'Unopened',
        lines: [{ lineId: vLine.id, quantity: 2, restock: true }],
      });
    expect(ret.status, JSON.stringify(ret.body)).toBe(201);
    expect(ret.body.data.returns[0]).toMatchObject({
      total: '10000',
      debtCredit: '10000',
      refundAmount: '0',
    });
    expect(ret.body.data.remaining).toBe('25000');
    expect(await batchQty(vac.batchId)).toBe(8);
    const rec = await getTestDb()('clinic_client_records').where({ clinic_client_id: bId }).first();
    expect(rec.returned_quantity).toBe(2);

    // More than what is left is refused; a manual line is never returnable.
    const tooMany = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/returns`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        returnDate: '2026-12-02',
        reason: 'x',
        lines: [{ lineId: vLine.id, quantity: 3, restock: false }],
      });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.code).toBe('SALE_RETURN_EXCEEDS');
    const manual = r.lines.find((l: { manual: boolean }) => l.manual);
    const svc = await request(app)
      .post(`${sales(s.clinic.id)}/receipts/${r.id}/returns`)
      .set(bearer(o))
      .send({
        requestId: randomUUID(),
        returnDate: '2026-12-02',
        reason: 'x',
        lines: [{ lineId: manual.id, quantity: 1, restock: false }],
      });
    expect(svc.status).toBe(409);

    // Owner sees the cost of the receipt lines.
    const asOwner = await request(app)
      .get(`${sales(s.clinic.id)}/receipts/${r.id}`)
      .set(bearer(o));
    expect(asOwner.body.data.lines[0].unitCost).toBe('3000');
  });

  it('refuses an anonymous debt, an overpayment and an expired batch; a manual line moves no stock', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const vac = await createItem(o, s.clinic.id);
    const anon = await sell(o, s.clinic.id, {
      clientId: null,
      paidAmount: '0',
      lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 1 }],
    });
    expect(anon.status).toBe(400);
    expect(anon.body.error.code).toBe('SALE_DEBT_NEEDS_CLIENT');
    const over = await sell(o, s.clinic.id, {
      clientId: null,
      paidAmount: '9000',
      lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 1 }],
    });
    expect(over.status).toBe(400);
    expect(over.body.error.code).toBe('SALE_PAID_INVALID');

    const old = await createItem(o, s.clinic.id, {
      name: 'Old drug',
      itemType: 'VET_DRUG',
      batch: { batchNo: 'E-1', expiryDate: '2020-01-01', quantity: 5 },
    });
    const expired = await sell(o, s.clinic.id, {
      clientId: null,
      paidAmount: '5000',
      lines: [{ itemId: old.id, batchId: old.batchId, quantity: 1 }],
    });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe('INVENTORY_BATCH_EXPIRED');

    const cash = await sell(o, s.clinic.id, {
      clientId: null,
      paidAmount: '2500',
      lines: [{ manual: true, name: 'Injection fee', quantity: 1, unitPrice: '2500' }],
    });
    expect(cash.status).toBe(201);
    expect(cash.body.data).toMatchObject({
      paymentMethod: 'CASH',
      customerName: null,
      remaining: '0',
    });
    expect(await batchQty(vac.batchId)).toBe(10);
    // Nothing failed above left stock or numbers behind: this is receipt #1.
    expect(cash.body.data.receiptNo).toBe(1);
  });

  it('is idempotent per requestId and serializes concurrent sales of the last units', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const vac = await createItem(o, s.clinic.id, { batch: { batchNo: 'L', quantity: 3 } });
    const body = {
      requestId: randomUUID(),
      clientId: null,
      saleDate: '2026-12-01',
      paidAmount: '10000',
      lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 2 }],
    };
    const [a, b] = await Promise.all([
      request(app)
        .post(`${sales(s.clinic.id)}/receipts`)
        .set(bearer(o))
        .send(body),
      request(app)
        .post(`${sales(s.clinic.id)}/receipts`)
        .set(bearer(o))
        .send(body),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.data.id).toBe(b.body.data.id);
    expect(await batchQty(vac.batchId)).toBe(1);

    // Two different sales racing for 1 remaining unit: exactly one wins.
    const race = await Promise.all(
      [1, 2].map(() =>
        sell(o, s.clinic.id, {
          clientId: null,
          paidAmount: '5000',
          lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 1 }],
        }),
      ),
    );
    expect(race.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(await batchQty(vac.batchId)).toBe(0);
  });

  it('an office customer sale shows in the customer’s own receipts; no dispensing in an office', async () => {
    const s = await setup();
    const oo = s.officeOwner.accessToken;
    const cust = await request(app)
      .post(officeCustomers(s.office.id))
      .set(bearer(oo))
      .send({ displayName: 'Ahmad', customerType: 'BREEDER', phone: '07701112222' });
    expect(cust.status).toBe(201);
    const cId = cust.body.data.id as string;
    const link = await request(app)
      .post(`${officeCustomers(s.office.id)}/links`)
      .set(bearer(oo))
      .send({ userId: s.breederUser.id, clientId: cId });
    expect(link.status).toBe(200);
    expect(
      (
        await request(app)
          .post(`${API}/me/clinic-relations/${cId}/respond`)
          .set(bearer(s.breederUser.accessToken))
          .send({ accept: true })
      ).status,
    ).toBe(200);

    const drug = await createItem(oo, s.office.id, {
      name: 'Ivermectin',
      itemType: 'ANTIPARASITIC',
    });
    const sale = await sell(oo, s.office.id, {
      clientId: cId,
      paidAmount: '0',
      lines: [{ itemId: drug.id, batchId: drug.batchId, quantity: 2 }],
    });
    expect(sale.status).toBe(201);
    expect(
      await getTestDb()('clinic_client_records').where({ clinic_client_id: cId }),
    ).toHaveLength(0);

    const mine = await request(app)
      .get(`${API}/me/client-sales/${cId}/receipts`)
      .set(bearer(s.breederUser.accessToken));
    expect(mine.status).toBe(200);
    expect(mine.body.data[0]).toMatchObject({ receiptNo: 1, total: '10000', remaining: '10000' });
    expect(JSON.stringify(mine.body.data)).not.toContain('3000');
    expect(mine.body.data[0]).not.toHaveProperty('createdByName');

    // Someone else can't read them.
    const other = await request(app)
      .get(`${API}/me/client-sales/${cId}/receipts`)
      .set(bearer(s.staff.accessToken));
    expect(other.status).toBe(404);
  });

  it('refuses a sale to an archived client and keeps every write inside the organization', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await breeder(o, s.clinic.id);
    const vac = await createItem(o, s.clinic.id);
    expect(
      (
        await request(app)
          .post(`${clinicClients(s.clinic.id)}/${bId}/archive`)
          .set(bearer(o))
      ).status,
    ).toBe(200);
    const res = await sell(o, s.clinic.id, {
      clientId: bId,
      paidAmount: '5000',
      lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 1 }],
    });
    expect(res.status).toBe(409);

    // Another clinic can't sell this clinic's batch.
    const foreign = await sell(s.outsider.accessToken, s.otherClinic.id, {
      clientId: null,
      paidAmount: '5000',
      lines: [{ itemId: vac.id, batchId: vac.batchId, quantity: 1 }],
    });
    expect(foreign.status).toBe(409);
    expect(await batchQty(vac.batchId)).toBe(10);
  });
});
