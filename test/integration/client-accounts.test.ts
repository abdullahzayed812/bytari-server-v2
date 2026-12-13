/**
 * Client accounts, debt ledger & collections — clinics (breeders / fields) and
 * veterinary offices (customers), plus the client's own view.
 *
 * Covers the virtual-client → registered-user lifecycle end to end, the
 * organization isolation and permission matrix, ledger integrity (exact
 * integer money, overpayment, reversal rules, append-only storage),
 * idempotency and concurrency, the archive / leave / re-link privacy rules,
 * audit provenance and post-commit-only events.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { ALL_EVENTS } from '../../src/shared/events/event-bus.js';
import { buildTestApp } from '../helpers/app.js';
import { closeTestDb, ensureSchema, getTestDb, resetDb } from '../helpers/db.js';
import {
  addOrganizationMember,
  assignOrganizationSupervisor,
  bearer,
  createActiveOrganization,
  createFarm,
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

type Token = { accessToken: string; id: string };

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const vet = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const supervisor = await registerApprovedVet(app);
  const breeder = await registerUser(app);
  const outsider = await registerUser(app);
  const otherOwner = await registerApprovedVet(app);
  const officeOwner = await registerApprovedVet(app);
  const officeStaff = await registerUser(app);
  const clinic = await createActiveOrganization(app, owner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Rahma Clinic',
  });
  const otherClinic = await createActiveOrganization(
    app,
    otherOwner.accessToken,
    admin.accessToken,
    { type: 'CLINIC', name: 'Shifa Clinic' },
  );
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
  await addOrganizationMember(app, officeOwner.accessToken, office.id, {
    userId: officeStaff.id,
    role: 'STAFF',
  });
  return {
    admin,
    owner,
    vet,
    staff,
    supervisor,
    breeder,
    outsider,
    otherOwner,
    officeOwner,
    officeStaff,
    clinic,
    otherClinic,
    office,
  };
}

async function manualBreeder(
  token: string,
  orgId: string,
  name = 'Abu Ali',
  phone = '07700000009',
) {
  const res = await request(app)
    .post(`${clinicClients(orgId)}/breeders`)
    .set(bearer(token))
    .send({ displayName: name, phone, address: 'Mosul', animalTypes: 'Sheep' });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

async function manualCustomer(token: string, orgId: string, name = 'Ahmad') {
  const res = await request(app)
    .post(officeCustomers(orgId))
    .set(bearer(token))
    .send({ displayName: name, customerType: 'BREEDER', phone: '07701112222', address: 'Mosul' });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

function charge(token: string, orgId: string, clientId: string, amount: unknown, extra = {}) {
  return request(app)
    .post(`${accounts(orgId)}/${clientId}/charges`)
    .set(bearer(token))
    .send({
      amount,
      entryDate: '2026-11-25',
      description: 'Visit and exam',
      internalNote: 'staff-only remark',
      requestId: randomUUID(),
      ...extra,
    });
}

function pay(token: string, orgId: string, clientId: string, amount: unknown, extra = {}) {
  return request(app)
    .post(`${accounts(orgId)}/${clientId}/payments`)
    .set(bearer(token))
    .send({ amount, entryDate: '2026-11-26', requestId: randomUUID(), ...extra });
}

async function account(token: string, orgId: string, clientId: string) {
  const res = await request(app)
    .get(`${accounts(orgId)}/${clientId}`)
    .set(bearer(token));
  expect(res.status).toBe(200);
  return res.body.data as {
    balance: string;
    totalCharged: string;
    totalPaid: string;
    entryCount: number;
    acceptsCharges: boolean;
    openCharges: Array<{ entryId: string; remaining: string; amount: string }>;
    recentPayments: Array<{ id: string; amount: string; internalNote: string | null }>;
  };
}

/** The clinic asks the account to link a person's file; the user accepts. */
async function link(
  orgToken: string,
  userToken: Token,
  path: string,
  clientId: string,
  accept = true,
): Promise<void> {
  const req = await request(app)
    .post(path)
    .set(bearer(orgToken))
    .send({ userId: userToken.id, clientId });
  expect(req.status).toBe(200);
  expect(req.body.data.id).toBe(clientId);
  expect(req.body.data.linkStatus).toBe('PENDING');
  const res = await request(app)
    .post(`${mineRel}/${clientId}/respond`)
    .set(bearer(userToken.accessToken))
    .send({ accept });
  expect(res.status).toBe(200);
}

const ledgerCounts = async (clientId: string) => {
  const db = getTestDb();
  const entries = await db('client_account_entries').where({ client_id: clientId }).count('* as n');
  const accs = await db('client_accounts').where({ client_id: clientId }).count('* as n');
  return { entries: Number(entries[0]?.n ?? 0), accounts: Number(accs[0]?.n ?? 0) };
};

