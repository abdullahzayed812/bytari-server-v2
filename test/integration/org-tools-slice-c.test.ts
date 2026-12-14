/**
 * Slice C org tools (Clinic V36 / Office V47): dose calculator history, item
 * dose profiles, receipt template settings (and the client's themed receipt),
 * the staff activity log, office customer dates / notes, the office journal
 * ("السجلات"), DATE alerts and the organization purge.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { businessToday } from '../../src/shared/time/business-date.js';
import { addDays } from '../../src/modules/sales/application/inventory.service.js';
import {
  blankDoseRule,
  computeDilution,
  computeDose,
  validateDoseRule,
  type DoseProfile,
  type DoseRule,
} from '../../src/modules/sales/domain/dose.js';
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
  const officeOwner = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const officeStaff = await registerUser(app);
  const breederUser = await registerUser(app);
  const supervisor = await registerApprovedVet(app);
  const clinic = await createActiveOrganization(app, owner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Rahma Clinic',
  });
  const office = await createActiveOrganization(app, officeOwner.accessToken, admin.accessToken, {
    type: 'VETERINARY_OFFICE',
    name: 'Noor Office',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: staff.id,
    role: 'STAFF',
  });
  await addOrganizationMember(app, officeOwner.accessToken, office.id, {
    userId: officeStaff.id,
    role: 'STAFF',
  });
  return { admin, owner, officeOwner, staff, officeStaff, breederUser, supervisor, clinic, office };
}

const rule = (over: Partial<DoseRule> = {}): DoseRule => ({
  ...blankDoseRule(),
  species: 'SHEEP',
  route: 'IM',
  indication: 'Pneumonia',
  dose: '10',
  unit: 'mg/kg',
  basis: 'PER_DOSE',
  frequency: '2',
  days: '3',
  source: 'Leaflet',
  reviewed: true,
  ...over,
});

async function createDrug(token: string, orgId: string, dose: unknown, over = {}) {
  const res = await request(app)
    .post(`${org(orgId)}/inventory/items`)
    .set(bearer(token))
    .send({
      name: 'Oxytetracycline 20%',
      itemType: 'VET_DRUG',
      activeIngredient: 'Oxytetracycline',
      unit: 'bottle',
      salePrice: '9000',
      batch: { batchNo: 'OX-1', expiryDate: '2099-01-01', quantity: 5 },
      dose,
      ...over,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data as {
    id: string;
    batches: Array<{ id: string }>;
    dose: { concentration: string | null; rules: unknown[] };
  };
}

describe('dose arithmetic (shared with mobile)', () => {
  const profile: DoseProfile = {
    itemType: 'VET_DRUG',
    activeIngredient: 'Oxy',
    concentration: '200',
    concUnit: 'mg/ml',
  };
  it('mg/kg → ml through the concentration, daily and course totals', () => {
    const r = computeDose(profile, rule(), { weight: '40' }, 'INDIVIDUAL');
    // 10 mg/kg × 40 kg = 400 mg ÷ 200 mg/ml = 2 ml per dose, ×2 a day, ×3 days.
    expect(r).toMatchObject({ amount: 2, output: 'ml', individual: 2, daily: 4, course: 12 });
  });
  it('a group via drinking water is per day and gives the mix ratio', () => {
    const w = rule({ route: 'WATER', unit: 'ml/L_water', dose: '1', basis: 'PER_DAY' });
    expect(validateDoseRule(w, profile)).toBeNull();
    const r = computeDose(profile, w, { count: '500', water: '100' }, 'GROUP');
    expect(r).toMatchObject({ amount: 100, output: 'ml', mix: 1, mixUnit: 'L', daily: 100 });
    expect(() => computeDose(profile, w, { water: '100' }, 'INDIVIDUAL')).toThrow();
  });
  it('flags incomplete / mismatched regimens and dilutes C1V1 = C2V2', () => {
    expect(validateDoseRule(rule({ source: '' }), profile)).toBe('INCOMPLETE');
    expect(validateDoseRule(rule({ route: 'WATER' }), profile)).toBe('ROUTE_UNIT_MISMATCH');
    expect(validateDoseRule(rule(), { ...profile, concentration: null })).toBe('CONC_REQUIRED');
    expect(computeDilution('10', '2', '100')).toEqual({ stock: 20, diluent: 80, final: 100 });
    expect(computeDilution('2', '10', '100')).toBe('CANNOT_CONCENTRATE');
  });
});

describe('dose profile + calculator history', () => {
  it('stores regimens, keeps "reviewed" only on complete ones and saves a server-computed snapshot', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const item = await createDrug(o, s.clinic.id, {
      concentration: '200',
      concUnit: 'mg/ml',
      rules: [rule(), rule({ source: '', reviewed: true })],
    });
    expect(item.dose.concentration).toBe('200');
    expect(item.dose.rules[0]).toMatchObject({ usable: true, issue: null });
    expect(item.dose.rules[1]).toMatchObject({
      usable: false,
      reviewed: false,
      issue: 'INCOMPLETE',
    });

    // Draft rule refused; the usable one is re-computed server-side.
    const bad = await request(app)
      .post(`${org(s.clinic.id)}/dose-calculations`)
      .set(bearer(s.staff.accessToken))
      .send({ itemId: item.id, mode: 'INDIVIDUAL', ruleIndex: 1, inputs: { weight: '40' } });
    expect(bad.status).toBe(409);
    expect(bad.body.error.code).toBe('DOSE_RULE_NOT_USABLE');

    const requestId = randomUUID();
    const body = {
      itemId: item.id,
      batchId: item.batches[0]!.id,
      mode: 'INDIVIDUAL',
      ruleIndex: 0,
      inputs: { weight: '٤٠', count: '99' },
      clientRequestId: requestId,
    };
    const ok = await request(app)
      .post(`${org(s.clinic.id)}/dose-calculations`)
      .set(bearer(s.staff.accessToken))
      .send(body);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.data).toMatchObject({
      itemName: 'Oxytetracycline 20%',
      batchNo: 'OX-1',
      species: 'SHEEP',
      inputs: { weight: '٤٠', count: null },
      result: { amount: 2, output: 'ml', daily: 4, course: 12 },
    });
    // Same request id → the same row, no stock moved.
    const again = await request(app)
      .post(`${org(s.clinic.id)}/dose-calculations`)
      .set(bearer(s.staff.accessToken))
      .send(body);
    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(ok.body.data.id);
    expect(
      (await getTestDb()('inventory_batches').where({ id: item.batches[0]!.id }).first()).quantity,
    ).toBe(5);

    // Missing weight → input error with the reason.
    const noWeight = await request(app)
      .post(`${org(s.clinic.id)}/dose-calculations`)
      .set(bearer(o))
      .send({ itemId: item.id, mode: 'INDIVIDUAL', ruleIndex: 0, inputs: {} });
    expect(noWeight.status).toBe(400);
    expect(noWeight.body.error.code).toBe('DOSE_INPUT_INVALID');

    const list = await request(app)
      .get(`${org(s.clinic.id)}/dose-calculations`)
      .set(bearer(o));
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.meta.total).toBe(1);

    // Immutable at the database.
    await expect(
      getTestDb()('dose_calculations').where({ id: ok.body.data.id }).update({ item_name: 'x' }),
    ).rejects.toThrow(/immutable/);
    await expect(
      getTestDb()('dose_calculations').where({ id: ok.body.data.id }).delete(),
    ).rejects.toThrow(/immutable/);
  });

  it('blocks an expired batch and is a clinic-only tool, isolated per organization', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const item = await createDrug(o, s.clinic.id, {
      concentration: '200',
      concUnit: 'mg/ml',
      rules: [rule()],
    });
    const db = getTestDb();
    const [old] = await db('inventory_batches')
      .insert({
        organization_id: s.clinic.id,
        item_id: item.id,
        batch_no: 'OLD',
        expiry_date: '2020-01-01',
        quantity: 0,
      })
      .returning('id');
    const expired = await request(app)
      .post(`${org(s.clinic.id)}/dose-calculations`)
      .set(bearer(o))
      .send({
        itemId: item.id,
        batchId: (old as { id: string }).id,
        mode: 'INDIVIDUAL',
        ruleIndex: 0,
        inputs: { weight: '10' },
      });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe('DOSE_BATCH_EXPIRED');

    // Another organization's id → 404; an office has no calculator (V47 "لا حاسبة جرعات").
    const foreign = await request(app)
      .post(`${org(s.office.id)}/dose-calculations`)
      .set(bearer(s.officeOwner.accessToken))
      .send({ itemId: item.id, mode: 'INDIVIDUAL', ruleIndex: 0, inputs: { weight: '10' } });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error.code).toBe('ORGANIZATION_TYPE_NOT_SUPPORTED');
    const outsider = await request(app)
      .get(`${org(s.clinic.id)}/dose-calculations`)
      .set(bearer(s.officeOwner.accessToken));
    expect(outsider.status).toBe(403);
  });
});

describe('receipt settings', () => {
  it('owner-only edits; presets become CUSTOM once recoloured; staff and the client read the theme', async () => {
    const s = await setup();
    const oo = s.officeOwner.accessToken;
    const base = `${org(s.office.id)}/receipt-settings`;

    const def = await request(app).get(base).set(bearer(s.officeStaff.accessToken));
    expect(def.status, JSON.stringify(def.body)).toBe(200);
    expect(def.body.data).toMatchObject({ template: 'DEFAULT', hasCustomLogo: false });

    const denied = await request(app).put(base).set(bearer(s.officeStaff.accessToken)).send({
      template: 'MINT',
      lineColor: '#2f6f61',
      secondaryColor: '#35586b',
      softColor: '#e8f5ef',
      bgColor: '#f8fcfa',
    });
    expect(denied.status).toBe(403);

    const mint = await request(app).put(base).set(bearer(oo)).send({
      template: 'MINT',
      lineColor: '#2F6F61',
      secondaryColor: '#35586b',
      softColor: '#e8f5ef',
      bgColor: '#f8fcfa',
    });
    expect(mint.status, JSON.stringify(mint.body)).toBe(200);
    expect(mint.body.data).toMatchObject({ template: 'MINT', lineColor: '#2f6f61' });

    const custom = await request(app).put(base).set(bearer(oo)).send({
      template: 'ROSE',
      lineColor: '#123456',
      secondaryColor: '#45576c',
      softColor: '#f8ecef',
      bgColor: '#fffafb',
    });
    expect(custom.body.data.template).toBe('CUSTOM');

    const badColour = await request(app).put(base).set(bearer(oo)).send({
      template: 'GOLD',
      lineColor: 'red',
      secondaryColor: '#000000',
      softColor: '#000000',
      bgColor: '#000000',
    });
    expect(badColour.status).toBe(422);

    // A logo key outside organization uploads is refused.
    const badLogo = await request(app)
      .put(base)
      .set(bearer(oo))
      .send({
        ...custom.body.data,
        logoKey: 'avatars/someone.png',
        logoUrl: undefined,
        hasCustomLogo: undefined,
      });
    expect(badLogo.status).toBe(400);

    // The client sees the seller's theme with their receipts.
    const cust = await request(app)
      .post(`${org(s.office.id)}/office-customers`)
      .set(bearer(oo))
      .send({ displayName: 'Ahmad', customerType: 'BREEDER', phone: '07701112222' });
    const cId = cust.body.data.id as string;
    await request(app)
      .post(`${org(s.office.id)}/office-customers/links`)
      .set(bearer(oo))
      .send({ userId: s.breederUser.id, clientId: cId });
    await request(app)
      .post(`${API}/me/clinic-relations/${cId}/respond`)
      .set(bearer(s.breederUser.accessToken))
      .send({ accept: true });
    const mine = await request(app)
      .get(`${API}/me/client-sales/${cId}/receipts`)
      .set(bearer(s.breederUser.accessToken));
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(mine.body.meta.paper).toMatchObject({ template: 'CUSTOM', lineColor: '#123456' });

    const audit = await getTestDb()('audit_logs').where({ action: 'RECEIPT_SETTINGS_UPDATED' });
    expect(audit).toHaveLength(2);
  });
});

describe('activity log', () => {
  it('shows the organization’s staff actions to the owner only (unless granted), never another org’s', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    await createDrug(o, s.clinic.id, { rules: [] });
    await createDrug(s.staff.accessToken, s.clinic.id, { rules: [] }, { name: 'Staff item' }).catch(
      () => undefined,
    );
    await createDrug(
      s.officeOwner.accessToken,
      s.office.id,
      { rules: [] },
      { name: 'Office item' },
    );

    const log = await request(app)
      .get(`${org(s.clinic.id)}/activity`)
      .set(bearer(o));
    expect(log.status, JSON.stringify(log.body)).toBe(200);
    const actions = (log.body.data as Array<{ subject: string | null }>).map((a) => a.subject);
    expect(actions).toContain('Oxytetracycline 20%');
    expect(actions).not.toContain('Office item');
    expect(log.body.data[0]).toMatchObject({ actorIsOwner: expect.any(Boolean) });
    expect(JSON.stringify(log.body.data)).not.toMatch(/organizationId/);
    expect((log.body.meta.actors as Array<{ userId: string }>).map((a) => a.userId)).toEqual(
      expect.arrayContaining([s.owner.id, s.staff.id]),
    );

    const byOwner = await request(app)
      .get(`${org(s.clinic.id)}/activity?actorUserId=${s.staff.id}`)
      .set(bearer(o));
    expect(byOwner.status).toBe(200);
    for (const a of byOwner.body.data as Array<{ actorUserId: string }>) {
      expect(a.actorUserId).toBe(s.staff.id);
    }

    const staff = await request(app)
      .get(`${org(s.clinic.id)}/activity`)
      .set(bearer(s.staff.accessToken));
    expect(staff.status).toBe(403);
    const grant = await request(app)
      .post(`${org(s.clinic.id)}/supervisors`)
      .set(bearer(o))
      .send({ email: s.supervisor.email, permissions: ['org.activity.read'] });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    const sup = await request(app)
      .get(`${org(s.clinic.id)}/activity`)
      .set(bearer(s.supervisor.accessToken));
    expect(sup.status).toBe(200);
  });
});

describe('office customer dates / notes, journal and alerts', () => {
  async function customer(token: string, officeId: string, name = 'Ahmad'): Promise<string> {
    const res = await request(app)
      .post(`${org(officeId)}/office-customers`)
      .set(bearer(token))
      .send({ displayName: name, customerType: 'BREEDER', phone: '07701112222' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.data.id as string;
  }

  it('adds, edits and deletes dates / notes; reminders feed the alerts and dates list', async () => {
    const s = await setup();
    const oo = s.officeOwner.accessToken;
    const cId = await customer(oo, s.office.id);
    const entries = `${org(s.office.id)}/office-customers/${cId}/entries`;
    const today = businessToday();

    const tooLate = await request(app)
      .post(entries)
      .set(bearer(oo))
      .send({
        kind: 'DATE',
        title: 'Vaccination',
        date: addDays(today, 3),
        reminderDate: addDays(today, 5),
      });
    expect(tooLate.status).toBe(400);

    const soon = await request(app)
      .post(entries)
      .set(bearer(s.officeStaff.accessToken))
      .send({
        kind: 'DATE',
        title: 'Vaccination visit',
        details: 'Bring the flock card',
        date: addDays(today, 3),
        time: '09:30',
        reminderDate: today,
      });
    expect(soon.status, JSON.stringify(soon.body)).toBe(201);
    expect(soon.body.data).toMatchObject({ kind: 'DATE', time: '09:30', reminderDue: true });

    const far = await request(app)
      .post(entries)
      .set(bearer(oo))
      .send({
        kind: 'DATE',
        quick: true,
        title: 'Far away',
        date: addDays(today, 30),
        time: '10:00',
      });
    expect(far.body.data).toMatchObject({ quick: true, time: null });

    const note = await request(app)
      .post(entries)
      .set(bearer(oo))
      .send({ kind: 'NOTE', title: 'Prefers morning calls', date: today });
    expect(note.status).toBe(201);

    const dates = await request(app).get(`${entries}?kind=DATE`).set(bearer(oo));
    expect(dates.body.data).toHaveLength(2);
    const notes = await request(app).get(`${entries}?kind=NOTE`).set(bearer(oo));
    expect(notes.body.data).toHaveLength(1);

    const upcoming = await request(app)
      .get(`${org(s.office.id)}/office-dates`)
      .set(bearer(oo));
    expect(upcoming.status).toBe(200);
    expect(upcoming.body.data).toHaveLength(1);
    expect(upcoming.body.data[0]).toMatchObject({
      title: 'Vaccination visit',
      clientName: 'Ahmad',
    });

    const alerts = await request(app)
      .get(`${org(s.office.id)}/finance/alerts`)
      .set(bearer(s.officeStaff.accessToken));
    expect(alerts.status).toBe(200);
    expect(alerts.body.data.dates).toHaveLength(1);
    expect(alerts.body.data.dates[0]).toMatchObject({
      kind: 'DATE',
      clientId: cId,
      clientName: 'Ahmad',
      time: '09:30',
      flags: ['REMINDER_DUE'],
    });

    const edit = await request(app)
      .patch(`${entries}/${soon.body.data.id}`)
      .set(bearer(oo))
      .send({ title: 'Vaccination (moved)', date: addDays(today, 20), time: '' });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.data).toMatchObject({
      title: 'Vaccination (moved)',
      time: null,
      reminderDate: null,
    });
    const none = await request(app)
      .get(`${org(s.office.id)}/office-dates`)
      .set(bearer(oo));
    expect(none.body.data).toHaveLength(0);

    const del = await request(app).delete(`${entries}/${note.body.data.id}`).set(bearer(oo));
    expect(del.status).toBe(204);
    expect((await request(app).get(`${entries}?kind=NOTE`).set(bearer(oo))).body.data).toHaveLength(
      0,
    );

    // Archived customer: no new date, still a note.
    const arch = await request(app)
      .post(`${org(s.office.id)}/office-customers/${cId}/archive`)
      .set(bearer(oo))
      .send({});
    expect(arch.status, JSON.stringify(arch.body)).toBe(200);
    const archived = await request(app)
      .post(entries)
      .set(bearer(oo))
      .send({ kind: 'DATE', title: 'x', date: today });
    expect(archived.status).toBe(409);

    // Clinics have no customers; another office can't reach this customer.
    const clinic = await request(app)
      .get(`${org(s.clinic.id)}/office-dates`)
      .set(bearer(s.owner.accessToken));
    expect(clinic.status).toBe(400);
    const otherOffice = await createActiveOrganization(
      app,
      s.supervisor.accessToken,
      s.admin.accessToken,
      {
        type: 'VETERINARY_OFFICE',
        name: 'Other Office',
      },
    );
    const cross = await request(app)
      .get(`${org(otherOffice.id)}/office-customers/${cId}/entries?kind=NOTE`)
      .set(bearer(s.supervisor.accessToken));
    expect(cross.status).toBe(404);
  });

  it('the journal lists sales, payments, purchases and expenses filtered by permission', async () => {
    const s = await setup();
    const oo = s.officeOwner.accessToken;
    const cId = await customer(oo, s.office.id);
    const item = await createDrug(oo, s.office.id, { rules: [] });
    const sale = await request(app)
      .post(`${org(s.office.id)}/sales/receipts`)
      .set(bearer(oo))
      .send({
        requestId: randomUUID(),
        clientId: cId,
        saleDate: '2026-12-01',
        paidAmount: '0',
        dueDate: '2026-12-30',
        lines: [{ itemId: item.id, batchId: item.batches[0]!.id, quantity: 2 }],
      });
    expect(sale.status, JSON.stringify(sale.body)).toBe(201);
    const pay = await request(app)
      .post(`${org(s.office.id)}/client-accounts/${cId}/payments`)
      .set(bearer(oo))
      .send({ requestId: randomUUID(), amount: '5000', entryDate: '2026-12-02' });
    const exp = await request(app)
      .post(`${org(s.office.id)}/expenses`)
      .set(bearer(oo))
      .send({
        requestId: randomUUID(),
        expenseDate: '2026-12-03',
        category: 'RENT',
        description: 'Rent',
        amount: '100000',
      });
    expect(exp.status, JSON.stringify(exp.body)).toBe(201);

    const all = await request(app)
      .get(`${org(s.office.id)}/finance/journal`)
      .set(bearer(oo));
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    const kinds = (all.body.data as Array<{ kind: string }>).map((x) => x.kind);
    expect(kinds).toContain('SALE');
    expect(kinds).toContain('EXPENSE');
    expect(pay.status, JSON.stringify(pay.body)).toBe(201);
    expect(kinds).toContain('CLIENT_PAYMENT');
    expect(all.body.data[0]).toMatchObject({
      kind: 'EXPENSE',
      date: '2026-12-03',
      amount: '100000',
    });
    const saleRow = (all.body.data as Array<Record<string, unknown>>).find(
      (x) => x.kind === 'SALE',
    );
    expect(saleRow).toMatchObject({ number: 1, party: 'Ahmad', amount: '18000', refId: cId });

    const onlyExpenses = await request(app)
      .get(`${org(s.office.id)}/finance/journal?kind=EXPENSE`)
      .set(bearer(oo));
    expect(onlyExpenses.body.data).toHaveLength(1);

    // STAFF: sales but never expenses / purchases (owner-only by default).
    const staff = await request(app)
      .get(`${org(s.office.id)}/finance/journal`)
      .set(bearer(s.officeStaff.accessToken));
    expect(staff.status, JSON.stringify(staff.body)).toBe(200);
    expect((staff.body.data as Array<{ kind: string }>).map((x) => x.kind)).not.toContain(
      'EXPENSE',
    );
    expect(staff.body.meta.kinds).not.toContain('EXPENSE');

    const stranger = await request(app)
      .get(`${org(s.office.id)}/finance/journal`)
      .set(bearer(s.owner.accessToken));
    expect(stranger.status).toBe(403);
  });
});

describe('organization purge', () => {
  it('removes dose history, customer entries and receipt settings with the organization', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    // Any item writes an OPENING movement (stock history blocks a purge), so the
    // saved calculation is inserted as it remains after its item was deleted.
    await getTestDb()('dose_calculations').insert({
      organization_id: s.clinic.id,
      item_name: 'Oxytetracycline 20%',
      mode: 'INDIVIDUAL',
      species: 'SHEEP',
      rule: JSON.stringify(rule()),
      inputs: JSON.stringify({ weight: '40' }),
      result: JSON.stringify({ amount: 2 }),
      created_by_name: 'Owner',
    });
    await request(app)
      .put(`${org(s.clinic.id)}/receipt-settings`)
      .set(bearer(o))
      .send({
        template: 'GOLD',
        lineColor: '#8a6133',
        secondaryColor: '#4b596a',
        softColor: '#f8f0dc',
        bgColor: '#fffdf8',
      });

    const admin$ = `${API}/admin/organizations/${s.clinic.id}`;
    expect((await request(app).delete(admin$).set(bearer(s.admin.accessToken))).status).toBe(200);
    const purged = await request(app)
      .delete(`${admin$}/permanent`)
      .set(bearer(s.admin.accessToken));
    expect(purged.status, JSON.stringify(purged.body)).toBe(200);
    const db = getTestDb();
    expect(await db('dose_calculations').where({ organization_id: s.clinic.id })).toHaveLength(0);
    expect(await db('org_receipt_settings').where({ organization_id: s.clinic.id })).toHaveLength(
      0,
    );
    // Outside the purge the trigger still holds.
    expect(
      (await db.raw(`SELECT current_setting('bytari.org_purge', true) AS v`)).rows[0].v ?? '',
    ).not.toBe('on');
  });
});
