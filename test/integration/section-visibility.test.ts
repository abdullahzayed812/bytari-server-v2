import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildTestApp } from '../helpers/app.js';
import { closeTestDb, ensureSchema, getTestDb, resetDb } from '../helpers/db.js';
import {
  bearer,
  createSyndicate,
  registerAdmin,
  registerApprovedVet,
  registerModerator,
  registerUser,
} from '../helpers/factories.js';

const { app } = buildTestApp();
const API = '/api/v1';

beforeAll(() => ensureSchema());
beforeEach(() => resetDb());
afterAll(() => closeTestDb());

const publicView = (token: string) =>
  request(app).get(`${API}/home-sections/visibility`).set(bearer(token));
const setSyndicate = (token: string, enabled: unknown) =>
  request(app)
    .patch(`${API}/admin/home-sections/visibility`)
    .set(bearer(token))
    .send({ veterinarySyndicateSectionEnabled: enabled });
const syn = (path: string) => `${API}/syndicates${path}`;

describe('Sections-page visibility — Veterinary Syndicate switch', () => {
  it('defaults to enabled with no saved row (existing behaviour kept)', async () => {
    const user = await registerUser(app);
    const res = await publicView(user.accessToken);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      veterinarySyndicateSectionEnabled: true,
      veterinarySyndicateHomeEnabled: true,
    });
    expect(await getTestDb()('section_visibility_settings').count('* as n').first()).toEqual({
      n: '0',
    });
  });

  it('an admin disables and re-enables it; every user (any session) reads the saved value; each change is audited', async () => {
    const admin = await registerAdmin(app);
    const vet = await registerApprovedVet(app);

    const off = await setSyndicate(admin.accessToken, false);
    expect(off.status).toBe(200);
    expect(off.body.data.veterinarySyndicateSectionEnabled).toBe(false);
    expect((await publicView(vet.accessToken)).body.data.veterinarySyndicateSectionEnabled).toBe(
      false,
    );
    // A brand-new session (fresh login) still sees the persisted value.
    const login = await request(app)
      .post(`${API}/auth/login`)
      .send({ email: vet.email, password: vet.password });
    expect(login.status).toBe(200);
    const fresh = await publicView(
      login.body.data.tokens?.accessToken ?? login.body.data.accessToken,
    );
    expect(fresh.body.data.veterinarySyndicateSectionEnabled).toBe(false);
    // Admin read reflects it too.
    const adminView = await request(app)
      .get(`${API}/admin/home-sections/visibility`)
      .set(bearer(admin.accessToken));
    expect(adminView.body.data.veterinarySyndicateSectionEnabled).toBe(false);

    const on = await setSyndicate(admin.accessToken, true);
    expect(on.body.data.veterinarySyndicateSectionEnabled).toBe(true);
    expect((await publicView(vet.accessToken)).body.data.veterinarySyndicateSectionEnabled).toBe(
      true,
    );

    // Saving the same value again is not a change → not audited.
    await setSyndicate(admin.accessToken, true);

    const audits = await getTestDb()('audit_logs')
      .where({ action: 'SECTION_VISIBILITY_UPDATED' })
      .orderBy('created_at', 'asc');
    expect(audits).toHaveLength(2);
    expect(audits.map((a) => a.actor_user_id)).toEqual([admin.id, admin.id]);
    expect(audits.map((a) => a.metadata)).toEqual([
      { key: 'VETERINARY_SYNDICATE_SECTION_ENABLED', oldValue: true, newValue: false },
      { key: 'VETERINARY_SYNDICATE_SECTION_ENABLED', oldValue: false, newValue: true },
    ]);
  });

  it('non-admins cannot read the admin view or change the switch; bad values are rejected', async () => {
    const admin = await registerAdmin(app);
    const vet = await registerApprovedVet(app);
    const mod = await registerModerator(app);
    expect((await setSyndicate(vet.accessToken, false)).status).toBe(403);
    expect((await setSyndicate(mod.accessToken, false)).status).toBe(403);
    expect(
      (await request(app).get(`${API}/admin/home-sections/visibility`).set(bearer(vet.accessToken)))
        .status,
    ).toBe(403);
    expect(
      (await request(app).patch(`${API}/admin/home-sections/visibility`).send({})).status,
    ).toBe(401);
    expect((await setSyndicate(admin.accessToken, 'no')).status).toBe(422);
    const empty = await request(app)
      .patch(`${API}/admin/home-sections/visibility`)
      .set(bearer(admin.accessToken))
      .send({});
    expect(empty.status).toBe(422);
    const unknown = await request(app)
      .patch(`${API}/admin/home-sections/visibility`)
      .set(bearer(admin.accessToken))
      .send({ somethingElse: true });
    expect(unknown.status).toBe(422);
    // Nothing changed.
    expect((await publicView(vet.accessToken)).body.data.veterinarySyndicateSectionEnabled).toBe(
      true,
    );
  });

  it("affects the Sections page only: off, every syndicate workflow and the doctors' home pinned block keep working", async () => {
    const admin = await registerAdmin(app);
    const vet = await registerApprovedVet(app);
    const other = await registerApprovedVet(app);
    const s = await createSyndicate(app, admin.accessToken, { name: 'نقابة بغداد' });

    // Existing data before disabling: a registration, a submission, a pin.
    expect(
      (
        await request(app)
          .post(syn(`/${s.id}/registration`))
          .set(bearer(vet.accessToken))
      ).status,
    ).toBe(201);
    expect(
      (
        await request(app)
          .post(syn(`/${s.id}/submissions`))
          .set(bearer(vet.accessToken))
          .send({ kind: 'INQUIRY', message: 'سؤال' })
      ).status,
    ).toBe(201);
    expect(
      (
        await request(app)
          .put(syn(`/${s.id}/pin`))
          .set(bearer(vet.accessToken))
          .send({ pinned: true })
      ).status,
    ).toBe(200);

    await setSyndicate(admin.accessToken, false);
    // The flag the Sections page reads is off …
    expect((await publicView(vet.accessToken)).body.data.veterinarySyndicateSectionEnabled).toBe(
      false,
    );

    // … and nothing else changes for a non-admin doctor: browse, branches,
    // registration, new requests and pinning all still work.
    const list = await request(app).get(syn('/')).set(bearer(vet.accessToken));
    expect(list.status).toBe(200);
    expect((list.body.data as { id: string }[]).map((x) => x.id)).toContain(s.id);
    expect(
      (
        await request(app)
          .get(syn(`/${s.id}/branches`))
          .set(bearer(vet.accessToken))
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post(syn(`/${s.id}/registration`))
          .set(bearer(other.accessToken))
      ).status,
    ).toBe(201);
    expect(
      (
        await request(app)
          .post(syn(`/${s.id}/submissions`))
          .set(bearer(vet.accessToken))
          .send({ kind: 'INQUIRY', message: 'سؤال آخر' })
      ).status,
    ).toBe(201);
    expect(
      (
        await request(app)
          .put(syn(`/${s.id}/pin`))
          .set(bearer(other.accessToken))
          .send({ pinned: true })
      ).status,
    ).toBe(200);

    // The doctors' home page pinned block is unaffected.
    const pinned = await request(app).get(syn('/pinned')).set(bearer(vet.accessToken));
    expect(pinned.status).toBe(200);
    expect((pinned.body.data as { id: string }[]).map((x) => x.id)).toEqual([s.id]);

    // Nothing was deleted.
    const db = getTestDb();
    expect(await db('organizations').where({ id: s.id, status: 'ACTIVE' }).first()).toBeTruthy();
    const mySubs = await request(app).get(syn('/submissions/mine')).set(bearer(vet.accessToken));
    expect(mySubs.body.data).toHaveLength(2);

    // Re-enabled: the flag is back on; the data is the same.
    await setSyndicate(admin.accessToken, true);
    expect((await publicView(vet.accessToken)).body.data.veterinarySyndicateSectionEnabled).toBe(
      true,
    );
    const back = await request(app).get(syn('/pinned')).set(bearer(vet.accessToken));
    expect((back.body.data as { id: string }[]).map((x) => x.id)).toEqual([s.id]);
  });

  it('other sections are unaffected by the switch', async () => {
    const admin = await registerAdmin(app);
    const vet = await registerApprovedVet(app);
    await setSyndicate(admin.accessToken, false);
    const sections = await request(app).get(`${API}/home-sections`).set(bearer(vet.accessToken));
    expect(sections.status).toBe(200);
    expect((sections.body.data as unknown[]).length).toBe(7);
    expect(
      (await request(app).get(`${API}/vet-jobs/offers`).set(bearer(vet.accessToken))).status,
    ).toBe(200);
  });
});

