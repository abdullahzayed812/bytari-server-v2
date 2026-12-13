/**
 * Client accounts — design pass (V36 / V47 / V18 / V12 / V17):
 *  - the user's public ID ("ID: …" + QR) as a lookup key for "ربط بالتطبيق",
 *    still consent-based and never exposed in the public directory;
 *  - "موعد التسديد" on charges: overdue views + the due-day notifications;
 *  - ADJUSTMENT (discount / write-off): owner-only, bounded, reversible,
 *    never counted as paid.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { parseUserPublicCode } from '../../src/modules/clinic-clients/application/clinic-client.service.js';
import { businessToday } from '../../src/shared/time/business-date.js';
import { buildTestApp } from '../helpers/app.js';
import { closeTestDb, ensureSchema, getTestDb, resetDb } from '../helpers/db.js';
import {
  addOrganizationMember,
  bearer,
  createActiveOrganization,
  listNotifications,
  registerAdmin,
  registerApprovedVet,
  registerUser,
} from '../helpers/factories.js';

const { app, container } = buildTestApp();
const API = '/api/v1';

beforeAll(() => ensureSchema());
beforeEach(() => resetDb());
afterAll(() => closeTestDb());

const clinicClients = (orgId: string) => `${API}/organizations/${orgId}/clinic-clients`;
const officeCustomers = (orgId: string) => `${API}/organizations/${orgId}/office-customers`;
const accounts = (orgId: string) => `${API}/organizations/${orgId}/client-accounts`;
const mineRel = `${API}/me/clinic-relations`;
const mineAcc = `${API}/me/client-accounts`;

/** Business-date arithmetic for fixtures (YYYY-MM-DD, UTC math on a date). */
function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const TODAY = businessToday();

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const vet = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const breeder = await registerUser(app);
  const officeOwner = await registerApprovedVet(app);
  const clinic = await createActiveOrganization(app, owner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Rahma Clinic',
  });
  const office = await createActiveOrganization(app, officeOwner.accessToken, admin.accessToken, {
    type: 'VETERINARY_OFFICE',
    name: 'Rahma Office',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: vet.id,
    role: 'VETERINARIAN',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: staff.id,
    role: 'STAFF',
  });
  return { admin, owner, vet, staff, breeder, officeOwner, clinic, office };
}

