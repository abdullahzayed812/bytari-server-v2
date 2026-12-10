/**
 * Part 1 readiness review — clinic breeders / fields. Complements
 * `clinic-clients.test.ts` with the settings scopes, the permission matrix,
 * revocation on leave, archive / restore edge cases, account deletion, purge
 * and post-commit-only notifications.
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
  listNotifications,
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
const mine = `${API}/me/clinic-relations`;

type Section = { key: string; active: boolean; quick: boolean; shared: boolean };

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const vet = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const breeder = await registerUser(app);
  const farmOwner = await registerUser(app);
  const outsider = await registerUser(app);
  const otherOwner = await registerApprovedVet(app);
  const clinic = await createActiveOrganization(app, owner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Rahma Clinic',
  });
  const otherClinic = await createActiveOrganization(
    app,
    otherOwner.accessToken,
    admin.accessToken,
    { type: 'CLINIC', name: 'Other Clinic' },
  );
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: vet.id,
    role: 'VETERINARIAN',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: staff.id,
    role: 'STAFF',
  });
  const farm = await createFarm(app, farmOwner.accessToken, admin.accessToken, {
    name: 'Spring Farm',
  });
  // Give the farm contact details + a photo, so their exposure can be checked.
  await getTestDb()('farm_details').where({ organization_id: farm.id }).update({
    contact_phone: '+9647711111111',
    address: 'Private road 7',
    image_key: 'organization-files/farm-photo.jpg',
  });
  const farms = await request(app).get(`${mine}/farms`).set(bearer(farmOwner.accessToken));
  const farmCode = farms.body.data[0].publicCode as string;
  return {
    admin,
    owner,
    vet,
    staff,
    breeder,
    farmOwner,
    outsider,
    otherOwner,
    clinic,
    otherClinic,
    farm,
    farmCode,
  };
}

async function manualBreeder(token: string, orgId: string, name = 'Abu Ali') {
  const res = await request(app)
    .post(`${clients(orgId)}/breeders`)
    .set(bearer(token))
    .send({ displayName: name, phone: '07700000009', address: 'Mosul', animalTypes: 'Sheep' });
  expect(res.status).toBe(201);
  return res.body.data as { id: string; sections: Section[] };
}

async function linkBreeder(
  ownerToken: string,
  breederToken: string,
  orgId: string,
  userId: string,
) {
  const req = await request(app)
    .post(`${clients(orgId)}/breeder-links`)
    .set(bearer(ownerToken))
    .send({ userId });
  expect(req.status).toBe(200);
  const id = req.body.data.id as string;
  const ok = await request(app)
    .post(`${mine}/${id}/respond`)
    .set(bearer(breederToken))
    .send({ accept: true });
  expect(ok.status).toBe(200);
  return id;
}

const layout = (base: Section[], change: (s: Section) => Section): Section[] => base.map(change);

describe('section settings scopes', () => {
  it('one / all / future / allfuture persist as specified; locks never lift; "future" leaves existing cards alone', async () => {
    const { owner, clinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id, 'A');
    const b = await manualBreeder(owner.accessToken, clinic.id, 'B');
    const db = getTestDb();
    const base = a.sections;

    // Try to share EVERYTHING (incl. locked medical sections).
    const shareAll = layout(base, (s) => ({ ...s, shared: true }));

    // one → only A, and the locked sections stay unshared in the database.
    const one = await request(app)
      .put(`${clients(clinic.id)}/sections`)
      .set(bearer(owner.accessToken))
      .send({ kind: 'BREEDER', clientId: a.id, scope: 'one', sections: shareAll });
    expect(one.status).toBe(200);
    const rowA = await db('clinic_clients').where({ id: a.id }).first();
    const storedA = rowA.sections as Section[];
    expect(storedA.find((s) => s.key === 'vacc')!.shared).toBe(false);
    expect(storedA.find((s) => s.key === 'notes')!.shared).toBe(false);
    expect(storedA.find((s) => s.key === 'debt')!.shared).toBe(true);
    expect((await db('clinic_clients').where({ id: b.id }).first()).sections).toBeNull();

    // future → B (still on the default) must NOT change; a NEW card gets the new default.
    const hideDebt = layout(base, (s) => (s.key === 'debt' ? { ...s, active: false } : s));
    const fut = await request(app)
      .put(`${clients(clinic.id)}/sections`)
      .set(bearer(owner.accessToken))
      .send({ kind: 'BREEDER', scope: 'future', sections: hideDebt });
    expect(fut.status).toBe(200);
    const getB = await request(app)
      .get(`${clients(clinic.id)}/${b.id}`)
      .set(bearer(owner.accessToken));
    expect(getB.body.data.sections.find((s: Section) => s.key === 'debt').active).toBe(true);
    const c = await manualBreeder(owner.accessToken, clinic.id, 'C');
    expect(c.sections.find((s) => s.key === 'debt')!.active).toBe(false);
    // A (customized) untouched.
    const getA = await request(app)
      .get(`${clients(clinic.id)}/${a.id}`)
      .set(bearer(owner.accessToken));
    expect(getA.body.data.sections.find((s: Section) => s.key === 'debt').shared).toBe(true);

    // Creating a card never rewrites existing ones.
    expect(
      (
        await request(app)
          .get(`${clients(clinic.id)}/${b.id}`)
          .set(bearer(owner.accessToken))
      ).body.data.sections,
    ).toEqual(getB.body.data.sections);

    // all → every existing card (archived included), but not the default for new cards.
    await request(app)
      .post(`${clients(clinic.id)}/${b.id}/archive`)
      .set(bearer(owner.accessToken))
      .expect(200);
    const hideRemind = layout(base, (s) => (s.key === 'remind' ? { ...s, active: false } : s));
    await request(app)
      .put(`${clients(clinic.id)}/sections`)
      .set(bearer(owner.accessToken))
      .send({ kind: 'BREEDER', scope: 'all', sections: hideRemind })
      .expect(200);
    for (const id of [a.id, b.id, c.id]) {
      const r = await request(app)
        .get(`${clients(clinic.id)}/${id}`)
        .set(bearer(owner.accessToken));
      expect(r.body.data.sections.find((s: Section) => s.key === 'remind').active).toBe(false);
    }
    const d = await manualBreeder(owner.accessToken, clinic.id, 'D');
    expect(d.sections.find((s) => s.key === 'remind')!.active).toBe(true); // default unchanged
    expect(d.sections.find((s) => s.key === 'debt')!.active).toBe(false); // previous default

    // allfuture → existing + default.
    const hideLab = layout(base, (s) => (s.key === 'lab' ? { ...s, active: false } : s));
    await request(app)
      .put(`${clients(clinic.id)}/sections`)
      .set(bearer(owner.accessToken))
      .send({ kind: 'BREEDER', scope: 'allfuture', sections: hideLab })
      .expect(200);
    const e = await manualBreeder(owner.accessToken, clinic.id, 'E');
    expect(e.sections.find((s) => s.key === 'lab')!.active).toBe(false);
    const rD = await request(app)
      .get(`${clients(clinic.id)}/${d.id}`)
      .set(bearer(owner.accessToken));
    expect(rD.body.data.sections.find((s: Section) => s.key === 'lab').active).toBe(false);

    // FIELD defaults are independent of BREEDER ones.
    const fd = await request(app)
      .get(`${clients(clinic.id)}/section-defaults`)
      .query({ kind: 'FIELD' })
      .set(bearer(owner.accessToken));
    expect(fd.body.data.find((s: Section) => s.key === 'lab').active).toBe(true);
  });

  it('a clinic cannot read or write another clinic’s cards or settings', async () => {
    const { owner, otherOwner, clinic, otherClinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const t = bearer(otherOwner.accessToken);
    // Through its own clinic URL: the card is not there.
    expect(
      (
        await request(app)
          .get(`${clients(otherClinic.id)}/${a.id}`)
          .set(t)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .put(`${clients(otherClinic.id)}/sections`)
          .set(t)
          .send({ kind: 'BREEDER', clientId: a.id, scope: 'one', sections: a.sections })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`${clients(otherClinic.id)}/${a.id}/archive`)
          .set(t)
      ).status,
    ).toBe(404);
    // Through the victim's URL: not a member.
    expect(
      (await request(app).get(clients(clinic.id)).query({ kind: 'BREEDER' }).set(t)).status,
    ).toBe(403);
  });
});

describe('permission matrix (server-side)', () => {
  it('owner / vet / staff by role; read and manage are checked separately; outsiders are refused', async () => {
    const { owner, vet, staff, outsider, otherOwner, clinic } = await setup();
    const list = (token: string) =>
      request(app).get(clients(clinic.id)).query({ kind: 'BREEDER' }).set(bearer(token));
    const create = (token: string) =>
      request(app)
        .post(`${clients(clinic.id)}/breeders`)
        .set(bearer(token))
        .send({ displayName: 'X', phone: '07700000001', address: 'M', animalTypes: 'S' });

    for (const u of [owner, vet, staff]) {
      expect((await list(u.accessToken)).status).toBe(200);
      expect((await create(u.accessToken)).status).toBe(201);
    }
    for (const u of [outsider, otherOwner]) {
      expect((await list(u.accessToken)).status).toBe(403);
      expect((await create(u.accessToken)).status).toBe(403);
    }

    // Read-only STAFF: drop `clinic.client.manage` from the role.
    const db = getTestDb();
    const staffRole = await db('organization_roles').where({ key: 'STAFF' }).first();
    const perm = (key: string) => db('organization_permissions').where({ key }).first();
    const manage = await perm('clinic.client.manage');
    const read = await perm('clinic.client.read');
    await db('organization_role_permissions')
      .where({ organization_role_id: staffRole.id, organization_permission_id: manage.id })
      .del();
    expect((await list(staff.accessToken)).status).toBe(200);
    expect((await create(staff.accessToken)).status).toBe(403);
    const summary = await request(app)
      .get(`${API}/organizations/${clinic.id}/clinic-dashboard/summary`)
      .set(bearer(staff.accessToken));
    expect(summary.body.data.permissions).toMatchObject({
      canViewClients: true,
      canManageClients: false,
    });

    // Neither permission.
    await db('organization_role_permissions')
      .where({ organization_role_id: staffRole.id, organization_permission_id: read.id })
      .del();
    expect((await list(staff.accessToken)).status).toBe(403);
    const s2 = await request(app)
      .get(`${API}/organizations/${clinic.id}/clinic-dashboard/summary`)
      .set(bearer(staff.accessToken));
    expect(s2.body.data.clients).toBeNull();

    // The owner keeps everything (override), independent of role rows.
    expect((await create(owner.accessToken)).status).toBe(201);
  });
});

describe('lifecycle, revocation and privacy', () => {
  it('leaving revokes the clinic’s live access; history stays; restore is refused; a new request needs acceptance', async () => {
    const { owner, breeder, farmOwner, clinic, farmCode } = await setup();
    const t = bearer(owner.accessToken);
    const bId = await linkBreeder(owner.accessToken, breeder.accessToken, clinic.id, breeder.id);
    const linked = await request(app)
      .get(`${clients(clinic.id)}/${bId}`)
      .set(t);
    expect(linked.body.data.contactUserId).toBe(breeder.id);
    expect(linked.body.data.phone).toBeTruthy(); // live from the account while linked

    // Clinic archives the linked breeder, THEN the breeder leaves.
    await request(app)
      .post(`${clients(clinic.id)}/${bId}/archive`)
      .set(t)
      .expect(200);
    await request(app).post(`${mine}/${bId}/leave`).set(bearer(breeder.accessToken)).expect(200);
    const after = await request(app)
      .get(`${clients(clinic.id)}/${bId}`)
      .set(t);
    expect(after.body.data).toMatchObject({
      linkStatus: 'LEFT',
      archiveReason: 'CLIENT_LEFT',
      phone: null,
      contactUserId: null,
    });
    const restore = await request(app)
      .post(`${clients(clinic.id)}/${bId}/restore`)
      .set(t);
    expect(restore.status).toBe(409);
    expect(restore.body.error.code).toBe('CLINIC_CLIENT_LEFT');
    // The breeder sees it as previous, with no sections.
    const view = await request(app).get(`${mine}/${bId}`).set(bearer(breeder.accessToken));
    expect(view.body.data).toMatchObject({ previous: true, sections: [] });
    // Re-request works (not blocked by the old clinic archive) and needs acceptance.
    const again = await request(app)
      .post(`${clients(clinic.id)}/breeder-links`)
      .set(t)
      .send({ userId: breeder.id });
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ id: bId, linkStatus: 'PENDING', phone: null });

    // Field: no contact / photo before consent, while linked yes, after leaving no.
    const added = await request(app)
      .post(`${clients(clinic.id)}/fields`)
      .set(t)
      .send({ farmCode });
    const fId = added.body.data.id as string;
    expect(added.body.data).toMatchObject({ phone: null, address: null, photoUrl: null });
    await request(app)
      .post(`${mine}/${fId}/respond`)
      .set(bearer(farmOwner.accessToken))
      .send({ accept: true })
      .expect(200);
    const fLinked = await request(app)
      .get(`${clients(clinic.id)}/${fId}`)
      .set(t);
    expect(fLinked.body.data.contactUserId).toBe(farmOwner.id);
    await request(app).post(`${mine}/${fId}/leave`).set(bearer(farmOwner.accessToken)).expect(200);
    const fLeft = await request(app)
      .get(`${clients(clinic.id)}/${fId}`)
      .set(t);
    expect(fLeft.body.data).toMatchObject({
      linkStatus: 'LEFT',
      phone: null,
      address: null,
      photoUrl: null,
      contactUserId: null,
    });
    // A left client cannot be "left" twice or answered.
    expect(
      (await request(app).post(`${mine}/${fId}/leave`).set(bearer(farmOwner.accessToken))).status,
    ).toBe(409);
  });

  it('farm lookup reveals only identity, never the address', async () => {
    const { owner, clinic, farmCode } = await setup();
    const res = await request(app)
      .post(`${clients(clinic.id)}/farm-lookup`)
      .set(bearer(owner.accessToken))
      .send({ farmCode });
    expect(res.status).toBe(200);
    expect(res.body.data.farm).not.toHaveProperty('address');
    expect(JSON.stringify(res.body.data)).not.toContain('Private road');
  });

  it('a pending invitation is cancelled, not archived; the clinic owner / members cannot be invited', async () => {
    const { owner, vet, staff, breeder, clinic } = await setup();
    const t = bearer(owner.accessToken);
    const req = await request(app)
      .post(`${clients(clinic.id)}/breeder-links`)
      .set(t)
      .send({ userId: breeder.id });
    const archive = await request(app)
      .post(`${clients(clinic.id)}/${req.body.data.id}/archive`)
      .set(t);
    expect(archive.status).toBe(409);
    expect(archive.body.error.code).toBe('CLINIC_CLIENT_INVALID_STATE');
    for (const u of [owner, vet, staff]) {
      const r = await request(app)
        .post(`${clients(clinic.id)}/breeder-links`)
        .set(t)
        .send({ userId: u.id });
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe('CLINIC_CLIENT_TARGET_INVALID');
    }
  });

  it('concurrent duplicate invitations produce one relationship and a 409, never a 500', async () => {
    const { owner, breeder, clinic } = await setup();
    const send = () =>
      request(app)
        .post(`${clients(clinic.id)}/breeder-links`)
        .set(bearer(owner.accessToken))
        .send({ userId: breeder.id });
    const results = await Promise.all([send(), send(), send()]);
    for (const r of results) expect([200, 409]).toContain(r.status);
    const rows = await getTestDb()('clinic_clients').where({ linked_user_id: breeder.id });
    expect(rows).toHaveLength(1);
  });

  it('a linked breeder can still delete their account; the clinic keeps an unlinked contact', async () => {
    const { owner, breeder, clinic } = await setup();
    const id = await linkBreeder(owner.accessToken, breeder.accessToken, clinic.id, breeder.id);
    const del = await request(app)
      .delete(`${API}/users/me`)
      .set(bearer(breeder.accessToken))
      .send({ password: breeder.password });
    expect(del.status).toBe(200);
    const row = await getTestDb()('clinic_clients').where({ id }).first();
    expect(row).toMatchObject({ linked_user_id: null, link_status: 'UNLINKED' });
    expect(row.left_at).not.toBeNull();
  });

  it('a farm a clinic references cannot be purged', async () => {
    const { admin, owner, farmOwner, clinic, farm, farmCode } = await setup();
    const added = await request(app)
      .post(`${clients(clinic.id)}/fields`)
      .set(bearer(owner.accessToken))
      .send({ farmCode });
    await request(app)
      .post(`${mine}/${added.body.data.id}/respond`)
      .set(bearer(farmOwner.accessToken))
      .send({ accept: true });
    await request(app)
      .delete(`${API}/admin/organizations/${farm.id}`)
      .set(bearer(admin.accessToken))
      .expect(200);
    const purge = await request(app)
      .delete(`${API}/admin/organizations/${farm.id}/permanent`)
      .set(bearer(admin.accessToken));
    expect(purge.status).toBe(409);
    expect((purge.body.error.details as Array<{ rule: string }>).map((d) => d.rule)).toContain(
      'HOLDS_CLINIC_RELATIONSHIPS',
    );
  });

  it('failed operations publish nothing (events are post-commit only)', async () => {
    const { owner, breeder, outsider, clinic } = await setup();
    const req = await request(app)
      .post(`${clients(clinic.id)}/breeder-links`)
      .set(bearer(owner.accessToken))
      .send({ userId: breeder.id });
    const id = req.body.data.id as string;
    await expect
      .poll(async () => (await listNotifications(app, breeder.accessToken)).body.data.length)
      .toBe(1);
    const ownerBefore = (await listNotifications(app, owner.accessToken)).body.data.length;

    // Rejected: a stranger answering, leaving a non-linked relation, answering twice.
    expect(
      (
        await request(app)
          .post(`${mine}/${id}/respond`)
          .set(bearer(outsider.accessToken))
          .send({ accept: true })
      ).status,
    ).toBe(404);
    expect(
      (await request(app).post(`${mine}/${id}/leave`).set(bearer(breeder.accessToken))).status,
    ).toBe(409);
    await request(app)
      .post(`${mine}/${id}/respond`)
      .set(bearer(breeder.accessToken))
      .send({ accept: true })
      .expect(200);
    expect(
      (
        await request(app)
          .post(`${mine}/${id}/respond`)
          .set(bearer(breeder.accessToken))
          .send({ accept: true })
      ).status,
    ).toBe(409);
    // Idempotent re-request of a LINKED breeder → 409 and no new invitation.
    expect(
      (
        await request(app)
          .post(`${clients(clinic.id)}/breeder-links`)
          .set(bearer(owner.accessToken))
          .send({ userId: breeder.id })
      ).status,
    ).toBe(409);

    // Exactly one "accepted" for the clinic owner; the breeder got no second invitation.
    await expect
      .poll(async () => (await listNotifications(app, owner.accessToken)).body.data.length)
      .toBe(ownerBefore + 1);
    await new Promise((r) => setTimeout(r, 300));
    expect((await listNotifications(app, owner.accessToken)).body.data.length).toBe(
      ownerBefore + 1,
    );
    const types = (await listNotifications(app, breeder.accessToken)).body.data.map(
      (n: { type: string }) => n.type,
    );
    expect(types.filter((x: string) => x === 'CLINIC_LINK_REQUESTED')).toHaveLength(1);
  });
});
