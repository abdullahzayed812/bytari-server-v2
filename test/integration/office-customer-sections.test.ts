/**
 * Veterinary office ↔ customer icon customization ("تخصيص الأيقونات"): the
 * clinic–breeder section settings, on the office's own routes with kind
 * CUSTOMER fixed server-side — one / all / new / all+new, defaults for new
 * customers, per-customer layouts, viewer enforcement, isolation from the
 * clinic's breeder layouts, and authorization.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildTestApp } from '../helpers/app.js';
import { closeTestDb, ensureSchema, resetDb } from '../helpers/db.js';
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

const customers = (orgId: string) => `${API}/organizations/${orgId}/office-customers`;
const clinicClients = (orgId: string) => `${API}/organizations/${orgId}/clinic-clients`;
const mineRel = `${API}/me/clinic-relations`;
const mineAcc = `${API}/me/client-accounts`;

interface Section {
  key: string;
  active: boolean;
  quick: boolean;
  shared: boolean;
}
type Token = { accessToken: string; id: string };

async function setup() {
  const admin = await registerAdmin(app);
  const officeOwner = await registerApprovedVet(app);
  const officeStaff = await registerUser(app);
  const clinicOwner = await registerApprovedVet(app);
  const otherOfficeOwner = await registerApprovedVet(app);
  const customerA = await registerUser(app);
  const customerB = await registerUser(app);
  const outsider = await registerUser(app);
  const office = await createActiveOrganization(app, officeOwner.accessToken, admin.accessToken, {
    type: 'VETERINARY_OFFICE',
    name: 'Noor Office',
  });
  const otherOffice = await createActiveOrganization(
    app,
    otherOfficeOwner.accessToken,
    admin.accessToken,
    { type: 'VETERINARY_OFFICE', name: 'Other Office' },
  );
  const clinic = await createActiveOrganization(app, clinicOwner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Noor Clinic',
  });
  await addOrganizationMember(app, officeOwner.accessToken, office.id, {
    userId: officeStaff.id,
    role: 'STAFF',
  });
  return {
    officeOwner,
    officeStaff,
    clinicOwner,
    otherOfficeOwner,
    customerA,
    customerB,
    outsider,
    office,
    otherOffice,
    clinic,
  };
}

async function linkedCustomer(token: string, orgId: string, user: Token): Promise<string> {
  const res = await request(app)
    .post(`${customers(orgId)}/links`)
    .set(bearer(token))
    .send({ userId: user.id, customerType: 'BREEDER' });
  expect(res.status).toBe(200);
  return res.body.data.id as string;
}

async function sectionsOf(token: string, orgId: string, clientId: string): Promise<Section[]> {
  const res = await request(app)
    .get(`${customers(orgId)}/${clientId}`)
    .set(bearer(token));
  expect(res.status).toBe(200);
  return res.body.data.sections as Section[];
}

const find = (list: Section[], key: string) => list.find((s) => s.key === key)!;
const withChange = (list: Section[], key: string, change: Partial<Section>) =>
  list.map((s) => (s.key === key ? { ...s, ...change } : s));

async function viewerKeys(user: Token, relationId: string): Promise<string[]> {
  const res = await request(app).get(`${mineRel}/${relationId}`).set(bearer(user.accessToken));
  expect(res.status).toBe(200);
  return (res.body.data.sections as Section[]).map((s) => s.key);
}

describe('office customer icon customization', () => {
  it('hides / shows one customer’s icon, persists it, and enforces it on the customer’s side', async () => {
    const s = await setup();
    const o = s.officeOwner.accessToken;
    const a = await linkedCustomer(o, s.office.id, s.customerA);
    const b = await linkedCustomer(o, s.office.id, s.customerB);

    const before = await sectionsOf(o, s.office.id, a);
    expect(find(before, 'debt')).toMatchObject({ active: true, shared: true });
    expect(await viewerKeys(s.customerA, a)).toContain('debt');

    // Hide "الديون" from customer A only.
    const saved = await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(o))
      .send({
        clientId: a,
        scope: 'one',
        sections: withChange(before, 'debt', { shared: false }),
      });
    expect(saved.status).toBe(200);
    expect(find(saved.body.data as Section[], 'debt').shared).toBe(false);

    // Restored after "reload": the stored layout comes back as saved.
    expect(find(await sectionsOf(o, s.office.id, a), 'debt').shared).toBe(false);
    // Different customers keep different settings.
    expect(find(await sectionsOf(o, s.office.id, b), 'debt').shared).toBe(true);

    // Customer side: hidden icon is gone AND the data route refuses it (backend, not just UI).
    expect(await viewerKeys(s.customerA, a)).not.toContain('debt');
    expect(await viewerKeys(s.customerB, b)).toContain('debt');
    const blocked = await request(app).get(`${mineAcc}/${a}`).set(bearer(s.customerA.accessToken));
    expect(blocked.status).toBe(404);
    const allowed = await request(app).get(`${mineAcc}/${b}`).set(bearer(s.customerB.accessToken));
    expect(allowed.status).toBe(200);

    // Show it again.
    await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(o))
      .send({
        clientId: a,
        scope: 'one',
        sections: withChange(await sectionsOf(o, s.office.id, a), 'debt', { shared: true }),
      })
      .expect(200);
    expect(await viewerKeys(s.customerA, a)).toContain('debt');
    expect(
      (await request(app).get(`${mineAcc}/${a}`).set(bearer(s.customerA.accessToken))).status,
    ).toBe(200);

    // Deactivating hides it from the customer too.
    await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(o))
      .send({
        clientId: a,
        scope: 'one',
        sections: withChange(await sectionsOf(o, s.office.id, a), 'finreceipts', {
          active: false,
        }),
      })
      .expect(200);
    expect(await viewerKeys(s.customerA, a)).not.toContain('finreceipts');
  });

  it('applies to every customer ("all") and to new customers only ("future") or both', async () => {
    const s = await setup();
    const o = s.officeOwner.accessToken;
    const a = await linkedCustomer(o, s.office.id, s.customerA);
    const b = await linkedCustomer(o, s.office.id, s.customerB);
    const base = await sectionsOf(o, s.office.id, a);

    // all → every existing customer.
    await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(o))
      .send({ scope: 'all', sections: withChange(base, 'finstatement', { shared: false }) })
      .expect(200);
    for (const id of [a, b]) {
      expect(find(await sectionsOf(o, s.office.id, id), 'finstatement').shared).toBe(false);
    }

    // future → default for NEW customers; existing customers keep theirs.
    const defaults0 = await request(app)
      .get(`${customers(s.office.id)}/section-defaults`)
      .set(bearer(o));
    expect(defaults0.status).toBe(200);
    expect(find(defaults0.body.data as Section[], 'contact').shared).toBe(true);
    await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(o))
      .send({
        scope: 'future',
        sections: withChange(defaults0.body.data as Section[], 'contact', { shared: false }),
      })
      .expect(200);
    const defaults1 = await request(app)
      .get(`${customers(s.office.id)}/section-defaults`)
      .set(bearer(o));
    expect(find(defaults1.body.data as Section[], 'contact').shared).toBe(false);
    expect(find(await sectionsOf(o, s.office.id, a), 'contact').shared).toBe(true);

    const fresh = await request(app)
      .post(customers(s.office.id))
      .set(bearer(o))
      .send({ displayName: 'New one', customerType: 'BREEDER', phone: '07701239999' });
    expect(fresh.status).toBe(201);
    expect(find(fresh.body.data.sections as Section[], 'contact').shared).toBe(false);

    // allfuture → both.
    await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(o))
      .send({ scope: 'allfuture', sections: withChange(base, 'owner_catalog', { shared: false }) })
      .expect(200);
    expect(find(await sectionsOf(o, s.office.id, b), 'owner_catalog').shared).toBe(false);
    const defaults2 = await request(app)
      .get(`${customers(s.office.id)}/section-defaults`)
      .set(bearer(o));
    expect(find(defaults2.body.data as Section[], 'owner_catalog').shared).toBe(false);
  });

  it('keeps locked sections locked and unavailable medical sections off', async () => {
    const s = await setup();
    const o = s.officeOwner.accessToken;
    const a = await linkedCustomer(o, s.office.id, s.customerA);
    const base = await sectionsOf(o, s.office.id, a);
    const res = await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(o))
      .send({
        clientId: a,
        scope: 'one',
        sections: base.map((x) =>
          ['notes', 'finpay', 'vacc'].includes(x.key) ? { ...x, active: true, shared: true } : x,
        ),
      });
    expect(res.status).toBe(200);
    const out = res.body.data as Section[];
    expect(find(out, 'notes').shared).toBe(false);
    expect(find(out, 'finpay').shared).toBe(false);
    expect(find(out, 'vacc')).toMatchObject({ active: false, shared: false });
    const keys = await viewerKeys(s.customerA, a);
    expect(keys).not.toContain('notes');
    expect(keys).not.toContain('vacc');
  });

  it('isolates office customer layouts from clinic breeder layouts', async () => {
    const s = await setup();
    const o = s.officeOwner.accessToken;
    const c = s.clinicOwner.accessToken;
    const clinicDefaults0 = (
      await request(app)
        .get(`${clinicClients(s.clinic.id)}/section-defaults`)
        .query({ kind: 'BREEDER' })
        .set(bearer(c))
    ).body.data as Section[];

    // Office changes its default → the clinic's breeder default is untouched.
    const officeDefaults = (
      await request(app)
        .get(`${customers(s.office.id)}/section-defaults`)
        .set(bearer(o))
    ).body.data as Section[];
    await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(o))
      .send({
        scope: 'allfuture',
        sections: withChange(officeDefaults, 'contact', { shared: false }),
      })
      .expect(200);
    const clinicDefaults1 = (
      await request(app)
        .get(`${clinicClients(s.clinic.id)}/section-defaults`)
        .query({ kind: 'BREEDER' })
        .set(bearer(c))
    ).body.data as Section[];
    expect(clinicDefaults1).toEqual(clinicDefaults0);

    // The body can never pick another kind on the office route.
    const kindInBody = await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(o))
      .send({ kind: 'BREEDER', scope: 'all', sections: officeDefaults });
    expect(kindInBody.status).toBe(422);
    // The clinic route no longer accepts the CUSTOMER kind.
    const clinicCustomer = await request(app)
      .put(`${clinicClients(s.clinic.id)}/sections`)
      .set(bearer(c))
      .send({ kind: 'CUSTOMER', scope: 'all', sections: officeDefaults });
    expect(clinicCustomer.status).toBe(422);
    // An office cannot use the clinic routes, a clinic not the office routes.
    expect(
      (
        await request(app)
          .get(`${clinicClients(s.office.id)}/section-defaults`)
          .query({ kind: 'BREEDER' })
          .set(bearer(o))
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get(`${customers(s.clinic.id)}/section-defaults`)
          .set(bearer(c))
      ).status,
    ).toBe(400);
  });

  it('authorization: staff may customize; outsiders and other offices may not; another office’s customer 404s', async () => {
    const s = await setup();
    const o = s.officeOwner.accessToken;
    const a = await linkedCustomer(o, s.office.id, s.customerA);
    const base = await sectionsOf(o, s.office.id, a);
    const body = { clientId: a, scope: 'one', sections: base };

    await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(s.officeStaff.accessToken))
      .send(body)
      .expect(200);

    const outsider = await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(s.outsider.accessToken))
      .send(body);
    expect([403, 404]).toContain(outsider.status);
    const outsiderRead = await request(app)
      .get(`${customers(s.office.id)}/section-defaults`)
      .set(bearer(s.outsider.accessToken));
    expect([403, 404]).toContain(outsiderRead.status);

    // The customer themselves cannot change the office's layout.
    const self = await request(app)
      .put(`${customers(s.office.id)}/sections`)
      .set(bearer(s.customerA.accessToken))
      .send(body);
    expect([403, 404]).toContain(self.status);

    // Another office cannot touch this office's customer through its own org.
    const cross = await request(app)
      .put(`${customers(s.otherOffice.id)}/sections`)
      .set(bearer(s.otherOfficeOwner.accessToken))
      .send(body);
    expect(cross.status).toBe(404);

    // Unauthenticated.
    expect(
      (
        await request(app)
          .put(`${customers(s.office.id)}/sections`)
          .send(body)
      ).status,
    ).toBe(401);
  });
});