async function manualBreeder(token: string, orgId: string, name = 'Abu Ali') {
  const res = await request(app)
    .post(`${clinicClients(orgId)}/breeders`)
    .set(bearer(token))
    .send({ displayName: name, phone: '07700000009', address: 'Mosul', animalTypes: 'Sheep' });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

function charge(token: string, orgId: string, clientId: string, amount: unknown, extra = {}) {
  return request(app)
    .post(`${accounts(orgId)}/${clientId}/charges`)
    .set(bearer(token))
    .send({
      amount,
      entryDate: TODAY,
      description: 'Visit',
      requestId: randomUUID(),
      ...extra,
    });
}

function pay(token: string, orgId: string, clientId: string, amount: unknown, extra = {}) {
  return request(app)
    .post(`${accounts(orgId)}/${clientId}/payments`)
    .set(bearer(token))
    .send({ amount, entryDate: TODAY, requestId: randomUUID(), ...extra });
}

function adjust(token: string, orgId: string, clientId: string, amount: unknown, extra = {}) {
  return request(app)
    .post(`${accounts(orgId)}/${clientId}/adjustments`)
    .set(bearer(token))
    .send({
      amount,
      entryDate: TODAY,
      reason: 'Loyal client discount',
      requestId: randomUUID(),
      ...extra,
    });
}

async function getAccount(token: string, orgId: string, clientId: string) {
  const res = await request(app)
    .get(`${accounts(orgId)}/${clientId}`)
    .set(bearer(token));
  expect(res.status).toBe(200);
  return res.body.data as {
    balance: string;
    totalCharged: string;
    totalPaid: string;
    totalAdjusted: string;
    openCharges: Array<{
      entryId: string;
      remaining: string;
      dueDate: string | null;
      overdue: boolean;
    }>;
    recentPayments: Array<{ type: string; internalNote: string | null }>;
  };
}

async function linkAndAccept(
  orgToken: string,
  orgId: string,
  user: { id: string; accessToken: string },
  clientId: string,
) {
  await request(app)
    .post(`${clinicClients(orgId)}/breeder-links`)
    .set(bearer(orgToken))
    .send({ userId: user.id, clientId })
    .expect(200);
  await request(app)
    .post(`${mineRel}/${clientId}/respond`)
    .set(bearer(user.accessToken))
    .send({ accept: true })
    .expect(200);
}

async function myPublicCode(token: string): Promise<string> {
  const res = await request(app).get(`${API}/auth/me`).set(bearer(token));
  expect(res.status).toBe(200);
  return res.body.data.user.publicCode as string;
}

describe('user public ID ("ربط بالتطبيق" by ID / QR)', () => {
  it('parses typed and scanned forms, never a phone or a name', () => {
    expect(parseUserPublicCode('4k7mx2p')).toBe('4K7MX2P');
    expect(parseUserPublicCode(' ID: 4K7-MX2P ')).toBe('4K7MX2P');
    expect(parseUserPublicCode('bytari-user:4K7MX2P')).toBe('4K7MX2P');
    expect(parseUserPublicCode('07701234567')).toBeNull();
    expect(parseUserPublicCode('Abu Ali')).toBeNull();
    // Look-alike symbols are not in the alphabet.
    expect(parseUserPublicCode('4K7MX0P')).toBeNull();
  });

  it('every user gets a unique permanent code, on their own profile only', async () => {
    const s = await setup();
    const code = await myPublicCode(s.breeder.accessToken);
    expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{7}$/);
    expect(await myPublicCode(s.breeder.accessToken)).toBe(code); // permanent
    expect(await myPublicCode(s.staff.accessToken)).not.toBe(code);
    // The public directory never carries it.
    const pub = await request(app)
      .get(`${API}/users/${s.breeder.id}`)
      .set(bearer(s.staff.accessToken));
    expect(JSON.stringify(pub.body)).not.toContain(code);
  });

  it('finds the account by ID or QR; the link still needs the user to accept', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const code = await myPublicCode(s.breeder.accessToken);
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 30000);

    for (const query of [code, code.toLowerCase(), `bytari-user:${code}`, `ID: ${code}`]) {
      const res = await request(app)
        .post(`${clinicClients(s.clinic.id)}/account-lookup`)
        .set(bearer(o))
        .send({ query });
      expect(res.status).toBe(200);
      expect(res.body.data.account).toMatchObject({ id: s.breeder.id, publicCode: code });
    }
    const miss = await request(app)
      .post(`${clinicClients(s.clinic.id)}/account-lookup`)
      .set(bearer(o))
      .send({ query: 'ZZZZZZZ' });
    expect(miss.body.data.account).toBeNull();

    // Request → PENDING: nothing is shared, and the clinic sees no ID badge yet.
    await request(app)
      .post(`${clinicClients(s.clinic.id)}/breeder-links`)
      .set(bearer(o))
      .send({ userId: s.breeder.id, clientId: bId })
      .expect(200);
    const pending = await request(app)
      .get(`${clinicClients(s.clinic.id)}/${bId}`)
      .set(bearer(o));
    expect(pending.body.data.linkStatus).toBe('PENDING');
    expect(pending.body.data.linkedUser.publicCode).toBeNull();
    expect(
      (await request(app).get(`${mineAcc}/${bId}`).set(bearer(s.breeder.accessToken))).status,
    ).toBe(404);

    await request(app)
      .post(`${mineRel}/${bId}/respond`)
      .set(bearer(s.breeder.accessToken))
      .send({ accept: true })
      .expect(200);
    const linked = await request(app)
      .get(`${clinicClients(s.clinic.id)}/${bId}`)
      .set(bearer(o));
    expect(linked.body.data.linkedUser.publicCode).toBe(code);
    // Same row, same account, history intact — linking posted nothing.
    expect(linked.body.data.id).toBe(bId);
    const mine = await request(app).get(`${mineAcc}/${bId}`).set(bearer(s.breeder.accessToken));
    expect(mine.status).toBe(200);
    expect(mine.body.data.balance).toBe('30000');
    const entries = await getTestDb()('client_account_entries').where({ client_id: bId });
    expect(entries).toHaveLength(1);
  });

  it('an office finds its customer account by ID too', async () => {
    const s = await setup();
    const code = await myPublicCode(s.breeder.accessToken);
    const res = await request(app)
      .post(`${officeCustomers(s.office.id)}/account-lookup`)
      .set(bearer(s.officeOwner.accessToken))
      .send({ query: code });
    expect(res.status).toBe(200);
    expect(res.body.data.account?.id).toBe(s.breeder.id);
  });
});

