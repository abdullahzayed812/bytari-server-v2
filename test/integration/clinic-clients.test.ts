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

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const breeder = await registerUser(app, { firstName: 'Mohammed', lastName: 'Ahmed' });
  const farmOwner = await registerUser(app);
  const stranger = await registerUser(app);
  const clinic = await createActiveOrganization(app, owner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Rahma Clinic',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: staff.id,
    role: 'STAFF',
  });
  const farm = await createFarm(app, farmOwner.accessToken, admin.accessToken, {
    name: 'Spring Farm',
  });
  const farms = await request(app).get(`${mine}/farms`).set(bearer(farmOwner.accessToken));
  expect(farms.status).toBe(200);
  const farmCode = farms.body.data[0].publicCode as string;
  expect(farmCode).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{7}$/);
  return { admin, owner, staff, breeder, farmOwner, stranger, clinic, farm, farmCode };
}

describe('clinic breeders — manual records + permissions', () => {
  it('creates a manual breeder; staff can list it; an outsider cannot', async () => {
    const { owner, staff, stranger, clinic } = await setup();
    const created = await request(app)
      .post(`${clients(clinic.id)}/breeders`)
      .set(bearer(owner.accessToken))
      .send({
        displayName: 'Ali Mahmoud',
        phone: '0750 234 5678',
        address: 'Nineveh - Mosul',
        animalTypes: 'Cattle',
        clinicNote: 'pays monthly',
      });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      kind: 'BREEDER',
      linkStatus: 'UNLINKED',
      linkedUser: null,
      clinicNote: 'pays monthly',
    });

    const list = await request(app)
      .get(clients(clinic.id))
      .query({ kind: 'BREEDER', search: 'mahm' })
      .set(bearer(staff.accessToken));
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.meta.total).toBe(1);

    const denied = await request(app)
      .get(clients(clinic.id))
      .query({ kind: 'BREEDER' })
      .set(bearer(stranger.accessToken));
    expect([403, 404]).toContain(denied.status);

    // FIELD list is separate.
    const fields = await request(app)
      .get(clients(clinic.id))
      .query({ kind: 'FIELD' })
      .set(bearer(owner.accessToken));
    expect(fields.body.data).toHaveLength(0);

    const summary = await request(app)
      .get(`${API}/organizations/${clinic.id}/clinic-dashboard/summary`)
      .set(bearer(owner.accessToken));
    expect(summary.body.data.clients).toEqual({ breeders: 1, fields: 0 });
    expect(summary.body.data.permissions.canManageClients).toBe(true);
  });

  it('rejects a manual breeder without the required fields', async () => {
    const { owner, clinic } = await setup();
    const res = await request(app)
      .post(`${clients(clinic.id)}/breeders`)
      .set(bearer(owner.accessToken))
      .send({ displayName: 'X' });
    expect(res.status).toBe(422);
  });

  it('archives and restores a breeder the clinic archived', async () => {
    const { owner, clinic } = await setup();
    const c = await request(app)
      .post(`${clients(clinic.id)}/breeders`)
      .set(bearer(owner.accessToken))
      .send({ displayName: 'A', phone: '07700000001', address: 'Mosul', animalTypes: 'Sheep' });
    const id = c.body.data.id as string;
    const archived = await request(app)
      .post(`${clients(clinic.id)}/${id}/archive`)
      .set(bearer(owner.accessToken));
    expect(archived.body.data.archiveReason).toBe('CLINIC');
    const active = await request(app)
      .get(clients(clinic.id))
      .query({ kind: 'BREEDER' })
      .set(bearer(owner.accessToken));
    expect(active.body.data).toHaveLength(0);
    const edit = await request(app)
      .patch(`${clients(clinic.id)}/${id}`)
      .set(bearer(owner.accessToken))
      .send({ phone: '07700000002' });
    expect(edit.status).toBe(409);
    expect(edit.body.error.code).toBe('CLINIC_CLIENT_ARCHIVED');
    const restored = await request(app)
      .post(`${clients(clinic.id)}/${id}/restore`)
      .set(bearer(owner.accessToken));
    expect(restored.status).toBe(200);
    expect(restored.body.data.archivedAt).toBeNull();
  });
});