describe('virtual client → registered user: one account, history intact', () => {
  it('runs the full clinic breeder lifecycle (scenarios 1–16, 20)', async () => {
    const s = await setup();
    const o = s.owner.accessToken;

    // 1. A virtual breeder — no account, usable at once.
    const bId = await manualBreeder(o, s.clinic.id);
    // 2–4. Debt, partial payment, another debt.
    expect((await charge(o, s.clinic.id, bId, '100000')).status).toBe(201);
    expect((await pay(o, s.clinic.id, bId, 40000)).status).toBe(201);
    expect((await charge(o, s.clinic.id, bId, '25000', { entryDate: '2026-11-27' })).status).toBe(
      201,
    );
    const before = await account(o, s.clinic.id, bId);
    expect(before).toMatchObject({
      totalCharged: '125000',
      totalPaid: '40000',
      balance: '85000',
      entryCount: 3,
    });
    // Oldest charge absorbed the payment first (design `balances25`).
    expect(before.openCharges.map((c) => c.remaining)).toEqual(['25000', '60000']);

    // 5–6. The person registers and the identity is linked with THEIR consent.
    const linkedBefore = await ledgerCounts(bId);
    await link(o, s.breeder, `${clinicClients(s.clinic.id)}/breeder-links`, bId);

    // 10. Same balance, same entries, no new account (linking is not a transaction).
    const after = await account(o, s.clinic.id, bId);
    expect(after.balance).toBe(before.balance);
    expect(after.entryCount).toBe(3);
    expect(await ledgerCounts(bId)).toEqual(linkedBefore);

    // 7–8. The breeder sees the clinic card and the permitted history.
    const rels = await request(app)
      .get(mineRel)
      .query({ kind: 'BREEDER' })
      .set(bearer(s.breeder.accessToken));
    expect(rels.body.data.map((r: { relationId: string }) => r.relationId)).toEqual([bId]);
    const view = await request(app).get(`${mineAcc}/${bId}`).set(bearer(s.breeder.accessToken));
    expect(view.status).toBe(200);
    expect(view.body.data).toMatchObject({
      balance: '85000',
      totalCharged: '125000',
      totalPaid: '40000',
      openingBalance: '0',
      unread: 3,
    });
    // No internal note, no staff attribution in the client's view.
    expect(JSON.stringify(view.body.data)).not.toContain('staff-only');
    expect(view.body.data.recentPayments[0]).not.toHaveProperty('internalNote');
    expect(view.body.data.recentPayments[0]).not.toHaveProperty('createdByName');
    const st = await request(app)
      .get(`${mineAcc}/${bId}/statement`)
      .set(bearer(s.breeder.accessToken));
    expect(st.status).toBe(200);
    expect(st.body.data.rows.map((r: { balance: string }) => r.balance)).toEqual([
      '100000',
      '60000',
      '85000',
    ]);
    expect(st.body.data.currentBalance).toBe('85000');
    await request(app)
      .post(`${mineAcc}/${bId}/read`)
      .set(bearer(s.breeder.accessToken))
      .expect(200);
    expect(
      (await request(app).get(`${mineAcc}/${bId}`).set(bearer(s.breeder.accessToken))).body.data
        .unread,
    ).toBe(0);

    // 9. The clinic still sees everything (with its internal notes).
    const entries = await request(app)
      .get(`${accounts(s.clinic.id)}/${bId}/entries`)
      .set(bearer(o));
    expect(entries.body.data).toHaveLength(3);
    expect(
      entries.body.data.some(
        (e: { internalNote: string }) => e.internalNote === 'staff-only remark',
      ),
    ).toBe(true);

    // 11. A payment after linking updates the same account.
    expect((await pay(o, s.clinic.id, bId, '85000', { entryDate: '2026-11-28' })).status).toBe(201);
    expect((await account(o, s.clinic.id, bId)).balance).toBe('0');
    expect((await ledgerCounts(bId)).accounts).toBe(1);

    // 12–13. A second clinic's own, independent account for the same person.
    const b2 = await manualBreeder(s.otherOwner.accessToken, s.otherClinic.id, 'Abu Ali');
    await charge(s.otherOwner.accessToken, s.otherClinic.id, b2, 7000);
    await link(
      s.otherOwner.accessToken,
      s.breeder,
      `${clinicClients(s.otherClinic.id)}/breeder-links`,
      b2,
    );
    const both = await request(app)
      .get(mineRel)
      .query({ kind: 'BREEDER' })
      .set(bearer(s.breeder.accessToken));
    expect(both.body.data.map((r: { relationId: string }) => r.relationId).sort()).toEqual(
      [bId, b2].sort(),
    );
    expect(
      (await request(app).get(`${mineAcc}/${b2}`).set(bearer(s.breeder.accessToken))).body.data
        .balance,
    ).toBe('7000');
    expect(
      (await request(app).get(`${mineAcc}/${bId}`).set(bearer(s.breeder.accessToken))).body.data
        .balance,
    ).toBe('0');

    // 14. Neither clinic reaches the other's account — by id or via its own URL.
    expect(
      (
        await request(app)
          .get(`${accounts(s.clinic.id)}/${b2}`)
          .set(bearer(o))
      ).status,
    ).toBe(404);
    expect((await pay(o, s.clinic.id, b2, 1000)).status).toBe(404);
    expect(
      (
        await request(app)
          .get(`${accounts(s.otherClinic.id)}/${b2}`)
          .set(bearer(o))
      ).status,
    ).toBe(403);

    // 15. An unrelated user can't read or claim the history.
    expect(
      (await request(app).get(`${mineAcc}/${bId}`).set(bearer(s.outsider.accessToken))).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`${mineRel}/${bId}/respond`)
          .set(bearer(s.outsider.accessToken))
          .send({ accept: true })
      ).status,
    ).toBe(404);

    // 16. A duplicate link request neither re-links nor duplicates anything.
    const dup = await request(app)
      .post(`${clinicClients(s.clinic.id)}/breeder-links`)
      .set(bearer(o))
      .send({ userId: s.breeder.id, clientId: bId });
    expect(dup.status).toBe(409);
    expect(await ledgerCounts(bId)).toEqual({ entries: 4, accounts: 1 });

    // 20. Audit provenance: who requested, who accepted, every posting.
    const audit = await getTestDb()('audit_logs')
      .whereIn('entity_id', [bId])
      .orWhere(function auditEntries() {
        void this.where('entity_type', 'CLIENT_ACCOUNT_ENTRY').whereRaw(
          "metadata->>'clientId' = ?",
          [bId],
        );
      })
      .select('action', 'actor_user_id', 'metadata');
    const actions = audit.map((a: { action: string }) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'CLINIC_CLIENT_CREATED',
        'CLINIC_CLIENT_LINK_REQUESTED',
        'CLINIC_CLIENT_LINK_ACCEPTED',
        'CLIENT_ACCOUNT_CHARGE_RECORDED',
        'CLIENT_ACCOUNT_PAYMENT_RECORDED',
      ]),
    );
    const accepted = audit.find(
      (a: { action: string }) => a.action === 'CLINIC_CLIENT_LINK_ACCEPTED',
    );
    expect(accepted?.actor_user_id).toBe(s.breeder.id);
    const posted = audit.filter((a: { action: string }) => a.action.startsWith('CLIENT_ACCOUNT_'));
    expect(posted).toHaveLength(4);
    for (const p of posted) {
      // Amounts and ids only — never the description or the internal note.
      expect(JSON.stringify(p.metadata)).not.toMatch(/staff-only|Visit and exam/);
      expect(p.metadata).toMatchObject({
        organizationId: s.clinic.id,
        clientId: bId,
        currency: 'IQD',
      });
    }
  });

  it('17–18: concurrent link requests bind at most one account; two candidate files are never merged', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const fileA = await manualBreeder(o, s.clinic.id, 'Abu Ali', '07700000001');
    const fileB = await manualBreeder(o, s.clinic.id, 'Abu Ali', '07700000001');
    await charge(o, s.clinic.id, fileA, 1000);
    await charge(o, s.clinic.id, fileB, 2000);

    // Two accounts race for the same file.
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`${clinicClients(s.clinic.id)}/breeder-links`)
        .set(bearer(o))
        .send({ userId: s.breeder.id, clientId: fileA }),
      request(app)
        .post(`${clinicClients(s.clinic.id)}/breeder-links`)
        .set(bearer(o))
        .send({ userId: s.outsider.id, clientId: fileA }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const row = await getTestDb()('clinic_clients').where({ id: fileA }).first();
    expect([s.breeder.id, s.outsider.id]).toContain(row.linked_user_id);

    // The same account for a second candidate file is refused, not merged.
    const winner = row.linked_user_id as string;
    const again = await request(app)
      .post(`${clinicClients(s.clinic.id)}/breeder-links`)
      .set(bearer(o))
      .send({ userId: winner, clientId: fileB });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CLINIC_CLIENT_ALREADY_EXISTS');
    expect((await account(o, s.clinic.id, fileA)).balance).toBe('1000');
    expect((await account(o, s.clinic.id, fileB)).balance).toBe('2000');
    expect((await getTestDb()('clinic_clients').where({ id: fileB }).first()).link_status).toBe(
      'UNLINKED',
    );
  });

  it('19: leaving ends the client view; history stays with the clinic; a re-link shows only new entries + a carried balance', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 50000);
    await link(o, s.breeder, `${clinicClients(s.clinic.id)}/breeder-links`, bId);
    const b = bearer(s.breeder.accessToken);
    expect((await request(app).get(`${mineAcc}/${bId}`).set(b)).status).toBe(200);

    await request(app).post(`${mineRel}/${bId}/leave`).set(b).expect(200);
    expect((await request(app).get(`${mineAcc}/${bId}`).set(b)).status).toBe(404);
    expect((await request(app).get(`${mineAcc}/${bId}/statement`).set(b)).status).toBe(404);
    // The clinic keeps the history; no NEW debt on a relationship the client ended,
    // but collecting the existing one stays possible.
    const acc = await account(o, s.clinic.id, bId);
    expect(acc).toMatchObject({ balance: '50000', acceptsCharges: false });
    const refused = await charge(o, s.clinic.id, bId, 1000);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('CLIENT_ACCOUNT_CLOSED');
    expect((await pay(o, s.clinic.id, bId, 10000)).status).toBe(201);

    // Re-link (a fresh acceptance): entries before it are one carried balance.
    await link(o, s.breeder, `${clinicClients(s.clinic.id)}/breeder-links`, bId);
    await pay(o, s.clinic.id, bId, 5000, { entryDate: '2026-12-01' });
    const view = (await request(app).get(`${mineAcc}/${bId}`).set(b)).body.data;
    expect(view).toMatchObject({ balance: '35000', openingBalance: '40000', totalPaid: '5000' });
    const st = (await request(app).get(`${mineAcc}/${bId}/statement`).set(b)).body.data;
    expect(st.openingBalance).toBe('40000');
    expect(st.rows).toHaveLength(1);
    expect(st.rows[0]).toMatchObject({ credit: '5000', balance: '35000' });
  });
});