describe('Veterinarian Home visibility — pinned syndicates switch ("صور أقسام الصفحة الرئيسية")', () => {
  it('is independent of the Sections-page switch, audited, admin-only, and blocks nothing', async () => {
    const admin = await registerAdmin(app);
    const vet = await registerApprovedVet(app);
    const setHome = (token: string, enabled: unknown) =>
      request(app)
        .patch(`${API}/admin/home-sections/visibility`)
        .set(bearer(token))
        .send({ veterinarySyndicateHomeEnabled: enabled });

    const off = await setHome(admin.accessToken, false);
    expect(off.status).toBe(200);
    expect(off.body.data).toEqual({
      veterinarySyndicateSectionEnabled: true,
      veterinarySyndicateHomeEnabled: false,
    });
    expect((await publicView(vet.accessToken)).body.data).toEqual({
      veterinarySyndicateSectionEnabled: true,
      veterinarySyndicateHomeEnabled: false,
    });
    const audit = await getTestDb()('audit_logs')
      .where({ action: 'SECTION_VISIBILITY_UPDATED' })
      .orderBy('created_at', 'desc')
      .first();
    expect(audit.metadata).toMatchObject({
      key: 'VETERINARY_SYNDICATE_HOME_ENABLED',
      oldValue: true,
      newValue: false,
    });

    // Presentation only: the syndicate features keep working.
    expect((await request(app).get(syn('/pinned')).set(bearer(vet.accessToken))).status).toBe(200);
    expect((await request(app).get(syn('/')).set(bearer(vet.accessToken))).status).toBe(200);

    // Only the admin permission may change it; booleans only.
    expect((await setHome(vet.accessToken, true)).status).toBe(403);
    expect((await setHome(admin.accessToken, 'off')).status).toBe(422);

    const on = await setHome(admin.accessToken, true);
    expect(on.body.data.veterinarySyndicateHomeEnabled).toBe(true);
  });
});
