/**
 * Clinic Dashboard V36 Part 2 — breeder / field medical records: section
 * rules, permissions (incl. read-only + lab request/result split), concurrency,
 * idempotency, attachments (private, scoped), the client viewer (shared only,
 * locks, notes never, unfinished lab withheld), the leave / re-link privacy
 * rule, notifications without medical content, labs + due pages, purge.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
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
import {
  ContentSniffingObjectStorage,
  InMemoryObjectStorage,
} from '../../src/infra/storage/index.js';

const storage = new ContentSniffingObjectStorage(new InMemoryObjectStorage(null));
const { app } = buildTestApp({ objectStorage: storage });
const API = '/api/v1';

beforeAll(() => ensureSchema());
beforeEach(() => resetDb());
afterAll(() => closeTestDb());

const clients = (orgId: string) => `${API}/organizations/${orgId}/clinic-clients`;
const records = (orgId: string, clientId: string) => `${clients(orgId)}/${clientId}/records`;
const mine = `${API}/me/clinic-relations`;

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
]);
const PDF = Buffer.from('%PDF-1.4\n%test\n');
const TODAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Baghdad',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}).format(new Date());
const plusDays = (n: number) => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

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

async function linkField(
  ownerToken: string,
  farmOwnerToken: string,
  orgId: string,
  farmCode: string,
) {
  const added = await request(app)
    .post(`${clients(orgId)}/fields`)
    .set(bearer(ownerToken))
    .send({ farmCode });
  expect([200, 201]).toContain(added.status);
  const id = added.body.data.id as string;
  await request(app)
    .post(`${mine}/${id}/respond`)
    .set(bearer(farmOwnerToken))
    .send({ accept: true })
    .expect(200);
  return id;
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
  await request(app)
    .post(`${mine}/${id}/respond`)
    .set(bearer(breederToken))
    .send({ accept: true })
    .expect(200);
  return id;
}

function create(token: string, orgId: string, clientId: string, body: Record<string, unknown>) {
  return request(app)
    .post(records(orgId, clientId))
    .set(bearer(token))
    .send({ shared: false, date: TODAY, ...body });
}

async function uploadFile(
  token: string,
  orgId: string,
  clientId: string,
  section: string,
  file: { name: string; mimeType: string; bytes: Buffer },
) {
  const res = await request(app)
    .post(`${records(orgId, clientId)}/upload-url`)
    .set(bearer(token))
    .send({ section, filename: file.name, mimeType: file.mimeType, size: file.bytes.length });
  expect(res.status).toBe(200);
  const key = res.body.data.storageKey as string;
  await storage.put(key, file.bytes, { contentType: file.mimeType });
  return key;
}

const perm = async (key: string) =>
  (await getTestDb()('organization_permissions').where({ key }).first()) as { id: string };
async function revokeFromRole(role: string, key: string) {
  const db = getTestDb();
  const r = await db('organization_roles').where({ key: role }).first();
  await db('organization_role_permissions')
    .where({ organization_role_id: r.id, organization_permission_id: (await perm(key)).id })
    .del();
}

describe('database guarantees', () => {
  it('the subject, herd link, statuses and notes privacy are enforced by constraints', async () => {
    const { owner, otherOwner, clinic, otherClinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id, 'A');
    const b = await manualBreeder(owner.accessToken, clinic.id, 'B');
    const x = await manualBreeder(otherOwner.accessToken, otherClinic.id, 'X');
    const db = getTestDb();
    const row = (over: Record<string, unknown>) => ({
      organization_id: clinic.id,
      clinic_client_id: a.id,
      section: 'exam',
      title: 'T',
      record_date: TODAY,
      created_by_name: 'Dr',
      ...over,
    });
    // another clinic's client
    await expect(
      db('clinic_client_records').insert(row({ clinic_client_id: x.id })),
    ).rejects.toThrow();
    // notes can never be shared
    await expect(
      db('clinic_client_records').insert(
        row({ section: 'notes', shared: true, shared_at: new Date() }),
      ),
    ).rejects.toThrow();
    // a status outside the section's vocabulary
    await expect(db('clinic_client_records').insert(row({ status: 'DONE' }))).rejects.toThrow();
    await expect(
      db('clinic_client_records').insert(row({ section: 'lab', status: 'DONE' })),
    ).rejects.toThrow();
    // herd link to another client's animal
    const [herdB] = await db('clinic_client_records')
      .insert(row({ clinic_client_id: b.id, section: 'animals' }))
      .returning('id');
    await expect(
      db('clinic_client_records').insert(row({ section: 'vacc', animal_record_id: herdB.id })),
    ).rejects.toThrow();
    // a non-allowed attachment type
    await expect(
      db('clinic_client_records').insert(
        row({ attachment_key: 'k', attachment_mime: 'text/html', attachment_size: 3 }),
      ),
    ).rejects.toThrow();
  });
});

describe('clinic workflows', () => {
  it('group vaccination, treatment, exam, rx, appointment, reminder, note, animals: create / edit / status / delete with audit', async () => {
    const { owner, vet, clinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const t = vet.accessToken;

    const herd = await create(t, clinic.id, a.id, {
      section: 'animals',
      title: 'Flock A',
      headCount: 40,
      data: { group: 'HERD', species: 'SHEEP', sex: 'MIXED', weight: 35.5 },
    });
    expect(herd.status).toBe(201);
    expect(herd.body.data).toMatchObject({ headCount: 40, createdBy: { userId: vet.id } });

    const vacc = await create(t, clinic.id, a.id, {
      section: 'vacc',
      title: 'Enterotoxemia',
      headCount: 38,
      animalRecordId: herd.body.data.id,
      reminderDate: plusDays(30),
      data: { dose: '2 ml', route: 'SC', batch: 'B-77' },
    });
    expect(vacc.status).toBe(201);
    expect(vacc.body.data.animal).toEqual({ recordId: herd.body.data.id, label: 'Flock A' });

    const list = await request(app)
      .get(records(clinic.id, a.id))
      .query({ section: 'vacc' })
      .set(bearer(t));
    expect(list.status).toBe(200);
    expect(list.body.data.stats).toMatchObject({ total: 1, upcomingDoses: 1 });
    expect(list.body.data.items[0].attachment).toBeNull();

    const treat = await create(t, clinic.id, a.id, {
      section: 'treat',
      title: 'Oxytetracycline',
      data: { diagnosis: 'Pneumonia', dose: '10 mg/kg', frequency: 'daily', duration: '5 days' },
    });
    expect(treat.body.data.status).toBe('ONGOING');

    expect(
      (
        await create(t, clinic.id, a.id, {
          section: 'exam',
          title: 'Cough',
          data: { temperature: 40.2, pulse: 90, resp: 30, symptoms: 'cough', diagnosis: 'URTI' },
          reminderDate: plusDays(3),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await create(t, clinic.id, a.id, {
          section: 'rx',
          title: 'Rx',
          data: { medications: 'Drug A 1x daily\nDrug B', withdrawal: '7 days' },
        })
      ).status,
    ).toBe(201);
    const appoint = await create(t, clinic.id, a.id, {
      section: 'appoint',
      title: 'Follow-up',
      date: plusDays(2),
      time: '10:00',
      data: { place: 'FIELD_VISIT', doctor: 'Dr. A' },
    });
    expect(appoint.body.data.status).toBe('SCHEDULED');
    const note = await create(t, clinic.id, a.id, {
      section: 'notes',
      title: 'Private',
      details: 'internal',
      shared: true,
      data: { priority: 'URGENT' },
    });
    expect(note.body.data.shared).toBe(false); // notes never shared

    // edit with optimistic concurrency
    const edit = await request(app)
      .patch(`${records(clinic.id, a.id)}/${vacc.body.data.id}`)
      .set(bearer(t))
      .send({ expectedVersion: 1, headCount: 39 });
    expect(edit.status).toBe(200);
    expect(edit.body.data).toMatchObject({ headCount: 39, version: 2, edited: true });
    const stale = await request(app)
      .patch(`${records(clinic.id, a.id)}/${vacc.body.data.id}`)
      .set(bearer(owner.accessToken))
      .send({ expectedVersion: 1, headCount: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('CLINIC_RECORD_VERSION_CONFLICT');

    // status buttons ("تم / إلغاء") on appointments only
    const done = await request(app)
      .post(`${records(clinic.id, a.id)}/${appoint.body.data.id}/status`)
      .set(bearer(t))
      .send({ status: 'COMPLETED', expectedVersion: 1 });
    expect(done.body.data.status).toBe('COMPLETED');
    expect(
      (
        await request(app)
          .post(`${records(clinic.id, a.id)}/${treat.body.data.id}/status`)
          .set(bearer(t))
          .send({ status: 'COMPLETED', expectedVersion: 1 })
      ).status,
    ).toBe(400);

    // delete = soft delete; the herd label survives on the linked vaccination
    const del = await request(app)
      .delete(`${records(clinic.id, a.id)}/${herd.body.data.id}`)
      .set(bearer(t));
    expect(del.status).toBe(204);
    const db = getTestDb();
    const gone = await db('clinic_client_records').where({ id: herd.body.data.id }).first();
    expect(gone.deleted_at).not.toBeNull();
    expect(gone.deleted_by_user_id).toBe(vet.id);
    const vaccNow = await request(app)
      .get(`${records(clinic.id, a.id)}/${vacc.body.data.id}`)
      .set(bearer(t));
    expect(vaccNow.body.data.animal.label).toBe('Flock A');
    expect(
      (
        await request(app)
          .get(`${records(clinic.id, a.id)}/${herd.body.data.id}`)
          .set(bearer(t))
      ).status,
    ).toBe(404);

    // audit: every write, subject recorded, no medical content
    const audits = await db('audit_logs')
      .where({ entity_type: 'CLINIC_CLIENT_RECORD' })
      .orderBy('created_at');
    const actions = audits.map((x: { action: string }) => x.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'CLINIC_RECORD_CREATED',
        'CLINIC_RECORD_UPDATED',
        'CLINIC_RECORD_STATUS_CHANGED',
        'CLINIC_RECORD_DELETED',
      ]),
    );
    const blob = JSON.stringify(audits.map((x: { metadata: unknown }) => x.metadata));
    expect(blob).not.toContain('Enterotoxemia');
    expect(blob).not.toContain('Pneumonia');
    expect(blob).toContain(a.id);
  });

  it('rejects fields a section does not define', async () => {
    const { owner, clinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const t = owner.accessToken;
    const bad = async (body: Record<string, unknown>) =>
      (await create(t, clinic.id, a.id, body)).status;
    expect(await bad({ section: 'vacc', title: 'x', time: '10:00' })).toBe(400);
    expect(await bad({ section: 'appoint', title: 'x' })).toBe(400); // time required
    expect(await bad({ section: 'rx', title: 'x' })).toBe(400); // medications required
    expect(await bad({ section: 'files', title: 'x' })).toBe(400); // file required
    expect(await bad({ section: 'vacc', title: 'x', data: { invented: 'y' } })).toBe(400);
    expect(await bad({ section: 'treat', title: 'x', status: 'DONE' })).toBe(400);
    expect(await bad({ section: 'notes', title: 'x', headCount: 3 })).toBe(400);
    expect(
      await bad({ section: 'vacc', title: 'x', entryMode: 'QUICK', data: { dose: '1' } }),
    ).toBe(400);
    expect(await bad({ section: 'vacc', title: ' ' })).toBe(422); // request schema
    // quick entry: title / details / date / reminder (+ optional file), no status until set
    const quick = await create(t, clinic.id, a.id, {
      section: 'treat',
      entryMode: 'QUICK',
      title: 'Follow-up visit',
      details: 'ok',
      reminderDate: plusDays(5),
    });
    expect(quick.status).toBe(201);
    expect(quick.body.data).toMatchObject({ entryMode: 'QUICK', status: null });
    // a herd link to another client's animal
    const b = await manualBreeder(owner.accessToken, clinic.id, 'B');
    const herdB = await create(t, clinic.id, b.id, { section: 'animals', title: 'B herd' });
    const cross = await create(t, clinic.id, a.id, {
      section: 'vacc',
      title: 'x',
      animalRecordId: herdB.body.data.id,
    });
    expect(cross.status).toBe(400);
    expect(cross.body.error.code).toBe('CLINIC_RECORD_ANIMAL_INVALID');
  });

  it('creation is idempotent per clientRequestId', async () => {
    const { owner, clinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const rid = randomUUID();
    const body = { section: 'exam', title: 'Visit', clientRequestId: rid };
    const [r1, r2] = await Promise.all([
      create(owner.accessToken, clinic.id, a.id, body),
      create(owner.accessToken, clinic.id, a.id, body),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 201]);
    expect(r1.body.data.id).toBe(r2.body.data.id);
    expect(
      await getTestDb()('clinic_client_records').where({ client_request_id: rid }).count('* as n'),
    ).toEqual([{ n: '1' }]);
    const reuse = await create(owner.accessToken, clinic.id, a.id, { ...body, section: 'notes' });
    expect(reuse.status).toBe(409);
  });

  it('archived clients are read-only ("استعد المربي قبل تعديل السجل")', async () => {
    const { owner, clinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const r = await create(owner.accessToken, clinic.id, a.id, { section: 'exam', title: 'V' });
    await request(app)
      .post(`${clients(clinic.id)}/${a.id}/archive`)
      .set(bearer(owner.accessToken))
      .expect(200);
    const w = await create(owner.accessToken, clinic.id, a.id, { section: 'exam', title: 'V2' });
    expect(w.status).toBe(409);
    expect(w.body.error.code).toBe('CLINIC_CLIENT_ARCHIVED');
    const ed = await request(app)
      .patch(`${records(clinic.id, a.id)}/${r.body.data.id}`)
      .set(bearer(owner.accessToken))
      .send({ expectedVersion: 1, title: 'x' });
    expect(ed.status).toBe(409);
    const read = await request(app)
      .get(records(clinic.id, a.id))
      .query({ section: 'exam' })
      .set(bearer(owner.accessToken));
    expect(read.body.data.items).toHaveLength(1);
  });
});

describe('permissions', () => {
  it('VET all, STAFF all but delete, outsiders and other clinics nothing', async () => {
    const { owner, vet, staff, outsider, otherOwner, clinic, otherClinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const r = await create(staff.accessToken, clinic.id, a.id, { section: 'treat', title: 'Drug' });
    expect(r.status).toBe(201);
    expect(
      (
        await create(staff.accessToken, clinic.id, a.id, {
          section: 'notes',
          title: 'n',
          details: 'x',
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await request(app)
          .delete(`${records(clinic.id, a.id)}/${r.body.data.id}`)
          .set(bearer(staff.accessToken))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete(`${records(clinic.id, a.id)}/${r.body.data.id}`)
          .set(bearer(vet.accessToken))
      ).status,
    ).toBe(204);
    // strangers
    const listAs = (tok: string) =>
      request(app).get(records(clinic.id, a.id)).query({ section: 'treat' }).set(bearer(tok));
    expect((await listAs(outsider.accessToken)).status).toBe(403);
    expect((await listAs(otherOwner.accessToken)).status).toBe(403);
    // another clinic's owner cannot reach this client through their own clinic
    expect(
      (
        await request(app)
          .get(records(otherClinic.id, a.id))
          .query({ section: 'treat' })
          .set(bearer(otherOwner.accessToken))
      ).status,
    ).toBe(404);
  });

  it('section permissions: treatments, vaccinations, notes, lab request vs result; read-only staff', async () => {
    const { owner, staff, clinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const s = staff.accessToken;

    await revokeFromRole('STAFF', 'clinic.medical.treatment.manage');
    expect((await create(s, clinic.id, a.id, { section: 'treat', title: 'x' })).status).toBe(403);
    expect(
      (await create(s, clinic.id, a.id, { section: 'rx', title: 'x', data: { medications: 'm' } }))
        .status,
    ).toBe(403);
    expect((await create(s, clinic.id, a.id, { section: 'exam', title: 'x' })).status).toBe(201);

    await revokeFromRole('STAFF', 'clinic.medical.lab.result');
    const lab = await create(s, clinic.id, a.id, {
      section: 'lab',
      title: 'CBC',
      data: { sample: 'blood', lab: 'Central' },
    });
    expect(lab.status).toBe(201);
    expect(lab.body.data.status).toBe('PENDING');
    expect(
      (
        await create(s, clinic.id, a.id, {
          section: 'lab',
          title: 'CBC',
          status: 'NORMAL',
          data: { result: '12' },
        })
      ).status,
    ).toBe(403);
    const enter = await request(app)
      .patch(`${records(clinic.id, a.id)}/${lab.body.data.id}`)
      .set(bearer(s))
      .send({ expectedVersion: 1, status: 'ABNORMAL', data: { result: '18', unit: 'g/dL' } });
    expect(enter.status).toBe(403);
    const byOwner = await request(app)
      .patch(`${records(clinic.id, a.id)}/${lab.body.data.id}`)
      .set(bearer(owner.accessToken))
      .send({
        expectedVersion: 1,
        status: 'ABNORMAL',
        data: { result: '18', unit: 'g/dL', reference: '12-16', resultDate: TODAY },
      });
    expect(byOwner.status).toBe(200);
    expect(byOwner.body.data.data).toMatchObject({ sample: 'blood', result: '18' });
    // request-side edits stay allowed without the result permission
    expect(
      (
        await request(app)
          .patch(`${records(clinic.id, a.id)}/${lab.body.data.id}`)
          .set(bearer(s))
          .send({ expectedVersion: 2, data: { lab: 'North lab' } })
      ).status,
    ).toBe(200);

    await revokeFromRole('STAFF', 'clinic.medical.notes.read');
    await create(owner.accessToken, clinic.id, a.id, {
      section: 'notes',
      title: 'n',
      details: 'x',
    });
    expect(
      (await request(app).get(records(clinic.id, a.id)).query({ section: 'notes' }).set(bearer(s)))
        .status,
    ).toBe(403);

    // read-only staff: keep only clinic.medical.read
    for (const k of ['clinic.medical.create', 'clinic.medical.update'])
      await revokeFromRole('STAFF', k);
    expect((await create(s, clinic.id, a.id, { section: 'exam', title: 'x' })).status).toBe(403);
    const ro = await request(app)
      .get(records(clinic.id, a.id))
      .query({ section: 'exam' })
      .set(bearer(s));
    expect(ro.status).toBe(200);
    const summary = await request(app)
      .get(`${API}/organizations/${clinic.id}/clinic-dashboard/summary`)
      .set(bearer(s));
    expect(summary.body.data.permissions).toMatchObject({
      canViewClientRecords: true,
      canCreateClientRecords: false,
      canUpdateClientRecords: false,
      canDeleteClientRecords: false,
      canEnterClientLabResults: false,
      canViewClientNotes: false,
    });
  });
});

describe('attachments', () => {
  it('private, scoped keys; sniffed type; signed download after a scope check; replace deletes the old object', async () => {
    const { owner, staff, clinic, otherClinic, otherOwner } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const b = await manualBreeder(owner.accessToken, clinic.id, 'B');
    const t = owner.accessToken;

    const bad = await request(app)
      .post(`${records(clinic.id, a.id)}/upload-url`)
      .set(bearer(t))
      .send({ section: 'files', filename: 'x.html', mimeType: 'text/html', size: 10 });
    expect(bad.status).toBe(400);
    const big = await request(app)
      .post(`${records(clinic.id, a.id)}/upload-url`)
      .set(bearer(t))
      .send({
        section: 'files',
        filename: 'x.pdf',
        mimeType: 'application/pdf',
        size: 50 * 1024 * 1024,
      });
    expect(big.status).toBe(400);

    const keyA = await uploadFile(t, clinic.id, a.id, 'files', {
      name: 'report.pdf',
      mimeType: 'application/pdf',
      bytes: PDF,
    });
    expect(keyA.startsWith(`clinic-client-records/${clinic.id}/${a.id}/`)).toBe(true);
    // a key minted for another client cannot be attached here
    const keyB = await uploadFile(t, clinic.id, b.id, 'files', {
      name: 'b.png',
      mimeType: 'image/png',
      bytes: PNG,
    });
    const cross = await create(t, clinic.id, a.id, {
      section: 'files',
      title: 'x',
      attachment: { storageKey: keyB },
    });
    expect(cross.status).toBe(400);
    expect(cross.body.error.code).toBe('STORAGE_KEY_MISMATCH');

    const rec = await create(t, clinic.id, a.id, {
      section: 'files',
      title: 'Report',
      attachment: { storageKey: keyA, name: 'report.pdf' },
      data: { category: 'REPORT' },
    });
    expect(rec.status).toBe(201);
    expect(rec.body.data.attachment).toEqual({
      name: 'report.pdf',
      mimeType: 'application/pdf',
      size: PDF.length,
    });
    expect(JSON.stringify(rec.body)).not.toContain(keyA);

    const dl = await request(app)
      .get(`${records(clinic.id, a.id)}/${rec.body.data.id}/attachment`)
      .set(bearer(staff.accessToken));
    expect(dl.status).toBe(200);
    expect(dl.headers['cache-control']).toBe('no-store');
    expect(dl.body.data).toMatchObject({ mimeType: 'application/pdf', expiresInSeconds: 300 });
    expect(dl.body.data.url).toContain(keyA);
    // wrong clinic / wrong client path
    expect(
      (
        await request(app)
          .get(`${records(otherClinic.id, a.id)}/${rec.body.data.id}/attachment`)
          .set(bearer(otherOwner.accessToken))
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .get(`${records(clinic.id, b.id)}/${rec.body.data.id}/attachment`)
          .set(bearer(t))
      ).status,
    ).toBe(404);

    // replace → old object deleted after commit
    const keyA2 = await uploadFile(t, clinic.id, a.id, 'files', {
      name: 'new.png',
      mimeType: 'image/png',
      bytes: PNG,
    });
    const rep = await request(app)
      .patch(`${records(clinic.id, a.id)}/${rec.body.data.id}`)
      .set(bearer(t))
      .send({ expectedVersion: 1, attachment: { storageKey: keyA2, name: 'new.png' } });
    expect(rep.status).toBe(200);
    expect(await storage.head(keyA)).toBeNull();
    expect(await storage.head(keyA2)).not.toBeNull();
    // a files record cannot drop its file
    expect(
      (
        await request(app)
          .patch(`${records(clinic.id, a.id)}/${rec.body.data.id}`)
          .set(bearer(t))
          .send({ expectedVersion: 2, attachment: null })
      ).status,
    ).toBe(400);
  });
});

describe('client viewer', () => {
  it('field owner: shared records of shared sections only, notes never, unfinished lab withheld, counters', async () => {
    const { owner, farmOwner, outsider, clinic, farmCode } = await setup();
    const fId = await linkField(owner.accessToken, farmOwner.accessToken, clinic.id, farmCode);
    const t = owner.accessToken;
    const shared = await create(t, clinic.id, fId, {
      section: 'vacc',
      title: 'Newcastle',
      headCount: 5000,
      shared: true,
      reminderDate: plusDays(3),
    });
    await create(t, clinic.id, fId, { section: 'vacc', title: 'Private vacc', shared: false });
    await create(t, clinic.id, fId, {
      section: 'notes',
      title: 'secret',
      details: 'x',
      shared: true,
    });
    const labKey = await uploadFile(t, clinic.id, fId, 'lab', {
      name: 'lab.pdf',
      mimeType: 'application/pdf',
      bytes: PDF,
    });
    const pendingLab = await create(t, clinic.id, fId, {
      section: 'lab',
      title: 'Culture',
      shared: true,
      status: 'NEEDS_REVIEW',
      details: 'interpretation',
      data: { sample: 'swab', result: 'E. coli', unit: 'cfu' },
      attachment: { storageKey: labKey, name: 'lab.pdf' },
    });
    expect(pendingLab.status).toBe(201);

    const fo = bearer(farmOwner.accessToken);
    const vacc = await request(app)
      .get(`${mine}/${fId}/records`)
      .query({ section: 'vacc' })
      .set(fo);
    expect(vacc.status).toBe(200);
    expect(vacc.body.data.items.map((r: { title: string }) => r.title)).toEqual(['Newcastle']);
    expect(vacc.body.data.items[0]).not.toHaveProperty('createdBy');
    expect(vacc.body.data.items[0]).not.toHaveProperty('version');
    expect(vacc.body.data.stats.total).toBe(1);

    expect(
      (await request(app).get(`${mine}/${fId}/records`).query({ section: 'notes' }).set(fo)).status,
    ).toBe(404);

    const lab = await request(app).get(`${mine}/${fId}/records`).query({ section: 'lab' }).set(fo);
    const l = lab.body.data.items[0];
    expect(l).toMatchObject({
      title: 'Culture',
      resultWithheld: true,
      details: null,
      attachment: null,
    });
    expect(l.data).toEqual({ sample: 'swab' });
    expect(
      (await request(app).get(`${mine}/${fId}/records/${l.id}/attachment`).set(fo)).status,
    ).toBe(404);
    // once final, the result and the report become visible
    await request(app)
      .patch(`${records(clinic.id, fId)}/${pendingLab.body.data.id}`)
      .set(bearer(t))
      .send({ expectedVersion: 1, status: 'ABNORMAL' })
      .expect(200);
    const lab2 = await request(app).get(`${mine}/${fId}/records`).query({ section: 'lab' }).set(fo);
    expect(lab2.body.data.items[0]).toMatchObject({
      resultWithheld: false,
      details: 'interpretation',
    });
    const dl = await request(app).get(`${mine}/${fId}/records/${l.id}/attachment`).set(fo);
    expect(dl.status).toBe(200);
    expect(dl.body.data.url).toContain(labKey);

    // counters + mark read
    const c1 = await request(app).get(`${mine}/${fId}/records/counters`).set(fo);
    const vc = c1.body.data.find((x: { section: string }) => x.section === 'vacc');
    expect(vc).toEqual({ section: 'vacc', unread: 1, due: 1, total: 1 });
    expect(c1.body.data.some((x: { section: string }) => x.section === 'notes')).toBe(false);
    await request(app)
      .post(`${mine}/${fId}/records/read`)
      .set(fo)
      .send({ section: 'vacc' })
      .expect(204);
    const c2 = await request(app).get(`${mine}/${fId}/records/counters`).set(fo);
    expect(c2.body.data.find((x: { section: string }) => x.section === 'vacc').unread).toBe(0);

    // hiding the whole section wins over a shared record
    const sec = await request(app)
      .get(`${clients(clinic.id)}/${fId}`)
      .set(bearer(t));
    const hidden = (sec.body.data.sections as Section[]).map((s) =>
      s.key === 'vacc' ? { ...s, shared: false } : s,
    );
    await request(app)
      .put(`${clients(clinic.id)}/sections`)
      .set(bearer(t))
      .send({ kind: 'FIELD', clientId: fId, scope: 'one', sections: hidden })
      .expect(200);
    expect(
      (await request(app).get(`${mine}/${fId}/records`).query({ section: 'vacc' }).set(fo)).status,
    ).toBe(404);

    // strangers
    expect(
      (
        await request(app)
          .get(`${mine}/${fId}/records`)
          .query({ section: 'lab' })
          .set(bearer(outsider.accessToken))
      ).status,
    ).toBe(404);
    expect(shared.status).toBe(201);
  });

  it('free breeder: medical sections stay clinic-only; appointments / reminders can be shared', async () => {
    const { owner, breeder, clinic } = await setup();
    const bId = await linkBreeder(owner.accessToken, breeder.accessToken, clinic.id, breeder.id);
    await create(owner.accessToken, clinic.id, bId, { section: 'vacc', title: 'V', shared: true });
    await create(owner.accessToken, clinic.id, bId, {
      section: 'appoint',
      title: 'Visit',
      time: '09:30',
      date: plusDays(1),
      shared: true,
    });
    const bb = bearer(breeder.accessToken);
    expect(
      (await request(app).get(`${mine}/${bId}/records`).query({ section: 'vacc' }).set(bb)).status,
    ).toBe(404);
    const ap = await request(app)
      .get(`${mine}/${bId}/records`)
      .query({ section: 'appoint' })
      .set(bb);
    expect(ap.body.data.items).toHaveLength(1);
    const counters = await request(app).get(`${mine}/${bId}/records/counters`).set(bb);
    const keys = counters.body.data.map((x: { section: string }) => x.section);
    expect(keys).toContain('appoint');
    expect(keys).not.toContain('vacc');
  });

  it('leaving ends access (lists, files, old ids); the clinic keeps its archive; re-linking does not re-expose history', async () => {
    const { owner, farmOwner, clinic, farmCode } = await setup();
    const fId = await linkField(owner.accessToken, farmOwner.accessToken, clinic.id, farmCode);
    const t = owner.accessToken;
    const key = await uploadFile(t, clinic.id, fId, 'files', {
      name: 'old.png',
      mimeType: 'image/png',
      bytes: PNG,
    });
    const old = await create(t, clinic.id, fId, {
      section: 'files',
      title: 'Old file',
      shared: true,
      attachment: { storageKey: key },
    });
    const fo = bearer(farmOwner.accessToken);
    expect(
      (await request(app).get(`${mine}/${fId}/records/${old.body.data.id}/attachment`).set(fo))
        .status,
    ).toBe(200);

    await request(app).post(`${mine}/${fId}/leave`).set(fo).expect(200);
    for (const path of [
      `${mine}/${fId}/records?section=files`,
      `${mine}/${fId}/records/counters`,
      `${mine}/${fId}/records/${old.body.data.id}/attachment`,
    ]) {
      expect((await request(app).get(path).set(fo)).status).toBe(404);
    }
    // the clinic keeps everything, read-only while the client is archived
    const archive = await request(app)
      .get(records(clinic.id, fId))
      .query({ section: 'files' })
      .set(bearer(t));
    expect(archive.body.data.items).toHaveLength(1);
    expect(
      await getTestDb()('clinic_client_records').where({ clinic_client_id: fId }).count('* as n'),
    ).toEqual([{ n: '1' }]);

    // re-link (new request accepted by the owner)
    const again = await linkField(t, farmOwner.accessToken, clinic.id, farmCode);
    expect(again).toBe(fId);
    const after = await request(app)
      .get(`${mine}/${fId}/records`)
      .query({ section: 'files' })
      .set(fo);
    expect(after.status).toBe(200);
    expect(after.body.data.items).toHaveLength(0);
    expect(
      (await request(app).get(`${mine}/${fId}/records/${old.body.data.id}/attachment`).set(fo))
        .status,
    ).toBe(404);
    // new shares are visible
    await create(t, clinic.id, fId, { section: 'exam', title: 'New visit', shared: true });
    const ex = await request(app).get(`${mine}/${fId}/records`).query({ section: 'exam' }).set(fo);
    expect(ex.body.data.items.map((r: { title: string }) => r.title)).toEqual(['New visit']);
    // audit provenance intact
    const audits = await getTestDb()('audit_logs').where({ entity_id: old.body.data.id });
    expect(audits.length).toBeGreaterThan(0);
  });

  it('archiving by the clinic suspends client access until restored', async () => {
    const { owner, farmOwner, clinic, farmCode } = await setup();
    const fId = await linkField(owner.accessToken, farmOwner.accessToken, clinic.id, farmCode);
    await create(owner.accessToken, clinic.id, fId, { section: 'exam', title: 'V', shared: true });
    const fo = bearer(farmOwner.accessToken);
    await request(app)
      .post(`${clients(clinic.id)}/${fId}/archive`)
      .set(bearer(owner.accessToken))
      .expect(200);
    expect(
      (await request(app).get(`${mine}/${fId}/records`).query({ section: 'exam' }).set(fo)).status,
    ).toBe(404);
    await request(app)
      .post(`${clients(clinic.id)}/${fId}/restore`)
      .set(bearer(owner.accessToken))
      .expect(200);
    expect(
      (await request(app).get(`${mine}/${fId}/records`).query({ section: 'exam' }).set(fo)).body
        .data.items,
    ).toHaveLength(1);
  });
});

describe('notifications', () => {
  it('a newly shared record notifies the linked client without medical content; private / locked ones do not', async () => {
    const { owner, farmOwner, breeder, clinic, farmCode } = await setup();
    const fId = await linkField(owner.accessToken, farmOwner.accessToken, clinic.id, farmCode);
    const bId = await linkBreeder(owner.accessToken, breeder.accessToken, clinic.id, breeder.id);
    const count = async (tok: string) =>
      ((await listNotifications(app, tok)).body.data as Array<{ type: string }>).filter(
        (n) => n.type === 'CLINIC_RECORD_SHARED',
      );
    await create(owner.accessToken, clinic.id, fId, {
      section: 'treat',
      title: 'Secret drug',
      shared: false,
    });
    await create(owner.accessToken, clinic.id, bId, {
      section: 'treat',
      title: 'Locked',
      shared: true,
    });
    const sh = await create(owner.accessToken, clinic.id, fId, {
      section: 'lab',
      title: 'Brucella test',
      shared: true,
    });
    await expect.poll(async () => (await count(farmOwner.accessToken)).length).toBe(1);
    const n = (await count(farmOwner.accessToken))[0] as unknown as Record<string, unknown>;
    const s = JSON.stringify(n);
    expect(s).not.toContain('Brucella');
    expect(s).not.toContain('Secret drug');
    expect(n).toMatchObject({ data: expect.objectContaining({ relationId: fId, section: 'lab' }) });
    // edits of an already shared record do not re-notify
    await request(app)
      .patch(`${records(clinic.id, fId)}/${sh.body.data.id}`)
      .set(bearer(owner.accessToken))
      .send({ expectedVersion: 1, title: 'Brucella test 2' })
      .expect(200);
    await new Promise((r) => setTimeout(r, 300));
    expect(await count(farmOwner.accessToken)).toHaveLength(1);
    expect(await count(breeder.accessToken)).toHaveLength(0);
  });
});

describe('clinic-wide pages', () => {
  it('labs aggregate breeders and fields; due lists appointments / reminders of the next 7 days', async () => {
    const { owner, farmOwner, clinic, farmCode } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const fId = await linkField(owner.accessToken, farmOwner.accessToken, clinic.id, farmCode);
    await create(owner.accessToken, clinic.id, a.id, { section: 'lab', title: 'CBC' });
    await create(owner.accessToken, clinic.id, fId, {
      section: 'lab',
      title: 'PCR',
      status: 'NORMAL',
    });
    const labs = await request(app)
      .get(`${API}/organizations/${clinic.id}/clinic-medical/labs`)
      .set(bearer(owner.accessToken));
    expect(labs.status).toBe(200);
    expect(labs.body.data.map((l: { client: { kind: string } }) => l.client.kind).sort()).toEqual([
      'BREEDER',
      'FIELD',
    ]);
    const pending = await request(app)
      .get(`${API}/organizations/${clinic.id}/clinic-medical/labs`)
      .query({ status: 'PENDING' })
      .set(bearer(owner.accessToken));
    expect(pending.body.data.map((l: { title: string }) => l.title)).toEqual(['CBC']);

    await create(owner.accessToken, clinic.id, a.id, {
      section: 'appoint',
      title: 'Soon',
      date: plusDays(2),
      time: '08:00',
    });
    await create(owner.accessToken, clinic.id, a.id, {
      section: 'remind',
      title: 'Far',
      date: plusDays(20),
    });
    const due = await request(app)
      .get(`${API}/organizations/${clinic.id}/clinic-medical/due`)
      .set(bearer(owner.accessToken));
    expect(due.body.data.map((d: { title: string }) => d.title)).toEqual(['Soon']);
  });
});

describe('purge and account deletion', () => {
  it('a purged clinic takes its client records (and files) with it; a deleted author keeps the stamp', async () => {
    const { admin, owner, vet, clinic } = await setup();
    const a = await manualBreeder(owner.accessToken, clinic.id);
    const key = await uploadFile(vet.accessToken, clinic.id, a.id, 'files', {
      name: 'x.png',
      mimeType: 'image/png',
      bytes: PNG,
    });
    const rec = await create(vet.accessToken, clinic.id, a.id, {
      section: 'files',
      title: 'X',
      attachment: { storageKey: key },
    });
    const db = getTestDb();
    const vetName = (await db('clinic_client_records').where({ id: rec.body.data.id }).first())
      .created_by_name as string;
    const del = await request(app)
      .delete(`${API}/users/me`)
      .set(bearer(vet.accessToken))
      .send({ password: vet.password });
    expect(del.status).toBe(200);
    const row = await db('clinic_client_records').where({ id: rec.body.data.id }).first();
    expect(row).toMatchObject({ created_by_user_id: null, created_by_name: vetName });

    await request(app)
      .delete(`${API}/admin/organizations/${clinic.id}`)
      .set(bearer(admin.accessToken))
      .expect(200);
    const purge = await request(app)
      .delete(`${API}/admin/organizations/${clinic.id}/permanent`)
      .set(bearer(admin.accessToken));
    expect(purge.status).toBe(200);
    expect(await db('clinic_client_records').where({ organization_id: clinic.id })).toHaveLength(0);
    await expect.poll(async () => await storage.head(key)).toBeNull();
  });
});
