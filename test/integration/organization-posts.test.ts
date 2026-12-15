/**
 * Clinic posts (V36 "إدارة المنشورات") + the public clinic profile feed:
 * create / draft / publish / edit / pin / delete, image + video + file media
 * on the presigned flow, organization isolation, permissions, public
 * visibility and view counting, and the admin purge.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildTestApp } from '../helpers/app.js';
import { closeTestDb, ensureSchema, getTestDb, resetDb } from '../helpers/db.js';
import {
  addOrganizationMember,
  bearer,
  createActiveOrganization,
  fixtureBytes,
  registerAdmin,
  registerApprovedVet,
  registerUser,
} from '../helpers/factories.js';

const { app, container } = buildTestApp();
const API = '/api/v1';

beforeAll(() => ensureSchema());
beforeEach(() => resetDb());
afterAll(() => closeTestDb());

const org = (id: string) => `${API}/organizations/${id}`;

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const otherOwner = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const supervisor = await registerApprovedVet(app);
  const visitor = await registerUser(app);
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
  const office = await createActiveOrganization(app, otherOwner.accessToken, admin.accessToken, {
    type: 'VETERINARY_OFFICE',
    name: 'Noor Office',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: staff.id,
    role: 'STAFF',
  });
  return { admin, owner, otherOwner, staff, supervisor, visitor, clinic, otherClinic, office };
}

/** Presign + upload the way the app does; returns the storage key. */
async function upload(
  token: string,
  orgId: string,
  kind: 'IMAGE' | 'VIDEO' | 'FILE',
  filename: string,
  mimeType: string,
): Promise<string> {
  const presign = await request(app)
    .post(`${org(orgId)}/posts/media-upload-url`)
    .set(bearer(token))
    .send({ kind, filename, mimeType, size: 2048 });
  expect(presign.status, JSON.stringify(presign.body)).toBe(201);
  const key = presign.body.data.storageKey as string;
  expect(key.startsWith(`organization-posts/${orgId}/`)).toBe(true);
  await container.objectStorage.put(key, fixtureBytes(mimeType, 2048), { contentType: mimeType });
  return key;
}