describe('permissions', () => {
  it('owner / vet / staff / supervisor grants follow the matrix; frontend hiding is not the boundary', async () => {
    const s = await setup();
    const bId = await manualBreeder(s.owner.accessToken, s.clinic.id);
    // VETERINARIAN and STAFF: read, charge, take payments — never reverse.
    expect((await charge(s.vet.accessToken, s.clinic.id, bId, 3000)).status).toBe(201);
    const p = await pay(s.staff.accessToken, s.clinic.id, bId, 1000);
    expect(p.status).toBe(201);
    expect(
      (
        await request(app)
          .post(`${accounts(s.clinic.id)}/${bId}/entries/${p.body.data.id}/reverse`)
          .set(bearer(s.staff.accessToken))
          .send({ reason: 'typo', requestId: randomUUID() })
      ).status,
    ).toBe(403);

    // A supervisor has nothing by role …
    await assignOrganizationSupervisor(app, s.owner.accessToken, s.clinic.id, {
      userId: s.supervisor.id,
      permissions: ['client.account.read'],
    });
    const sup = s.supervisor.accessToken;
    expect(
      (
        await request(app)
          .get(`${accounts(s.clinic.id)}/${bId}`)
          .set(bearer(sup))
      ).status,
    ).toBe(200);
    // … read-only grant: no mutation.
    expect((await charge(sup, s.clinic.id, bId, 1000)).status).toBe(403);
    expect((await pay(sup, s.clinic.id, bId, 1000)).status).toBe(403);

    // An outsider and another clinic's owner: nothing.
    expect(
      (await request(app).get(accounts(s.clinic.id)).set(bearer(s.outsider.accessToken))).status,
    ).toBe(403);
    expect((await charge(s.otherOwner.accessToken, s.clinic.id, bId, 1)).status).toBe(403);
    // Unauthenticated.
    expect((await request(app).get(`${accounts(s.clinic.id)}/${bId}`)).status).toBe(401);

    // The owner reverses (owner override).
    const rv = await request(app)
      .post(`${accounts(s.clinic.id)}/${bId}/entries/${p.body.data.id}/reverse`)
      .set(bearer(s.owner.accessToken))
      .send({ reason: 'typo', requestId: randomUUID() });
    expect(rv.status).toBe(201);
    expect((await account(s.owner.accessToken, s.clinic.id, bId)).balance).toBe('3000');
  });

  it('accounts exist only for clinics and offices; offices manage customers through their own routes', async () => {
    const s = await setup();
    const farm = await createFarm(app, s.outsider.accessToken, s.admin.accessToken, {
      name: 'Test Farm',
    });
    expect(
      (await request(app).get(accounts(farm.id)).set(bearer(s.outsider.accessToken))).status,
    ).toBe(400);
    // A clinic cannot use office customer routes and vice versa.
    expect(
      (await request(app).get(officeCustomers(s.clinic.id)).set(bearer(s.owner.accessToken)))
        .status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get(clinicClients(s.office.id))
          .query({ kind: 'BREEDER' })
          .set(bearer(s.officeOwner.accessToken))
      ).status,
    ).toBe(400);
  });
});