describe('"موعد التسديد" — due dates and overdue', () => {
  it('validates the due date and carries it to every view', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    const before = await charge(o, s.clinic.id, bId, 1000, {
      entryDate: TODAY,
      dueDate: addDays(TODAY, -1),
    });
    expect(before.status).toBe(400); // service rule (BadRequest), not a schema error
    expect(JSON.stringify(before.body)).toContain('dueDate');
    expect((await charge(o, s.clinic.id, bId, 1000, { dueDate: '2026-02-30' })).status).toBe(422);

    const due = addDays(TODAY, 10);
    const c = await charge(o, s.clinic.id, bId, 5000, { dueDate: due });
    expect(c.status).toBe(201);
    expect(c.body.data.dueDate).toBe(due);
    const acc = await getAccount(o, s.clinic.id, bId);
    expect(acc.openCharges[0]).toMatchObject({ dueDate: due, overdue: false });

    await linkAndAccept(o, s.clinic.id, s.breeder, bId);
    const mine = await request(app).get(`${mineAcc}/${bId}`).set(bearer(s.breeder.accessToken));
    expect(mine.body.data.openCharges[0]).toMatchObject({ dueDate: due, overdue: false });
    const st = await request(app)
      .get(`${mineAcc}/${bId}/statement`)
      .set(bearer(s.breeder.accessToken));
    expect(st.body.data.rows[0].dueDate).toBe(due);
  });

  it('overdue = unpaid after FIFO allocation; debts page, summary and ledger filter agree', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const a = await manualBreeder(o, s.clinic.id, 'Late payer');
    const b = await manualBreeder(o, s.clinic.id, 'On time');
    // Overdue charges are back-dated (entry date ≤ due date < today).
    const old = addDays(TODAY, -20);
    await charge(o, s.clinic.id, a, 10000, { entryDate: old, dueDate: addDays(old, 5) });
    await charge(o, s.clinic.id, a, 4000, { entryDate: old, dueDate: addDays(old, 7) });
    await charge(o, s.clinic.id, a, 8000, { dueDate: addDays(TODAY, 3) });
    // 12 000 paid → covers the first charge and half of the second (oldest first).
    await pay(o, s.clinic.id, a, 12000);
    await charge(o, s.clinic.id, b, 9000, { dueDate: addDays(TODAY, 1) });

    const acc = await getAccount(o, s.clinic.id, a);
    const overdue = acc.openCharges.filter((x) => x.overdue);
    expect(overdue).toHaveLength(1);
    expect(overdue[0]?.remaining).toBe('2000');

    const debtors = await request(app).get(accounts(s.clinic.id)).set(bearer(o));
    const byId = new Map(
      (
        debtors.body.data as Array<{ clientId: string; overdueAmount: string; nextDueDate: string }>
      ).map((d) => [d.clientId, d]),
    );
    expect(byId.get(a)).toMatchObject({ overdueAmount: '2000', nextDueDate: addDays(old, 7) });
    expect(byId.get(b)).toMatchObject({ overdueAmount: '0', nextDueDate: addDays(TODAY, 1) });

    const only = await request(app)
      .get(accounts(s.clinic.id))
      .query({ overdue: 'true' })
      .set(bearer(o));
    expect((only.body.data as Array<{ clientId: string }>).map((d) => d.clientId)).toEqual([a]);

    const summary = await request(app)
      .get(`${accounts(s.clinic.id)}/summary`)
      .set(bearer(o));
    expect(summary.body.data).toMatchObject({
      totalOutstanding: '19000',
      overdueTotal: '2000',
      overdueCount: 1,
    });

    const ledger = await request(app)
      .get(`${accounts(s.clinic.id)}/${a}/entries`)
      .query({ overdue: 'true' })
      .set(bearer(o));
    expect(ledger.body.data).toHaveLength(1);
    expect(ledger.body.data[0].amount).toBe('4000');
  });
});