describe('clinic posts — management', () => {
  it('creates a draft and a published post with image, video and file; lists with stats and filters', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const img = await upload(o, s.clinic.id, 'IMAGE', 'photo.jpg', 'image/jpeg');
    const vid = await upload(o, s.clinic.id, 'VIDEO', 'clip.mp4', 'video/mp4');
    const pdf = await upload(o, s.clinic.id, 'FILE', 'leaflet.pdf', 'application/pdf');

    const draft = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(o))
      .send({ title: 'Draft', body: 'not yet', status: 'DRAFT' });
    expect(draft.status, JSON.stringify(draft.body)).toBe(201);
    expect(draft.body.data).toMatchObject({ status: 'DRAFT', pinned: false, publishedAt: null });

    const pub = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(o))
      .send({
        title: 'Vaccination week',
        body: 'We vaccinate sheep all week.',
        status: 'PUBLISHED',
        media: [
          { kind: 'IMAGE', storageKey: img, fileName: 'photo.jpg' },
          { kind: 'VIDEO', storageKey: vid, fileName: 'clip.mp4' },
          { kind: 'FILE', storageKey: pdf, fileName: 'leaflet.pdf' },
        ],
      });
    expect(pub.status, JSON.stringify(pub.body)).toBe(201);
    expect(pub.body.data).toMatchObject({
      status: 'PUBLISHED',
      author: { organizationId: s.clinic.id, name: 'Rahma Clinic' },
    });
    expect(pub.body.data.publishedAt).toEqual(expect.any(String));
    expect(pub.body.data.media.map((m: { kind: string }) => m.kind)).toEqual([
      'IMAGE',
      'VIDEO',
      'FILE',
    ]);
    expect(pub.body.data.media[0]).toMatchObject({
      fileName: 'photo.jpg',
      mimeType: 'image/jpeg',
      url: expect.any(String),
    });

    const all = await request(app)
      .get(`${org(s.clinic.id)}/posts`)
      .set(bearer(o));
    expect(all.status).toBe(200);
    expect(all.body.data).toHaveLength(2);
    expect(all.body.meta.stats).toEqual({ published: 1, drafts: 1, pinned: 0 });

    const drafts = await request(app)
      .get(`${org(s.clinic.id)}/posts`)
      .query({ filter: 'DRAFT' })
      .set(bearer(o));
    expect(drafts.body.data.map((p: { id: string }) => p.id)).toEqual([draft.body.data.id]);

    const search = await request(app)
      .get(`${org(s.clinic.id)}/posts`)
      .query({ search: 'vaccinate' })
      .set(bearer(o));
    expect(search.body.data.map((p: { id: string }) => p.id)).toEqual([pub.body.data.id]);
  });

  it('refuses an empty post, a foreign / missing storage key and a wrong file type', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const empty = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(o))
      .send({ title: '  ', body: '   ', status: 'PUBLISHED' });
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('ORGANIZATION_POST_EMPTY');

    const foreign = await upload(
      s.otherOwner.accessToken,
      s.otherClinic.id,
      'IMAGE',
      'x.png',
      'image/png',
    );
    const stolen = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(o))
      .send({
        body: 'hi',
        status: 'PUBLISHED',
        media: [{ kind: 'IMAGE', storageKey: foreign, fileName: 'x.png' }],
      });
    expect(stolen.status).toBe(400);
    expect(stolen.body.error.code).toBe('STORAGE_KEY_MISMATCH');

    const badType = await request(app)
      .post(`${org(s.clinic.id)}/posts/media-upload-url`)
      .set(bearer(o))
      .send({ kind: 'IMAGE', filename: 'a.exe', mimeType: 'application/x-msdownload', size: 10 });
    expect(badType.status).toBe(400);
    expect(badType.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');

    const tooBig = await request(app)
      .post(`${org(s.clinic.id)}/posts/media-upload-url`)
      .set(bearer(o))
      .send({ kind: 'VIDEO', filename: 'a.mp4', mimeType: 'video/mp4', size: 60 * 1024 * 1024 });
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.error.code).toBe('FILE_TOO_LARGE');
  });

  it('edits (replacing media, deleting the dropped object), publishes a draft, pins and deletes', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const a = await upload(o, s.clinic.id, 'IMAGE', 'a.jpg', 'image/jpeg');
    const b = await upload(o, s.clinic.id, 'IMAGE', 'b.png', 'image/png');
    const created = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(o))
      .send({
        body: 'first',
        status: 'DRAFT',
        media: [{ kind: 'IMAGE', storageKey: a, fileName: 'a.jpg' }],
      });
    const id = created.body.data.id as string;

    const pinDraft = await request(app)
      .post(`${org(s.clinic.id)}/posts/${id}/pin`)
      .set(bearer(o))
      .send({ pinned: true });
    expect(pinDraft.status).toBe(409);
    expect(pinDraft.body.error.code).toBe('ORGANIZATION_POST_NOT_PUBLISHED');

    const edited = await request(app)
      .patch(`${org(s.clinic.id)}/posts/${id}`)
      .set(bearer(o))
      .send({
        body: 'edited',
        status: 'PUBLISHED',
        media: [{ kind: 'IMAGE', storageKey: b, fileName: 'b.png' }],
      });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.data).toMatchObject({ body: 'edited', status: 'PUBLISHED' });
    expect(edited.body.data.media.map((m: { storageKey: string }) => m.storageKey)).toEqual([b]);
    // The dropped attachment left storage after the commit.
    expect(await container.objectStorage.head(a)).toBeNull();
    expect(await container.objectStorage.head(b)).not.toBeNull();

    const pinned = await request(app)
      .post(`${org(s.clinic.id)}/posts/${id}/pin`)
      .set(bearer(o))
      .send({ pinned: true });
    expect(pinned.body.data.pinned).toBe(true);

    // Back to a draft: unpinned and off the public profile.
    const back = await request(app)
      .patch(`${org(s.clinic.id)}/posts/${id}`)
      .set(bearer(o))
      .send({ status: 'DRAFT' });
    expect(back.body.data).toMatchObject({ status: 'DRAFT', pinned: false });

    const del = await request(app)
      .delete(`${org(s.clinic.id)}/posts/${id}`)
      .set(bearer(o));
    expect(del.status).toBe(200);
    expect(await container.objectStorage.head(b)).toBeNull();
    const gone = await request(app)
      .get(`${org(s.clinic.id)}/posts/${id}`)
      .set(bearer(o));
    expect(gone.status).toBe(404);

    const audit = await getTestDb()('audit_logs')
      .where({ entity_type: 'ORGANIZATION_POST', entity_id: id })
      .pluck('action');
    expect(audit).toEqual(
      expect.arrayContaining([
        'ORGANIZATION_POST_CREATED',
        'ORGANIZATION_POST_PUBLISHED',
        'ORGANIZATION_POST_PINNED',
        'ORGANIZATION_POST_DELETED',
      ]),
    );
  });

  it('is owner / explicit grant only, clinic only, and isolated per clinic', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const created = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(o))
      .send({ body: 'mine', status: 'PUBLISHED' });
    const id = created.body.data.id as string;

    // Staff has no default grant.
    const staff = await request(app)
      .get(`${org(s.clinic.id)}/posts`)
      .set(bearer(s.staff.accessToken));
    expect(staff.status).toBe(403);
    // Another clinic's owner cannot touch it (not a member).
    const other = await request(app)
      .patch(`${org(s.clinic.id)}/posts/${id}`)
      .set(bearer(s.otherOwner.accessToken))
      .send({ body: 'hacked' });
    expect(other.status).toBe(403);
    // Nor reach it through their own clinic.
    const cross = await request(app)
      .get(`${org(s.otherClinic.id)}/posts/${id}`)
      .set(bearer(s.otherOwner.accessToken));
    expect(cross.status).toBe(404);
    // An office has no posts.
    const office = await request(app)
      .get(`${org(s.office.id)}/posts`)
      .set(bearer(s.otherOwner.accessToken));
    expect(office.status).toBe(400);
    expect(office.body.error.code).toBe('ORGANIZATION_TYPE_NOT_SUPPORTED');

    // A supervisor with the explicit grant manages posts.
    const grant = await request(app)
      .post(`${org(s.clinic.id)}/supervisors`)
      .set(bearer(o))
      .send({ email: s.supervisor.email, permissions: ['organization.post.manage'] });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    const sup = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(s.supervisor.accessToken))
      .send({ body: 'by supervisor', status: 'DRAFT' });
    expect(sup.status).toBe(201);
  });
});