describe('ledger integrity', () => {
  it('rejects invalid amounts, future dates, overpayment and payment with no debt', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    for (const bad of [
      0,
      -5,
      1.5,
      '12.50',
      'abc',
      '1e5',
      1_000_000_001,
      Number.MAX_SAFE_INTEGER + 2,
    ]) {
      const r = await charge(o, s.clinic.id, bId, bad);
      expect(r.status, `amount ${String(bad)}`).toBe(422);
    }
    expect((await charge(o, s.clinic.id, bId, '١٢٬٠٠٠')).status).toBe(201); // Arabic digits → 12000
    expect((await charge(o, s.clinic.id, bId, 1000, { entryDate: '2999-01-01' })).status).toBe(400);
    // Unknown fields (e.g. trying to choose the type or the actor) are refused.
    expect((await charge(o, s.clinic.id, bId, 1000, { entryType: 'PAYMENT' })).status).toBe(422);
    expect((await charge(o, s.clinic.id, bId, 1000, { createdByUserId: s.vet.id })).status).toBe(
      422,
    );
    const over = await pay(o, s.clinic.id, bId, 12001);
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('CLIENT_ACCOUNT_OVERPAYMENT');
    expect((await pay(o, s.clinic.id, bId, 12000)).status).toBe(201);
    expect((await pay(o, s.clinic.id, bId, 1)).status).toBe(409);
    expect((await account(o, s.clinic.id, bId)).balance).toBe('0');
  });

  it('a repeated submission replays the same entry; reusing the id for something else is refused', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    const requestId = randomUUID();
    const first = await charge(o, s.clinic.id, bId, 5000, { requestId });
    const second = await charge(o, s.clinic.id, bId, 5000, { requestId });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect((await charge(o, s.clinic.id, bId, 6000, { requestId })).status).toBe(409);
    expect((await pay(o, s.clinic.id, bId, 5000, { requestId })).status).toBe(409);
    // Concurrent duplicates: still one entry.
    const rid = randomUUID();
    const burst = await Promise.all(
      [1, 2, 3].map(() => pay(o, s.clinic.id, bId, 1000, { requestId: rid })),
    );
    expect(burst.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(burst.map((r) => r.body.data.id)).size).toBe(1);
    expect(await ledgerCounts(bId)).toEqual({ entries: 2, accounts: 1 });
    expect((await account(o, s.clinic.id, bId)).balance).toBe('4000');
  });

  it('concurrent payments can never overdraw the balance', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 10000);
    const results = await Promise.all([
      pay(o, s.clinic.id, bId, 7000),
      pay(s.staff.accessToken, s.clinic.id, bId, 7000),
      pay(s.vet.accessToken, s.clinic.id, bId, 7000),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const acc = await account(o, s.clinic.id, bId);
    expect(acc).toMatchObject({ balance: '3000', totalPaid: '7000' });
  });

  it('reversal: once per entry, not of a reversal, never into a negative balance; history is kept', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    const c1 = await charge(o, s.clinic.id, bId, 10000);
    const p1 = await pay(o, s.clinic.id, bId, 8000);
    const rev = (entryId: string, requestId = randomUUID()) =>
      request(app)
        .post(`${accounts(s.clinic.id)}/${bId}/entries/${entryId}/reverse`)
        .set(bearer(o))
        .send({ reason: 'wrong amount', requestId });

    // The charge is covered by the payment: reverse the payment first.
    const blocked = await rev(c1.body.data.id);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('CLIENT_ACCOUNT_REVERSAL_BLOCKED');
    const rp = await rev(p1.body.data.id);
    expect(rp.status).toBe(201);
    expect(rp.body.data).toMatchObject({ type: 'REVERSAL', effect: 'DEBIT', amount: '8000' });
    expect((await rev(p1.body.data.id)).body.error.code).toBe('CLIENT_ACCOUNT_ALREADY_REVERSED');
    expect((await rev(rp.body.data.id)).body.error.code).toBe('CLIENT_ACCOUNT_ALREADY_REVERSED');
    expect((await rev(c1.body.data.id)).status).toBe(201);
    const acc = await account(o, s.clinic.id, bId);
    expect(acc).toMatchObject({ balance: '0', totalCharged: '0', totalPaid: '0', entryCount: 4 });
    expect(acc.openCharges).toEqual([]);
    // Another account's entry id 404s.
    const other = await manualBreeder(o, s.clinic.id, 'Other');
    expect(
      (
        await request(app)
          .post(`${accounts(s.clinic.id)}/${other}/entries/${p1.body.data.id}/reverse`)
          .set(bearer(o))
          .send({ reason: 'x', requestId: randomUUID() })
      ).status,
    ).toBe(404);
  });

  it('the database refuses edits and deletes of posted entries', async () => {
    const s = await setup();
    const bId = await manualBreeder(s.owner.accessToken, s.clinic.id);
    const c = await charge(s.owner.accessToken, s.clinic.id, bId, 1000);
    const db = getTestDb();
    await expect(
      db('client_account_entries').where({ id: c.body.data.id }).update({ amount: '1' }),
    ).rejects.toThrow(/append-only/);
    await expect(db('client_account_entries').where({ id: c.body.data.id }).del()).rejects.toThrow(
      /append-only/,
    );
    await expect(
      db('client_accounts').where({ client_id: bId }).update({ balance: '5' }),
    ).rejects.toThrow(/chk_client_accounts_balance/);
  });

  it('statement: opening balance, running balance, period filters and bad periods', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 100000, { entryDate: '2026-11-01' });
    await pay(o, s.clinic.id, bId, 30000, { entryDate: '2026-11-10' });
    await charge(o, s.clinic.id, bId, 20000, { entryDate: '2026-11-20' });
    const st = await request(app)
      .get(`${accounts(s.clinic.id)}/${bId}/statement`)
      .query({ from: '2026-11-5', to: '2026-11-15' })
      .set(bearer(o));
    expect(st.status).toBe(200);
    expect(st.body.data).toMatchObject({
      from: '2026-11-05',
      to: '2026-11-15',
      openingBalance: '100000',
      closingBalance: '70000',
      currentBalance: '90000',
      truncated: false,
    });
    expect(st.body.data.rows).toHaveLength(1);
    expect(
      (
        await request(app)
          .get(`${accounts(s.clinic.id)}/${bId}/statement`)
          .query({ from: '2026-12-01', to: '2026-11-01' })
          .set(bearer(o))
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get(`${accounts(s.clinic.id)}/${bId}/statement`)
          .query({ from: '2026-02-30' })
          .set(bearer(o))
      ).status,
    ).toBe(422);
  });

  it('debts page lists only outstanding accounts of this organization, with the totals', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const a = await manualBreeder(o, s.clinic.id, 'Abu Ali');
    const b = await manualBreeder(o, s.clinic.id, 'Omar Khalid');
    const c = await manualBreeder(o, s.clinic.id, 'Settled');
    await charge(o, s.clinic.id, a, 50000);
    await charge(o, s.clinic.id, b, 100000);
    await charge(o, s.clinic.id, c, 1000);
    await pay(o, s.clinic.id, c, 1000);
    const other = await manualBreeder(s.otherOwner.accessToken, s.otherClinic.id, 'Elsewhere');
    await charge(s.otherOwner.accessToken, s.otherClinic.id, other, 9999);

    const list = await request(app).get(accounts(s.clinic.id)).set(bearer(o));
    expect(list.body.data.map((d: { displayName: string }) => d.displayName)).toEqual([
      'Omar Khalid',
      'Abu Ali',
    ]);
    const sum = await request(app)
      .get(`${accounts(s.clinic.id)}/summary`)
      .set(bearer(o));
    expect(sum.body.data).toEqual({
      currency: 'IQD',
      totalOutstanding: '150000',
      debtorCount: 2,
      // No charge carries a due date here.
      overdueTotal: '0',
      overdueCount: 0,
    });
    const searched = await request(app)
      .get(accounts(s.clinic.id))
      .query({ search: 'omar' })
      .set(bearer(o));
    expect(searched.body.data).toHaveLength(1);
  });
});