describe('due-day notifications', () => {
  it('notifies account staff and the linked client once per charge; paid debts and unlinked clients stay quiet for the client', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const linked = await manualBreeder(o, s.clinic.id, 'Linked');
    const virtualOnly = await manualBreeder(o, s.clinic.id, 'Virtual');
    const settled = await manualBreeder(o, s.clinic.id, 'Settled');
    await linkAndAccept(o, s.clinic.id, s.breeder, linked);

    const due = addDays(TODAY, 2);
    const c1 = await charge(o, s.clinic.id, linked, 5000, { dueDate: due });
    const c2 = await charge(o, s.clinic.id, virtualOnly, 3000, { dueDate: due });
    await charge(o, s.clinic.id, settled, 1000, { dueDate: due });
    await pay(o, s.clinic.id, settled, 1000);
    // Not due yet on the sweep day.
    await charge(o, s.clinic.id, virtualOnly, 700, { dueDate: addDays(TODAY, 9) });

    const dueDay = new Date(`${due}T09:00:00Z`);
    expect(await container.clientAccountService.publishDueCharges(dueDay)).toBe(2);

    const types = async (token: string) =>
      (
        (await listNotifications(app, token)).body.data as Array<{ type: string; entityId: string }>
      ).filter((n) => n.type.startsWith('CLIENT_ACCOUNT_DUE'));
    // Owner, vet and staff all hold client.account.read.
    for (const t of [o, s.vet.accessToken, s.staff.accessToken]) {
      await expect.poll(async () => (await types(t)).length).toBe(2);
      expect((await types(t)).every((n) => n.type === 'CLIENT_ACCOUNT_DUE_ORG')).toBe(true);
    }
    await expect.poll(async () => (await types(s.breeder.accessToken)).length).toBe(1);
    expect((await types(s.breeder.accessToken))[0]).toMatchObject({
      type: 'CLIENT_ACCOUNT_DUE',
      entityId: linked,
    });

    // Re-runs (hourly sweep, second node) announce nothing new.
    expect(await container.clientAccountService.publishDueCharges(dueDay)).toBe(0);
    expect(
      await container.clientAccountService.publishDueCharges(new Date(dueDay.getTime() + 3600_000)),
    ).toBe(0);
    await new Promise((r) => setTimeout(r, 200));
    expect((await types(o)).length).toBe(2);
    expect(c1.body.data.id).not.toBe(c2.body.data.id);
  });
});