describe('clinic breeders — account link needs acceptance', () => {
  it('looks up by email, requests, and only the account holder can accept', async () => {
    const { owner, staff, breeder, stranger, clinic } = await setup();

    // A clinic member is never a breeder of the same clinic.
    const self = await request(app)
      .post(`${clients(clinic.id)}/account-lookup`)
      .set(bearer(owner.accessToken))
      .send({ query: staff.email });
    expect(self.body.data.account).toBeNull();

    // Every test user shares one phone → ambiguous → nobody.
    const byPhone = await request(app)
      .post(`${clients(clinic.id)}/account-lookup`)
      .set(bearer(owner.accessToken))
      .send({ query: '07700000000' });
    expect(byPhone.body.data.account).toBeNull();

    const lookup = await request(app)
      .post(`${clients(clinic.id)}/account-lookup`)
      .set(bearer(owner.accessToken))
      .send({ query: breeder.email.toUpperCase() });
    expect(lookup.body.data.account).toEqual({
      id: breeder.id,
      name: 'Mohammed Ahmed',
      // The account's public ID, so staff can confirm the match (design "ID: …").
      publicCode: expect.stringMatching(/^[2-9A-HJKMNP-TV-Z]{7}$/),
    });

    const req1 = await request(app)
      .post(`${clients(clinic.id)}/breeder-links`)
      .set(bearer(owner.accessToken))
      .send({ userId: breeder.id });
    expect(req1.status).toBe(200);
    expect(req1.body.data.linkStatus).toBe('PENDING');
    // The account phone is not copied into the clinic's record.
    expect(req1.body.data.phone).toBeNull();
    const relationId = req1.body.data.id as string;

    // Idempotent re-request.
    const again = await request(app)
      .post(`${clients(clinic.id)}/breeder-links`)
      .set(bearer(owner.accessToken))
      .send({ userId: breeder.id });
    expect(again.body.data.id).toBe(relationId);

    const pending = await request(app)
      .get(mine)
      .query({ kind: 'BREEDER' })
      .set(bearer(breeder.accessToken));
    expect(pending.body.data).toHaveLength(1);
    expect(pending.body.data[0]).toMatchObject({ linkStatus: 'PENDING', sections: [] });
    expect(JSON.stringify(pending.body.data)).not.toContain('clinicNote');

    // The breeder is told about the request (post-commit notification).
    await expect
      .poll(async () => {
        const n = await listNotifications(app, breeder.accessToken);
        return (n.body.data as Array<{ type: string }>).some(
          (x) => x.type === 'CLINIC_LINK_REQUESTED',
        );
      })
      .toBe(true);

    const hijack = await request(app)
      .post(`${mine}/${relationId}/respond`)
      .set(bearer(stranger.accessToken))
      .send({ accept: true });
    expect(hijack.status).toBe(404);

    const accepted = await request(app)
      .post(`${mine}/${relationId}/respond`)
      .set(bearer(breeder.accessToken))
      .send({ accept: true });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.linkStatus).toBe('LINKED');
    expect(accepted.body.data.clinic.name).toBe('Rahma Clinic');
  });

  it('never shares the free-breeder medical sections, even when the clinic tries', async () => {
    const { owner, breeder, clinic } = await setup();
    const link = await request(app)
      .post(`${clients(clinic.id)}/breeder-links`)
      .set(bearer(owner.accessToken))
      .send({ userId: breeder.id });
    const relationId = link.body.data.id as string;
    await request(app)
      .post(`${mine}/${relationId}/respond`)
      .set(bearer(breeder.accessToken))
      .send({ accept: true });

    const all = link.body.data.sections.map((s: { key: string }) => ({
      key: s.key,
      active: true,
      quick: false,
      shared: true,
    }));
    const saved = await request(app)
      .put(`${clients(clinic.id)}/sections`)
      .set(bearer(owner.accessToken))
      .send({ kind: 'BREEDER', clientId: relationId, scope: 'one', sections: all });
    expect(saved.status).toBe(200);
    const vacc = saved.body.data.find((s: { key: string }) => s.key === 'vacc');
    expect(vacc.shared).toBe(false);

    // Direct DB tampering cannot widen the viewer either (re-normalized on read).
    await getTestDb()('clinic_clients')
      .where({ id: relationId })
      .update({ sections: JSON.stringify(all) });
    const view = await request(app).get(`${mine}/${relationId}`).set(bearer(breeder.accessToken));
    const keys = view.body.data.sections.map((s: { key: string }) => s.key);
    for (const locked of [
      'animals',
      'vacc',
      'treat',
      'exam',
      'lab',
      'rx',
      'files',
      'notes',
      'finpay',
      'finbill',
    ]) {
      expect(keys).not.toContain(locked);
    }
    expect(keys).toContain('contact');
    expect(keys).toContain('debt');

    // A hidden section disappears from the viewer.
    const hidden = all.map((s: { key: string }) =>
      s.key === 'debt' ? { ...s, active: false } : s,
    );
    await request(app)
      .put(`${clients(clinic.id)}/sections`)
      .set(bearer(owner.accessToken))
      .send({ kind: 'BREEDER', clientId: relationId, scope: 'one', sections: hidden });
    const view2 = await request(app).get(`${mine}/${relationId}`).set(bearer(breeder.accessToken));
    expect(view2.body.data.sections.map((s: { key: string }) => s.key)).not.toContain('debt');
  });

  it('keeps at most 4 shortcuts and applies "future" defaults to new breeders', async () => {
    const { owner, clinic } = await setup();
    const defaults = await request(app)
      .get(`${clients(clinic.id)}/section-defaults`)
      .query({ kind: 'BREEDER' })
      .set(bearer(owner.accessToken));
    const layout = defaults.body.data.map((s: { key: string }) => ({
      key: s.key,
      active: true,
      quick: true,
      shared: false,
    }));
    const saved = await request(app)
      .put(`${clients(clinic.id)}/sections`)
      .set(bearer(owner.accessToken))
      .send({ kind: 'BREEDER', scope: 'future', sections: layout });
    expect(saved.body.data.filter((s: { quick: boolean }) => s.quick)).toHaveLength(4);
    const c = await request(app)
      .post(`${clients(clinic.id)}/breeders`)
      .set(bearer(owner.accessToken))
      .send({ displayName: 'B', phone: '07700000003', address: 'Mosul', animalTypes: 'Sheep' });
    expect(c.body.data.sectionsCustomized).toBe(false);
    expect(c.body.data.sections.find((s: { key: string }) => s.key === 'contact').shared).toBe(
      false,
    );
  });

  it('a breeder who leaves keeps history; restore needs a new accepted request', async () => {
    const { owner, breeder, clinic } = await setup();
    const link = await request(app)
      .post(`${clients(clinic.id)}/breeder-links`)
      .set(bearer(owner.accessToken))
      .send({ userId: breeder.id });
    const id = link.body.data.id as string;
    await request(app)
      .post(`${mine}/${id}/respond`)
      .set(bearer(breeder.accessToken))
      .send({ accept: true });

    const left = await request(app).post(`${mine}/${id}/leave`).set(bearer(breeder.accessToken));
    expect(left.status).toBe(200);
    expect(left.body.data).toMatchObject({ linkStatus: 'LEFT', previous: true, sections: [] });

    const clinicView = await request(app)
      .get(`${clients(clinic.id)}/${id}`)
      .set(bearer(owner.accessToken));
    expect(clinicView.body.data).toMatchObject({
      linkStatus: 'LEFT',
      archiveReason: 'CLIENT_LEFT',
    });

    const restore = await request(app)
      .post(`${clients(clinic.id)}/${id}/restore`)
      .set(bearer(owner.accessToken));
    expect(restore.status).toBe(409);
    expect(restore.body.error.code).toBe('CLINIC_CLIENT_LEFT');

    const reRequest = await request(app)
      .post(`${clients(clinic.id)}/breeder-links`)
      .set(bearer(owner.accessToken))
      .send({ userId: breeder.id });
    expect(reRequest.body.data).toMatchObject({ id, linkStatus: 'PENDING', archivedAt: null });

    // Declining a re-request after leaving returns to LEFT (archived), not to a fresh contact.
    const declined = await request(app)
      .post(`${mine}/${id}/respond`)
      .set(bearer(breeder.accessToken))
      .send({ accept: false });
    expect(declined.status).toBe(200);
    const after = await request(app)
      .get(`${clients(clinic.id)}/${id}`)
      .set(bearer(owner.accessToken));
    expect(after.body.data).toMatchObject({ linkStatus: 'LEFT', archiveReason: 'CLIENT_LEFT' });
  });

  it('a declined first request leaves an unlinked contact without the account', async () => {
    const { owner, breeder, clinic } = await setup();
    const link = await request(app)
      .post(`${clients(clinic.id)}/breeder-links`)
      .set(bearer(owner.accessToken))
      .send({ userId: breeder.id });
    const id = link.body.data.id as string;
    await request(app)
      .post(`${mine}/${id}/respond`)
      .set(bearer(breeder.accessToken))
      .send({ accept: false });
    const after = await request(app)
      .get(`${clients(clinic.id)}/${id}`)
      .set(bearer(owner.accessToken));
    expect(after.body.data).toMatchObject({ linkStatus: 'UNLINKED', linkedUser: null });
    const view = await request(app)
      .get(mine)
      .query({ kind: 'BREEDER' })
      .set(bearer(breeder.accessToken));
    expect(view.body.data).toHaveLength(0);
  });
});