describe('archived relationships', () => {
  it('an archived client takes no new debt but can still settle it; restore reopens', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 2000);
    await request(app)
      .post(`${clinicClients(s.clinic.id)}/${bId}/archive`)
      .set(bearer(o))
      .expect(200);
    expect((await charge(o, s.clinic.id, bId, 1000)).body.error.code).toBe('CLIENT_ACCOUNT_CLOSED');
    expect((await pay(o, s.clinic.id, bId, 500)).status).toBe(201);
    const list = await request(app).get(accounts(s.clinic.id)).set(bearer(o));
    expect(list.body.data[0]).toMatchObject({ clientId: bId, archived: true, balance: '1500' });
    await request(app)
      .post(`${clinicClients(s.clinic.id)}/${bId}/restore`)
      .set(bearer(o))
      .expect(200);
    expect((await charge(o, s.clinic.id, bId, 1000)).status).toBe(201);
  });
});

describe('veterinary office customers (V47 / V17)', () => {
  it('virtual customer → debts and payments → linked customer sees the office card and account', async () => {
    const s = await setup();
    const oo = s.officeOwner.accessToken;
    const cId = await manualCustomer(oo, s.office.id);
    // Staff of the office run the customer list and the collections by default.
    expect((await charge(s.officeStaff.accessToken, s.office.id, cId, 110000)).status).toBe(201);
    expect((await pay(s.officeStaff.accessToken, s.office.id, cId, 60000)).status).toBe(201);

    const lookup = await request(app)
      .post(`${officeCustomers(s.office.id)}/account-lookup`)
      .set(bearer(oo))
      .send({ query: (await getTestDb()('users').where({ id: s.breeder.id }).first()).email });
    expect(lookup.body.data.account.id).toBe(s.breeder.id);
    await link(oo, s.breeder, `${officeCustomers(s.office.id)}/links`, cId);

    // "مكاتبي البيطرية" lists it; "عياداتي" does not.
    const offices = await request(app)
      .get(mineRel)
      .query({ kind: 'CUSTOMER' })
      .set(bearer(s.breeder.accessToken));
    expect(offices.body.data).toHaveLength(1);
    expect(offices.body.data[0].clinic).toMatchObject({
      id: s.office.id,
      name: 'Rahma Office',
      type: 'VETERINARY_OFFICE',
    });
    const sectionKeys = offices.body.data[0].sections.map((x: { key: string }) => x.key);
    expect(sectionKeys).toEqual(expect.arrayContaining(['debt', 'owner_payments', 'finstatement']));
    expect(sectionKeys).not.toContain('vacc');
    expect(sectionKeys).not.toContain('notes');
    const clinicsList = await request(app)
      .get(mineRel)
      .query({ kind: 'BREEDER' })
      .set(bearer(s.breeder.accessToken));
    expect(clinicsList.body.data).toHaveLength(0);

    const view = await request(app).get(`${mineAcc}/${cId}`).set(bearer(s.breeder.accessToken));
    expect(view.body.data).toMatchObject({ balance: '50000', totalCharged: '110000' });
    const pays = await request(app)
      .get(`${mineAcc}/${cId}/payments`)
      .set(bearer(s.breeder.accessToken));
    expect(pays.body.data.map((p: { amount: string }) => p.amount)).toEqual(['60000']);
    // An office customer has no medical records to read.
    expect(
      (
        await request(app)
          .get(`${mineRel}/${cId}/records`)
          .query({ section: 'vacc' })
          .set(bearer(s.breeder.accessToken))
      ).status,
    ).toBe(404);

    // A LINKED customer's name comes from the account; the office edits contact data only.
    await request(app)
      .patch(`${officeCustomers(s.office.id)}/${cId}`)
      .set(bearer(oo))
      .send({ displayName: 'Renamed', address: 'Erbil' })
      .expect(200);
    const after = await request(app)
      .get(`${officeCustomers(s.office.id)}/${cId}`)
      .set(bearer(oo));
    expect(after.body.data).toMatchObject({ displayName: 'Ahmad', address: 'Erbil' });
    const counts = await request(app)
      .get(`${officeCustomers(s.office.id)}/counts`)
      .set(bearer(oo));
    expect(counts.body.data).toEqual({ active: 1, linked: 1, archived: 0 });
  });

  it('a clinic and an office keep separate accounts for the same person', async () => {
    const s = await setup();
    const bId = await manualBreeder(s.owner.accessToken, s.clinic.id);
    const cId = await manualCustomer(s.officeOwner.accessToken, s.office.id);
    await charge(s.owner.accessToken, s.clinic.id, bId, 1000);
    await charge(s.officeOwner.accessToken, s.office.id, cId, 2000);
    await link(s.owner.accessToken, s.breeder, `${clinicClients(s.clinic.id)}/breeder-links`, bId);
    await link(s.officeOwner.accessToken, s.breeder, `${officeCustomers(s.office.id)}/links`, cId);
    const b = bearer(s.breeder.accessToken);
    expect((await request(app).get(`${mineAcc}/${bId}`).set(b)).body.data.balance).toBe('1000');
    expect((await request(app).get(`${mineAcc}/${cId}`).set(b)).body.data.balance).toBe('2000');
    expect(
      (
        await request(app)
          .get(`${accounts(s.office.id)}/${bId}`)
          .set(bearer(s.officeOwner.accessToken))
      ).status,
    ).toBe(404);
  });
});