describe('adjustments (discount / write-off)', () => {
  it('owner-only, bounded by the balance, reason required, never counted as paid', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 20000);
    await pay(o, s.clinic.id, bId, 5000);

    // VET / STAFF: no adjust permission by role.
    expect((await adjust(s.vet.accessToken, s.clinic.id, bId, 1000)).status).toBe(403);
    expect((await adjust(s.staff.accessToken, s.clinic.id, bId, 1000)).status).toBe(403);
    expect((await adjust(o, s.clinic.id, bId, 1000, { reason: '  ' })).status).toBe(422);
    expect((await adjust(o, s.clinic.id, bId, 15001)).status).toBe(409);
    expect((await adjust(o, s.clinic.id, bId, '12.5')).status).toBe(422);

    const rid = randomUUID();
    const a = await adjust(o, s.clinic.id, bId, 3000, { requestId: rid });
    expect(a.status).toBe(201);
    expect(a.body.data).toMatchObject({ type: 'ADJUSTMENT', effect: 'CREDIT', amount: '3000' });
    // Same request again → the same entry, no second posting.
    const replay = await adjust(o, s.clinic.id, bId, 3000, { requestId: rid });
    expect(replay.status).toBe(200);
    expect(replay.body.data.id).toBe(a.body.data.id);

    const acc = await getAccount(o, s.clinic.id, bId);
    expect(acc).toMatchObject({
      totalCharged: '20000',
      totalPaid: '5000',
      totalAdjusted: '3000',
      balance: '12000',
    });
    expect(acc.openCharges[0]?.remaining).toBe('12000');
    // "التسديدات اللاحقة" lists everything that lowered the debt, the reason staff-only.
    expect(acc.recentPayments.map((e) => e.type).sort()).toEqual(['ADJUSTMENT', 'PAYMENT']);
    expect(acc.recentPayments.find((e) => e.type === 'ADJUSTMENT')?.internalNote).toBe(
      'Loyal client discount',
    );

    // The statement shows it as a credit; the running balance agrees.
    const st = await request(app)
      .get(`${accounts(s.clinic.id)}/${bId}/statement`)
      .set(bearer(o));
    const last = st.body.data.rows.at(-1);
    expect(last).toMatchObject({ type: 'ADJUSTMENT', credit: '3000', balance: '12000' });

    // Reversible like any entry; the history keeps both.
    const rev = await request(app)
      .post(`${accounts(s.clinic.id)}/${bId}/entries/${a.body.data.id}/reverse`)
      .set(bearer(o))
      .send({ reason: 'entered by mistake', requestId: randomUUID() });
    expect(rev.status).toBe(201);
    expect(await getAccount(o, s.clinic.id, bId)).toMatchObject({
      totalAdjusted: '0',
      totalPaid: '5000',
      balance: '15000',
    });

    // Audit carries amounts and ids, never the reason text.
    const audit = await getTestDb()('audit_logs')
      .where({ action: 'CLIENT_ACCOUNT_ADJUSTMENT_RECORDED', entity_id: a.body.data.id })
      .first();
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain('Loyal client discount');
  });

  it('the client sees the adjustment without the internal reason', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 10000);
    await linkAndAccept(o, s.clinic.id, s.breeder, bId);
    await adjust(o, s.clinic.id, bId, 2500, { description: 'خصم' });
    const st = await request(app)
      .get(`${mineAcc}/${bId}/statement`)
      .set(bearer(s.breeder.accessToken));
    expect(st.status).toBe(200);
    const row = st.body.data.rows.find((r: { type: string }) => r.type === 'ADJUSTMENT');
    expect(row).toMatchObject({ description: 'خصم', credit: '2500', balance: '7500' });
    expect(JSON.stringify(st.body)).not.toContain('Loyal client discount');
    const mine = await request(app).get(`${mineAcc}/${bId}`).set(bearer(s.breeder.accessToken));
    expect(mine.body.data).toMatchObject({
      balance: '7500',
      totalPaid: '0',
      totalAdjusted: '2500',
    });
    expect(mine.body.data.recentPayments).toEqual([
      expect.objectContaining({ type: 'ADJUSTMENT', description: 'خصم', amount: '2500' }),
    ]);
    expect(mine.body.data.recentPayments[0]).not.toHaveProperty('internalNote');
  });

  it('concurrent payments and adjustments can never overdraw the balance', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 10000);
    const results = await Promise.all([
      pay(o, s.clinic.id, bId, 6000),
      adjust(o, s.clinic.id, bId, 6000),
      pay(o, s.clinic.id, bId, 6000),
      adjust(o, s.clinic.id, bId, 6000),
    ]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    const acc = await getAccount(o, s.clinic.id, bId);
    expect(acc.balance).toBe('4000');
  });

  it('organization isolation: another org cannot adjust or read this account', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 10000);
    // The office owner, on their own org URL with this client id → 404; on the clinic URL → 403.
    expect((await adjust(s.officeOwner.accessToken, s.office.id, bId, 100)).status).toBe(404);
    expect((await adjust(s.officeOwner.accessToken, s.clinic.id, bId, 100)).status).toBe(403);
  });
});
