/**
 * 2026-12-16 phase:
 *  - clinic post likes + comments (public view, counts, author / clinic delete,
 *    permissions, audit, owner notification, organization scoping);
 *  - "إدارة الحقل": the farm owner allows a linked clinic; a clinic vet then
 *    joins the farm as VETERINARIAN; withdrawing / leaving / archiving ends
 *    exactly the memberships that came through the clinic.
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
  joinFarm,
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

const org = (id: string) => `${API}/organizations/${id}`;
const clients = (orgId: string) => `${org(orgId)}/clinic-clients`;
const mine = `${API}/me/clinic-relations`;

// ---------------------------------------------------------------------------
// posts — likes and comments
// ---------------------------------------------------------------------------

async function postSetup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const visitor = await registerUser(app, { firstName: 'Ali', lastName: 'Hasan' });
  const visitor2 = await registerUser(app);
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
    userId: staff.id,
    role: 'STAFF',
  });
  const mk = async (status: 'PUBLISHED' | 'DRAFT') => {
    const r = await request(app)
      .post(`${org(clinic.id)}/posts`)
      .set(bearer(owner.accessToken))
      .send({ title: `T ${status}`, body: 'body', status });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data.id as string;
  };
  const postId = await mk('PUBLISHED');
  const draftId = await mk('DRAFT');
  return { owner, staff, visitor, visitor2, otherOwner, clinic, otherClinic, postId, draftId };
}

describe('clinic posts — likes', () => {
  it('likes / unlikes idempotently and reports counts + likedByMe per viewer', async () => {
    const s = await postSetup();
    const like = (token: string) =>
      request(app)
        .post(`${org(s.clinic.id)}/public-posts/${s.postId}/like`)
        .set(bearer(token));

    expect((await like(s.visitor.accessToken)).body.data).toEqual({
      likeCount: 1,
      commentCount: 0,
      likedByMe: true,
    });
    // a second like by the same user changes nothing
    expect((await like(s.visitor.accessToken)).body.data.likeCount).toBe(1);
    expect((await like(s.visitor2.accessToken)).body.data.likeCount).toBe(2);

    const feed = await request(app)
      .get(`${org(s.clinic.id)}/public-posts`)
      .set(bearer(s.visitor.accessToken));
    expect(feed.body.data[0]).toMatchObject({ likeCount: 2, likedByMe: true, commentCount: 0 });
    const asOwner = await request(app)
      .get(`${org(s.clinic.id)}/public-posts/${s.postId}`)
      .set(bearer(s.owner.accessToken));
    expect(asOwner.body.data).toMatchObject({ likeCount: 2, likedByMe: false });

    const un = await request(app)
      .delete(`${org(s.clinic.id)}/public-posts/${s.postId}/like`)
      .set(bearer(s.visitor.accessToken));
    expect(un.body.data).toMatchObject({ likeCount: 1, likedByMe: false });

    // the management list carries the counts too
    const manage = await request(app)
      .get(`${org(s.clinic.id)}/posts`)
      .set(bearer(s.owner.accessToken));
    expect(manage.body.data.find((p: { id: string }) => p.id === s.postId)).toMatchObject({
      likeCount: 1,
    });
  });

  it('cannot like a draft, another clinic’s post id, or without signing in', async () => {
    const s = await postSetup();
    const draft = await request(app)
      .post(`${org(s.clinic.id)}/public-posts/${s.draftId}/like`)
      .set(bearer(s.visitor.accessToken));
    expect(draft.status).toBe(404);
    const crossOrg = await request(app)
      .post(`${org(s.otherClinic.id)}/public-posts/${s.postId}/like`)
      .set(bearer(s.visitor.accessToken));
    expect(crossOrg.status).toBe(404);
    const anon = await request(app).post(`${org(s.clinic.id)}/public-posts/${s.postId}/like`);
    expect(anon.status).toBe(401);
  });
});

describe('clinic posts — comments', () => {
  it('adds and lists comments (oldest first) with author, count and mine flag; empty refused', async () => {
    const s = await postSetup();
    const add = (token: string, body: string) =>
      request(app)
        .post(`${org(s.clinic.id)}/public-posts/${s.postId}/comments`)
        .set(bearer(token))
        .send({ body });

    const c1 = await add(s.visitor.accessToken, '  Thanks doctor  ');
    expect(c1.status, JSON.stringify(c1.body)).toBe(201);
    expect(c1.body.data).toMatchObject({
      body: 'Thanks doctor',
      mine: true,
      author: { userId: s.visitor.id, name: 'Ali Hasan' },
    });
    await add(s.visitor2.accessToken, 'Second');
    expect((await add(s.visitor.accessToken, '   ')).status).toBe(422);
    expect((await add(s.visitor.accessToken, 'x'.repeat(1001))).status).toBe(422);

    const list = await request(app)
      .get(`${org(s.clinic.id)}/public-posts/${s.postId}/comments`)
      .set(bearer(s.visitor2.accessToken));
    expect(list.status).toBe(200);
    expect(list.body.data.map((c: { body: string; mine: boolean }) => [c.body, c.mine])).toEqual([
      ['Thanks doctor', false],
      ['Second', true],
    ]);
    expect(list.body.meta.total).toBe(2);

    const post = await request(app)
      .get(`${org(s.clinic.id)}/public-posts/${s.postId}`)
      .set(bearer(s.visitor.accessToken));
    expect(post.body.data.commentCount).toBe(2);

    // drafts take no comments
    const onDraft = await request(app)
      .post(`${org(s.clinic.id)}/public-posts/${s.draftId}/comments`)
      .set(bearer(s.visitor.accessToken))
      .send({ body: 'hi' });
    expect(onDraft.status).toBe(404);
  });

  it('notifies the clinic owner (ids only), never the commenting owner', async () => {
    const s = await postSetup();
    await request(app)
      .post(`${org(s.clinic.id)}/public-posts/${s.postId}/comments`)
      .set(bearer(s.visitor.accessToken))
      .send({ body: 'Secret text' });
    await request(app)
      .post(`${org(s.clinic.id)}/public-posts/${s.postId}/comments`)
      .set(bearer(s.owner.accessToken))
      .send({ body: 'Owner reply' });
    type N = { type: string; data: Record<string, unknown> };
    const commented = async () =>
      ((await listNotifications(app, s.owner.accessToken)).body.data as N[]).filter(
        (n) => n.type === 'ORGANIZATION_POST_COMMENTED',
      );
    await expect.poll(async () => (await commented()).length).toBe(1);
    const mineOnly = await commented();
    expect(mineOnly[0]?.data).toMatchObject({ organizationId: s.clinic.id, postId: s.postId });
    expect(JSON.stringify(mineOnly[0])).not.toContain('Secret text');
  });

  it('the author deletes only their own comment on the public route', async () => {
    const s = await postSetup();
    const c = await request(app)
      .post(`${org(s.clinic.id)}/public-posts/${s.postId}/comments`)
      .set(bearer(s.visitor.accessToken))
      .send({ body: 'mine' });
    const id = c.body.data.id as string;
    const url = `${org(s.clinic.id)}/public-posts/${s.postId}/comments/${id}`;
    expect((await request(app).delete(url).set(bearer(s.visitor2.accessToken))).status).toBe(404);
    // the clinic owner cannot use the public route for someone else's comment either
    expect((await request(app).delete(url).set(bearer(s.owner.accessToken))).status).toBe(404);
    const ok = await request(app).delete(url).set(bearer(s.visitor.accessToken));
    expect(ok.status).toBe(200);
    const audit = await getTestDb()('audit_logs')
      .where({ action: 'ORGANIZATION_POST_COMMENT_DELETED', entity_id: s.postId })
      .first();
    expect(audit?.metadata).toMatchObject({ commentId: id, deletedBy: 'AUTHOR' });
  });

  it('clinic deletion: `organization.post.manage` only, scoped to the clinic and post, audited', async () => {
    const s = await postSetup();
    const c = await request(app)
      .post(`${org(s.clinic.id)}/public-posts/${s.postId}/comments`)
      .set(bearer(s.visitor.accessToken))
      .send({ body: 'spam' });
    const id = c.body.data.id as string;

    const manageList = await request(app)
      .get(`${org(s.clinic.id)}/posts/${s.postId}/comments`)
      .set(bearer(s.owner.accessToken));
    expect(manageList.status).toBe(200);
    expect(manageList.body.data.map((x: { id: string }) => x.id)).toEqual([id]);

    // STAFF has no post permission; a visitor and another clinic's owner neither
    for (const token of [s.staff.accessToken, s.visitor2.accessToken]) {
      const r = await request(app)
        .delete(`${org(s.clinic.id)}/posts/${s.postId}/comments/${id}`)
        .set(bearer(token));
      expect(r.status).toBe(403);
    }
    const other = await request(app)
      .delete(`${org(s.otherClinic.id)}/posts/${s.postId}/comments/${id}`)
      .set(bearer(s.otherOwner.accessToken));
    expect(other.status).toBe(404);
    // right clinic, wrong post id → 404
    const wrongPost = await request(app)
      .delete(`${org(s.clinic.id)}/posts/${s.draftId}/comments/${id}`)
      .set(bearer(s.owner.accessToken));
    expect(wrongPost.status).toBe(404);

    const del = await request(app)
      .delete(`${org(s.clinic.id)}/posts/${s.postId}/comments/${id}`)
      .set(bearer(s.owner.accessToken));
    expect(del.status).toBe(200);
    const after = await request(app)
      .get(`${org(s.clinic.id)}/public-posts/${s.postId}`)
      .set(bearer(s.visitor.accessToken));
    expect(after.body.data.commentCount).toBe(0);
    const audit = await getTestDb()('audit_logs')
      .where({ action: 'ORGANIZATION_POST_COMMENT_DELETED', entity_id: s.postId })
      .first();
    expect(audit?.actor_user_id).toBe(s.owner.id);
    expect(audit?.metadata).toMatchObject({
      commentId: id,
      deletedBy: 'CLINIC',
      commentAuthorUserId: s.visitor.id,
    });
    expect(JSON.stringify(audit?.metadata)).not.toContain('spam');
  });

  it('deleting a post removes its likes and comments', async () => {
    const s = await postSetup();
    await request(app)
      .post(`${org(s.clinic.id)}/public-posts/${s.postId}/like`)
      .set(bearer(s.visitor.accessToken));
    await request(app)
      .post(`${org(s.clinic.id)}/public-posts/${s.postId}/comments`)
      .set(bearer(s.visitor.accessToken))
      .send({ body: 'x' });
    const del = await request(app)
      .delete(`${org(s.clinic.id)}/posts/${s.postId}`)
      .set(bearer(s.owner.accessToken));
    expect(del.status).toBe(200);
    const db = getTestDb();
    expect(await db('organization_post_likes').where({ post_id: s.postId })).toHaveLength(0);
    expect(await db('organization_post_comments').where({ post_id: s.postId })).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// "إدارة الحقل"
// ---------------------------------------------------------------------------

async function fieldSetup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  const clinicVet = await registerApprovedVet(app);
  const staff = await registerUser(app);
  const farmOwner = await registerUser(app);
  const clinic = await createActiveOrganization(app, owner.accessToken, admin.accessToken, {
    type: 'CLINIC',
    name: 'Rahma Clinic',
  });
  await addOrganizationMember(app, owner.accessToken, clinic.id, {
    userId: clinicVet.id,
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
  const link = await request(app)
    .post(`${clients(clinic.id)}/fields`)
    .set(bearer(owner.accessToken))
    .send({ farmCode });
  expect(link.status, JSON.stringify(link.body)).toBeLessThan(300);
  const field = await getTestDb()('clinic_clients')
    .where({ organization_id: clinic.id, kind: 'FIELD' })
    .first();
  const relationId = field.id as string;
  return { admin, owner, clinicVet, staff, farmOwner, clinic, farm, relationId };
}

const manageField = (token: string, clinicId: string, clientId: string) =>
  request(app)
    .post(`${clients(clinicId)}/${clientId}/manage-field`)
    .set(bearer(token));
const setAllowed = (token: string, relationId: string, allowed: boolean) =>
  request(app).put(`${mine}/${relationId}/field-manage`).set(bearer(token)).send({ allowed });
const membership = (orgId: string, userId: string) =>
  getTestDb()('organization_memberships as m')
    .join('organization_roles as r', 'r.id', 'm.organization_role_id')
    .where({ 'm.organization_id': orgId, 'm.user_id': userId })
    .first('m.status', 'r.key as role', 'm.via_clinic_client_id');

describe('إدارة الحقل — clinic manages a field the owner allowed', () => {
  it('is refused until the farm owner allows it; then the vet joins as VETERINARIAN', async () => {
    const s = await fieldSetup();
    const before = await manageField(s.clinicVet.accessToken, s.clinic.id, s.relationId);
    expect(before.status).toBe(403);
    expect(before.body.error.code).toBe('CLINIC_FIELD_MANAGE_NOT_ALLOWED');

    const file = await request(app)
      .get(`${clients(s.clinic.id)}/${s.relationId}`)
      .set(bearer(s.owner.accessToken));
    expect(file.body.data.fieldManageAllowed).toBe(false);

    // only the farm owner flips the switch
    expect((await setAllowed(s.owner.accessToken, s.relationId, true)).status).toBe(404);
    const allow = await setAllowed(s.farmOwner.accessToken, s.relationId, true);
    expect(allow.status, JSON.stringify(allow.body)).toBe(200);
    expect(allow.body.data.fieldManageAllowed).toBe(true);

    await expect
      .poll(async () =>
        ((await listNotifications(app, s.owner.accessToken)).body.data as { type: string }[]).some(
          (n) => n.type === 'CLINIC_FIELD_MANAGE_CHANGED',
        ),
      )
      .toBe(true);

    const join = await manageField(s.clinicVet.accessToken, s.clinic.id, s.relationId);
    expect(join.status, JSON.stringify(join.body)).toBe(200);
    expect(join.body.data).toMatchObject({
      farmOrganizationId: s.farm.id,
      roleKey: 'VETERINARIAN',
      alreadyMember: false,
    });
    expect(await membership(s.farm.id, s.clinicVet.id)).toMatchObject({
      status: 'ACTIVE',
      role: 'VETERINARIAN',
      via_clinic_client_id: s.relationId,
    });
    // idempotent
    const again = await manageField(s.clinicVet.accessToken, s.clinic.id, s.relationId);
    expect(again.body.data.alreadyMember).toBe(true);

    // the farm owner is told a vet joined (existing farm.member.joined flow)
    await expect
      .poll(
        async () =>
          ((await listNotifications(app, s.farmOwner.accessToken)).body.data as unknown[]).length,
      )
      .toBeGreaterThan(0);

    // a non-veterinarian clinic member cannot hold the role
    const staff = await manageField(s.staff.accessToken, s.clinic.id, s.relationId);
    expect(staff.status).toBe(403);
  });

  it('withdrawing ends only clinic-made memberships; code joins stay', async () => {
    const s = await fieldSetup();
    const codeVet = await registerApprovedVet(app);
    await addOrganizationMember(app, s.owner.accessToken, s.clinic.id, {
      userId: codeVet.id,
      role: 'VETERINARIAN',
    });
    expect((await joinFarm(app, codeVet.accessToken, s.farm.joinCode)).status).toBeLessThan(300);

    await setAllowed(s.farmOwner.accessToken, s.relationId, true);
    await manageField(s.clinicVet.accessToken, s.clinic.id, s.relationId);
    // the code member pressing the button stays a code member
    const codeJoin = await manageField(codeVet.accessToken, s.clinic.id, s.relationId);
    expect(codeJoin.body.data.alreadyMember).toBe(true);

    const revoke = await setAllowed(s.farmOwner.accessToken, s.relationId, false);
    expect(revoke.status).toBe(200);
    expect((await membership(s.farm.id, s.clinicVet.id))?.status).toBe('LEFT');
    expect((await membership(s.farm.id, codeVet.id))?.status).toBe('ACTIVE');
    const audit = await getTestDb()('audit_logs')
      .where({ action: 'ORGANIZATION_MEMBER_REMOVED' })
      .whereRaw(`metadata->>'reason' = 'clinic_field_manage_revoked'`);
    expect(audit).toHaveLength(1);

    expect((await manageField(s.clinicVet.accessToken, s.clinic.id, s.relationId)).status).toBe(
      403,
    );
    // allowed again → the LEFT membership is re-activated
    await setAllowed(s.farmOwner.accessToken, s.relationId, true);
    expect((await manageField(s.clinicVet.accessToken, s.clinic.id, s.relationId)).status).toBe(
      200,
    );
    expect((await membership(s.farm.id, s.clinicVet.id))?.status).toBe('ACTIVE');
  });

  it('the owner leaving the clinic, or the clinic archiving the field, ends it too', async () => {
    const s = await fieldSetup();
    await setAllowed(s.farmOwner.accessToken, s.relationId, true);
    await manageField(s.clinicVet.accessToken, s.clinic.id, s.relationId);
    const archive = await request(app)
      .post(`${clients(s.clinic.id)}/${s.relationId}/archive`)
      .set(bearer(s.owner.accessToken));
    expect(archive.status).toBe(200);
    expect(archive.body.data.fieldManageAllowed).toBe(false);
    expect((await membership(s.farm.id, s.clinicVet.id))?.status).toBe('LEFT');
    expect((await manageField(s.clinicVet.accessToken, s.clinic.id, s.relationId)).status).toBe(
      409,
    );

    // a fresh relationship: restore, allow, join, then the owner leaves
    await request(app)
      .post(`${clients(s.clinic.id)}/${s.relationId}/restore`)
      .set(bearer(s.owner.accessToken));
    await setAllowed(s.farmOwner.accessToken, s.relationId, true);
    await manageField(s.clinicVet.accessToken, s.clinic.id, s.relationId);
    expect((await membership(s.farm.id, s.clinicVet.id))?.status).toBe('ACTIVE');
    const leave = await request(app)
      .post(`${mine}/${s.relationId}/leave`)
      .set(bearer(s.farmOwner.accessToken));
    expect(leave.status).toBe(200);
    expect(leave.body.data.fieldManageAllowed).toBe(false);
    expect((await membership(s.farm.id, s.clinicVet.id))?.status).toBe('LEFT');
    // a left relationship cannot be switched on
    expect((await setAllowed(s.farmOwner.accessToken, s.relationId, true)).status).toBe(409);
  });
});