describe('fields (V12)', () => {
  it('no account on a field invitation never accepted; the farm owner reads the accepted field account', async () => {
    const s = await setup();
    const farmOwner = await registerUser(app);
    const farm = await createFarm(app, farmOwner.accessToken, s.admin.accessToken, {
      name: 'Spring',
    });
    void farm;
    const farms = await request(app).get(`${mineRel}/farms`).set(bearer(farmOwner.accessToken));
    const farmCode = farms.body.data[0].publicCode as string;
    const req = await request(app)
      .post(`${clinicClients(s.clinic.id)}/fields`)
      .set(bearer(s.owner.accessToken))
      .send({ farmCode });
    const fId = req.body.data.id as string;
    const pending = await charge(s.owner.accessToken, s.clinic.id, fId, 1000);
    expect(pending.status).toBe(409);
    expect(pending.body.error.code).toBe('CLIENT_ACCOUNT_CLOSED');
    await request(app)
      .post(`${mineRel}/${fId}/respond`)
      .set(bearer(farmOwner.accessToken))
      .send({ accept: true })
      .expect(200);
    expect((await charge(s.owner.accessToken, s.clinic.id, fId, 3000)).status).toBe(201);
    const view = await request(app).get(`${mineAcc}/${fId}`).set(bearer(farmOwner.accessToken));
    expect(view.status).toBe(200);
    expect(view.body.data.balance).toBe('3000');
    const debtors = await request(app).get(accounts(s.clinic.id)).set(bearer(s.owner.accessToken));
    expect(debtors.body.data[0]).toMatchObject({
      kind: 'FIELD',
      displayName: 'Spring',
      phone: null,
    });
  });
});

