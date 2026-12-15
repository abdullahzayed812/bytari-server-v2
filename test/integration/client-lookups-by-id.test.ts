/**
 * Adding breeders / fields / office customers by ID (bug: valid IDs answered
 * "not found"): every accepted ID form (bare, dashed, "ID:", the QR payload),
 * accurate reasons when nothing matches (another kind's ID — the farm STAFF
 * join code above all —, an inactive farm, the organization's own member),
 * and the office's registered-customer add with its type + duplicate guard.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildTestApp } from '../helpers/app.js';
import { closeTestDb, ensureSchema, getTestDb, resetDb } from '../helpers/db.js';
import {
  addOrganizationMember,
  bearer,
  createActiveOrganization,
  createFarm,
  registerAdmin,
  registerApprovedVet,
  registerUser,
} from '../helpers/factories.js';

const { app } = buildTestApp();
const API = '/api/v1';

beforeAll(() => ensureSchema());
beforeEach(() => resetDb());
afterAll(() => closeTestDb());

const clients = (orgId: string) => `${API}/organizations/${orgId}/clinic-clients`;
const customers = (orgId: string) => `${API}/organizations/${orgId}/office-customers`;

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const officeOwner = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const breeder = await registerUser(app, { firstName: 'Zuhair', lastName: 'Ali' });
  const farmOwner = await registerUser(app);
  const clinic = await createActiveOrganization(app, owner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Rahma Clinic',
  });
  const office = await createActiveOrganization(app, officeOwner.accessToken, admin.accessToken, {
    type: 'VETERINARY_OFFICE',
    name: 'Rahma Office',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: staff.id,
    role: 'STAFF',
  });
  const farm = await createFarm(app, farmOwner.accessToken, admin.accessToken, {
    name: 'Spring Farm',
  });
  const farms = await request(app)
    .get(`${API}/me/clinic-relations/farms`)
    .set(bearer(farmOwner.accessToken));
  const farmCode = farms.body.data[0].publicCode as string;
  const join = await request(app)
    .get(`${API}/organizations/${farm.id}/join-code`)
    .set(bearer(farmOwner.accessToken));
  expect(join.status, JSON.stringify(join.body)).toBe(200);
  const joinCode = join.body.data.joinCode as string;
  const me = await request(app).get(`${API}/auth/me`).set(bearer(breeder.accessToken));
  const userCode = me.body.data.user.publicCode as string;
  return {
    admin,
    owner,
    officeOwner,
    staff,
    breeder,
    farmOwner,
    clinic,
    office,
    farm,
    farmCode,
    joinCode,
    userCode,
  };
}

describe('add field by ID', () => {
  it('accepts the bare, dashed, "ID:" and QR forms and links the field', async () => {
    const s = await setup();
    const lookup = (farmCode: string) =>
      request(app)
        .post(`${clients(s.clinic.id)}/farm-lookup`)
        .set(bearer(s.owner.accessToken))
        .send({ farmCode });
    for (const form of [
      s.farmCode,
      s.farmCode.toLowerCase(),
      `${s.farmCode.slice(0, 3)}-${s.farmCode.slice(3)}`,
      `ID: ${s.farmCode}`,
      `bytari-field:${s.farmCode}`,
    ]) {
      const res = await lookup(form);
      expect(res.status, form).toBe(200);
      expect(res.body.data.farm, form).toMatchObject({ id: s.farm.id, publicCode: s.farmCode });
    }
    const added = await request(app)
      .post(`${clients(s.clinic.id)}/fields`)
      .set(bearer(s.owner.accessToken))
      .send({ farmCode: `bytari-field:${s.farmCode}` });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.data).toMatchObject({ kind: 'FIELD', linkStatus: 'LINKED' });
  });

  it('says WHY nothing matched: the staff join code, an account ID, an inactive farm, an unknown ID', async () => {
    const s = await setup();
    const lookup = (farmCode: string) =>
      request(app)
        .post(`${clients(s.clinic.id)}/farm-lookup`)
        .set(bearer(s.owner.accessToken))
        .send({ farmCode });

    const join = await lookup(s.joinCode);
    expect(join.body.data).toMatchObject({
      farm: null,
      miss: { reason: 'WRONG_KIND', kind: 'farmJoin' },
    });
    const account = await lookup(s.userCode);
    expect(account.body.data.miss).toEqual({ reason: 'WRONG_KIND', kind: 'account' });
    const unknown = await lookup('ZZZZZZZ');
    expect(unknown.body.data.miss).toEqual({ reason: 'NOT_FOUND' });

    await getTestDb()('organizations').where({ id: s.farm.id }).update({ status: 'SUSPENDED' });
    const inactive = await lookup(s.farmCode);
    expect(inactive.body.data.miss).toEqual({ reason: 'NOT_ACTIVE' });
  });
});

describe('add breeder by ID', () => {
  it('finds the account by every ID form and links it at once', async () => {
    const s = await setup();
    for (const form of [
      s.userCode,
      s.userCode.toLowerCase(),
      `ID: ${s.userCode.slice(0, 3)}-${s.userCode.slice(3)}`,
      `bytari-user:${s.userCode}`,
    ]) {
      const res = await request(app)
        .post(`${clients(s.clinic.id)}/account-lookup`)
        .set(bearer(s.owner.accessToken))
        .send({ query: form });
      expect(res.status, form).toBe(200);
      expect(res.body.data.account, form).toMatchObject({
        id: s.breeder.id,
        publicCode: s.userCode,
      });
    }
    const link = await request(app)
      .post(`${clients(s.clinic.id)}/breeder-links`)
      .set(bearer(s.owner.accessToken))
      .send({ userId: s.breeder.id });
    expect(link.status).toBe(200);
    expect(link.body.data).toMatchObject({ kind: 'BREEDER', linkStatus: 'LINKED' });
  });

  it('explains misses: a field ID, the clinic’s own staff, an unknown ID', async () => {
    const s = await setup();
    const lookup = (query: string) =>
      request(app)
        .post(`${clients(s.clinic.id)}/account-lookup`)
        .set(bearer(s.owner.accessToken))
        .send({ query });
    expect((await lookup(s.farmCode)).body.data.miss).toEqual({
      reason: 'WRONG_KIND',
      kind: 'field',
    });
    expect((await lookup(`bytari-field:${s.farmCode}`)).body.data.miss).toEqual({
      reason: 'WRONG_KIND',
      kind: 'field',
    });
    const staffMe = await request(app).get(`${API}/auth/me`).set(bearer(s.staff.accessToken));
    expect((await lookup(staffMe.body.data.user.publicCode)).body.data.miss).toEqual({
      reason: 'NOT_ELIGIBLE',
    });
    expect((await lookup('ZZZZZZZ')).body.data.miss).toEqual({ reason: 'NOT_FOUND' });
  });
});

describe('office customers — registered and virtual', () => {
  it('adds a registered customer by ID with its type, once', async () => {
    const s = await setup();
    const o = s.officeOwner.accessToken;
    const found = await request(app)
      .post(`${customers(s.office.id)}/account-lookup`)
      .set(bearer(o))
      .send({ query: `bytari-user:${s.userCode}` });
    expect(found.body.data.account).toMatchObject({ id: s.breeder.id });
    expect(found.body.data.existing).toBeNull();

    const added = await request(app)
      .post(`${customers(s.office.id)}/links`)
      .set(bearer(o))
      .send({ userId: s.breeder.id, customerType: 'VETERINARIAN' });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body.data).toMatchObject({
      kind: 'CUSTOMER',
      linkStatus: 'LINKED',
      customerType: 'VETERINARIAN',
      linkedUser: { id: s.breeder.id },
    });

    // The same account again → the existing file, never a second one.
    const again = await request(app)
      .post(`${customers(s.office.id)}/account-lookup`)
      .set(bearer(o))
      .send({ query: s.userCode });
    expect(again.body.data.existing).toMatchObject({
      id: added.body.data.id,
      linkStatus: 'LINKED',
    });
    const dup = await request(app)
      .post(`${customers(s.office.id)}/links`)
      .set(bearer(o))
      .send({ userId: s.breeder.id });
    expect(dup.status).toBe(409);

    // Found by the list search on the account ID (the dashboard customer search).
    const list = await request(app)
      .get(customers(s.office.id))
      .query({ search: s.userCode })
      .set(bearer(o));
    expect(list.body.data.map((c: { id: string }) => c.id)).toEqual([added.body.data.id]);
  });

  it('refuses a second virtual customer with the same phone unless confirmed', async () => {
    const s = await setup();
    const o = s.officeOwner.accessToken;
    const first = await request(app)
      .post(customers(s.office.id))
      .set(bearer(o))
      .send({ displayName: 'Zuhair', customerType: 'VETERINARIAN', phone: '07421300484' });
    expect(first.status).toBe(201);
    const second = await request(app)
      .post(customers(s.office.id))
      .set(bearer(o))
      .send({ displayName: 'Zuhair 2', customerType: 'BREEDER', phone: '+964 742 130 0484' });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('CLINIC_CLIENT_ALREADY_EXISTS');
    expect(second.body.error.details[0]).toMatchObject({
      rule: 'duplicatePhone',
      message: first.body.data.id,
    });
    const confirmed = await request(app).post(customers(s.office.id)).set(bearer(o)).send({
      displayName: 'Zuhair brother',
      customerType: 'BREEDER',
      phone: '07421300484',
      allowDuplicatePhone: true,
    });
    expect(confirmed.status).toBe(201);
  });
});