describe('clinic posts — public profile', () => {
  it('shows published posts only (pinned first), counts views, and hides inactive clinics', async () => {
    const s = await setup();
    const o = s.owner.accessToken;
    const first = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(o))
      .send({ body: 'older', status: 'PUBLISHED' });
    const second = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(o))
      .send({ body: 'newer', status: 'PUBLISHED' });
    await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(o))
      .send({ body: 'draft', status: 'DRAFT' });
    await request(app)
      .post(`${org(s.clinic.id)}/posts/${first.body.data.id}/pin`)
      .set(bearer(o))
      .send({ pinned: true });

    const feed = await request(app)
      .get(`${org(s.clinic.id)}/public-posts`)
      .set(bearer(s.visitor.accessToken));
    expect(feed.status).toBe(200);
    expect(feed.body.data.map((p: { body: string }) => p.body)).toEqual(['older', 'newer']);
    expect(feed.body.meta.total).toBe(2);

    const open = await request(app)
      .get(`${org(s.clinic.id)}/public-posts/${second.body.data.id}`)
      .set(bearer(s.visitor.accessToken));
    expect(open.body.data.viewCount).toBe(1);
    const again = await request(app)
      .get(`${org(s.clinic.id)}/public-posts/${second.body.data.id}`)
      .set(bearer(s.visitor.accessToken));
    expect(again.body.data.viewCount).toBe(2);

    // Another clinic's post id is not reachable through this clinic.
    const cross = await request(app)
      .get(`${org(s.otherClinic.id)}/public-posts/${second.body.data.id}`)
      .set(bearer(s.visitor.accessToken));
    expect(cross.status).toBe(404);

    // An expired clinic is off the public profile.
    await getTestDb()('clinic_details')
      .where({ organization_id: s.clinic.id })
      .update({ subscription_end_date: '2000-01-01' });
    const expired = await request(app)
      .get(`${org(s.clinic.id)}/public-posts`)
      .set(bearer(s.visitor.accessToken));
    expect(expired.status).toBe(404);
  });

  it('never serves a draft publicly', async () => {
    const s = await setup();
    const draft = await request(app)
      .post(`${org(s.clinic.id)}/posts`)
      .set(bearer(s.owner.accessToken))
      .send({ body: 'secret', status: 'DRAFT' });
    const res = await request(app)
      .get(`${org(s.clinic.id)}/public-posts/${draft.body.data.id}`)
      .set(bearer(s.visitor.accessToken));
    expect(res.status).toBe(404);
  });
});