describe('viewer section sharing', () => {
  it('turning the debt section off hides the account from the client (server-side)', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const bId = await manualBreeder(o, s.clinic.id);
    await charge(o, s.clinic.id, bId, 1000);
    await link(o, s.breeder, `${clinicClients(s.clinic.id)}/breeder-links`, bId);
    const sections = (
      await request(app)
        .get(`${clinicClients(s.clinic.id)}/${bId}`)
        .set(bearer(o))
    ).body.data.sections as Array<{
      key: string;
      active: boolean;
      quick: boolean;
      shared: boolean;
    }>;
    await request(app)
      .put(`${clinicClients(s.clinic.id)}/sections`)
      .set(bearer(o))
      .send({
        kind: 'BREEDER',
        clientId: bId,
        scope: 'one',
        sections: sections.map((x) =>
          x.key === 'debt' || x.key === 'finstatement' ? { ...x, shared: false } : x,
        ),
      })
      .expect(200);
    const b = bearer(s.breeder.accessToken);
    expect((await request(app).get(`${mineAcc}/${bId}`).set(b)).status).toBe(404);
    expect((await request(app).get(`${mineAcc}/${bId}/statement`).set(b)).status).toBe(404);
  });
});

describe('post-commit events', () => {
  it('a failed posting publishes nothing; a visible posting notifies the client with ids only', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const seen: Array<{ name: string; payload: Record<string, unknown> }> = [];
    const off = container.eventBus.subscribe(ALL_EVENTS, (e) => {
      if (e.name.startsWith('client.account.'))
        seen.push({ name: e.name, payload: e.payload as Record<string, unknown> });
    });
    try {
      const bId = await manualBreeder(o, s.clinic.id);
      // Not linked yet: nobody to notify.
      await charge(o, s.clinic.id, bId, 1000);
      expect(seen).toHaveLength(0);
      await link(o, s.breeder, `${clinicClients(s.clinic.id)}/breeder-links`, bId);
      expect((await pay(o, s.clinic.id, bId, 5000)).status).toBe(409); // overpayment → rolled back
      expect(seen).toHaveLength(0);
      expect((await pay(o, s.clinic.id, bId, 400)).status).toBe(201);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.payload).toMatchObject({ relationId: bId, targetUserId: s.breeder.id });
      expect(seen[0]?.payload).not.toHaveProperty('amount');
      await expect
        .poll(
          async () =>
            (
              (await listNotifications(app, s.breeder.accessToken)).body.data as Array<{
                type: string;
              }>
            ).filter((n) => n.type === 'CLIENT_ACCOUNT_UPDATED').length,
        )
        .toBe(1);
    } finally {
      off();
    }
  });
});