describe('clinic fields — existing farms, owner consent', () => {
  it('adds a field by its public ID; only the farm owner answers; medical sections are shareable', async () => {
    const { owner, farmOwner, stranger, clinic, farm, farmCode } = await setup();
    const lookup = await request(app)
      .post(`${clients(clinic.id)}/farm-lookup`)
      .set(bearer(owner.accessToken))
      .send({ farmCode: `${farmCode.slice(0, 3)}-${farmCode.slice(3).toLowerCase()}` });
    expect(lookup.body.data.farm).toMatchObject({ id: farm.id, name: 'Spring Farm' });

    const added = await request(app)
      .post(`${clients(clinic.id)}/fields`)
      .set(bearer(owner.accessToken))
      .send({ farmCode });
    expect(added.body.data).toMatchObject({
      kind: 'FIELD',
      linkStatus: 'PENDING',
      farm: { id: farm.id, publicCode: farmCode },
      // No farm contact details and no chat target before the owner consents.
      phone: null,
      address: null,
      contactUserId: null,
    });
    const id = added.body.data.id as string;

    const notMine = await request(app)
      .get(mine)
      .query({ kind: 'FIELD', farmId: farm.id })
      .set(bearer(stranger.accessToken));
    expect(notMine.status).toBe(404);

    const accept = await request(app)
      .post(`${mine}/${id}/respond`)
      .set(bearer(farmOwner.accessToken))
      .send({ accept: true });
    expect(accept.body.data.linkStatus).toBe('LINKED');
    const keys = accept.body.data.sections.map((s: { key: string }) => s.key);
    expect(keys).toContain('vacc');
    expect(keys).toContain('animals');
    expect(keys).not.toContain('notes');
    expect(keys).not.toContain('finbill');

    // Linked: "تواصل → محادثة" targets the farm owner.
    const linked = await request(app)
      .get(`${clients(clinic.id)}/${id}`)
      .set(bearer(owner.accessToken));
    expect(linked.body.data.contactUserId).toBe(farmOwner.id);

    const dup = await request(app)
      .post(`${clients(clinic.id)}/fields`)
      .set(bearer(owner.accessToken))
      .send({ farmCode });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CLINIC_CLIENT_ALREADY_EXISTS');
  });

  it('a declined field is archived; a cancelled never-linked request disappears', async () => {
    const { owner, farmOwner, clinic, farmCode } = await setup();
    const added = await request(app)
      .post(`${clients(clinic.id)}/fields`)
      .set(bearer(owner.accessToken))
      .send({ farmCode });
    const id = added.body.data.id as string;
    await request(app)
      .post(`${mine}/${id}/respond`)
      .set(bearer(farmOwner.accessToken))
      .send({ accept: false });
    const archived = await request(app)
      .get(clients(clinic.id))
      .query({ kind: 'FIELD', archived: 'true' })
      .set(bearer(owner.accessToken));
    expect(archived.body.data[0]).toMatchObject({
      linkStatus: 'DECLINED',
      archiveReason: 'LINK_DECLINED',
    });
    // Not visible to the farm owner after declining.
    const view = await request(app)
      .get(mine)
      .query({ kind: 'FIELD' })
      .set(bearer(farmOwner.accessToken));
    expect(view.body.data).toHaveLength(0);

    // Re-request → pending again; the clinic withdraws it → gone (never linked).
    await request(app)
      .post(`${clients(clinic.id)}/fields`)
      .set(bearer(owner.accessToken))
      .send({ farmCode });
    const cancel = await request(app)
      .post(`${clients(clinic.id)}/${id}/cancel-link`)
      .set(bearer(owner.accessToken));
    expect(cancel.status).toBe(200);
    expect(cancel.body.data).toBeNull();
    const row = await getTestDb()('clinic_clients').where({ id }).first();
    expect(row).toBeUndefined();
  });

  it('refuses an unknown farm code and a non-CLINIC organization route', async () => {
    const { owner, farmOwner, clinic, farm } = await setup();
    const unknown = await request(app)
      .post(`${clients(clinic.id)}/fields`)
      .set(bearer(owner.accessToken))
      .send({ farmCode: 'ZZZZZZZ' });
    expect(unknown.status).toBe(404);
    const wrongType = await request(app)
      .get(clients(farm.id))
      .query({ kind: 'FIELD' })
      .set(bearer(farmOwner.accessToken));
    expect(wrongType.status).toBe(400);
  });
});
