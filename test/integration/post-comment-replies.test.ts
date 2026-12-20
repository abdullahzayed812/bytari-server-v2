/**
 * 2026-12-20: the clinic replies to comments on its posts under the CLINIC's
 * identity (Clinic Dashboard → "إدارة التعليقات" → "رد").
 *
 * - the reply is stored on the existing comments table (parent + clinic author);
 * - it is shown as the clinic (name + logo), never as the member who typed it,
 *   while the member stays on the row and in the audit;
 * - only `organization.post.manage` on THAT clinic may reply (staff, outsiders
 *   and other clinics are refused); the request body cannot choose the clinic;
 * - one level only; replies persist, nest under their comment and go with it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildTestApp } from '../helpers/app.js';
import { closeTestDb, ensureSchema, getTestDb, resetDb } from '../helpers/db.js';
import {
  addOrganizationMember,
  bearer,
  createActiveOrganization,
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

async function setup() {
  const admin = await registerAdmin(app);
  const owner = await registerApprovedVet(app);
  await getTestDb()('users')
    .where({ id: owner.id })
    .update({ first_name: 'Omar', last_name: 'Owner' });
  const staff = await registerUser(app);
  const supervisor = await registerApprovedVet(app);
  const visitor = await registerUser(app, { firstName: 'Ali', lastName: 'Hasan' });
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
  const post = await request(app)
    .post(`${org(clinic.id)}/posts`)
    .set(bearer(owner.accessToken))
    .send({ title: 'Vaccines', body: 'body', status: 'PUBLISHED' });
  expect(post.status, JSON.stringify(post.body)).toBe(201);
  const postId = post.body.data.id as string;
  const comment = await request(app)
    .post(`${org(clinic.id)}/public-posts/${postId}/comments`)
    .set(bearer(visitor.accessToken))
    .send({ body: 'When is the next campaign?' });
  expect(comment.status).toBe(201);
  return {
    owner,
    staff,
    supervisor,
    visitor,
    otherOwner,
    clinic,
    otherClinic,
    postId,
    commentId: comment.body.data.id as string,
  };
}

const reply = (
  token: string,
  clinicId: string,
  postId: string,
  commentId: string,
  body: Record<string, unknown> = { body: 'Next Sunday, 9 AM.' },
) =>
  request(app)
    .post(`${org(clinicId)}/posts/${postId}/comments/${commentId}/replies`)
    .set(bearer(token))
    .send(body);

describe('clinic post comments — replies as the clinic', () => {
  it('the owner replies; it shows as the clinic, nested under the comment, and persists', async () => {
    const s = await setup();
    const res = await reply(s.owner.accessToken, s.clinic.id, s.postId, s.commentId);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({
      parentId: s.commentId,
      authorKind: 'ORGANIZATION',
      author: { userId: null, organizationId: s.clinic.id, name: 'Rahma Clinic' },
      body: 'Next Sunday, 9 AM.',
      mine: false,
    });
    // Never the member's own name.
    expect(JSON.stringify(res.body.data)).not.toContain('Omar');

    // The real actor is on the row, the clinic is the author.
    const row = await getTestDb()('organization_post_comments')
      .where({ id: res.body.data.id })
      .first();
    expect(row).toMatchObject({
      user_id: s.owner.id,
      author_organization_id: s.clinic.id,
      parent_comment_id: s.commentId,
    });

    // Public view (a fresh read = "after reload"): the user comment stays a
    // USER comment; the reply hangs under it as the clinic.
    const pub = await request(app)
      .get(`${org(s.clinic.id)}/public-posts/${s.postId}/comments`)
      .set(bearer(s.visitor.accessToken));
    expect(pub.status).toBe(200);
    expect(pub.body.meta.total).toBe(1);
    expect(pub.body.data).toHaveLength(1);
    expect(pub.body.data[0]).toMatchObject({
      id: s.commentId,
      parentId: null,
      authorKind: 'USER',
      author: { userId: s.visitor.id, organizationId: null, name: 'Ali Hasan' },
      mine: true,
    });
    expect(pub.body.data[0].replies).toHaveLength(1);
    expect(pub.body.data[0].replies[0]).toMatchObject({
      authorKind: 'ORGANIZATION',
      author: { name: 'Rahma Clinic', organizationId: s.clinic.id },
      mine: false,
    });
    // The management view nests it the same way.
    const manage = await request(app)
      .get(`${org(s.clinic.id)}/posts/${s.postId}/comments`)
      .set(bearer(s.owner.accessToken));
    expect(manage.body.data[0].replies[0].authorKind).toBe('ORGANIZATION');

    // Audited with the actor; the commenter is notified (ids only).
    const audit = await getTestDb()('audit_logs')
      .where({ action: 'ORGANIZATION_POST_COMMENT_REPLIED' })
      .first();
    expect(audit).toMatchObject({ actor_user_id: s.owner.id });
    expect(audit.metadata).toMatchObject({
      organizationId: s.clinic.id,
      commentId: s.commentId,
      replyId: res.body.data.id,
      commentAuthorUserId: s.visitor.id,
    });
    await new Promise((r) => setTimeout(r, 200));
    const notes = await listNotifications(app, s.visitor.accessToken);
    const note = (notes.body.data as Array<{ type: string; data: Record<string, string> }>).find(
      (n) => n.type === 'ORGANIZATION_POST_COMMENT_REPLIED',
    );
    expect(note?.data).toMatchObject({ organizationId: s.clinic.id, postId: s.postId });
    expect(JSON.stringify(note)).not.toContain('Next Sunday');
  });

  it('refuses staff without the grant, outsiders, another clinic, and cross-clinic ids', async () => {
    const s = await setup();
    // Clinic STAFF have no organization.post.manage.
    expect((await reply(s.staff.accessToken, s.clinic.id, s.postId, s.commentId)).status).toBe(403);
    // A user with no relation to the clinic.
    expect((await reply(s.visitor.accessToken, s.clinic.id, s.postId, s.commentId)).status).toBe(
      403,
    );
    // Another clinic's owner through their own clinic: the post/comment are not theirs.
    expect(
      (await reply(s.otherOwner.accessToken, s.otherClinic.id, s.postId, s.commentId)).status,
    ).toBe(404);
    // … and through this clinic's URL: not a member.
    expect((await reply(s.otherOwner.accessToken, s.clinic.id, s.postId, s.commentId)).status).toBe(
      403,
    );
    // Unauthenticated.
    expect(
      (
        await request(app)
          .post(`${org(s.clinic.id)}/posts/${s.postId}/comments/${s.commentId}/replies`)
          .send({ body: 'x' })
      ).status,
    ).toBe(401);
    // The body cannot name the organization (strict schema) — no impersonation.
    const spoof = await reply(s.owner.accessToken, s.clinic.id, s.postId, s.commentId, {
      body: 'hi',
      organizationId: s.otherClinic.id,
      authorName: 'Other Clinic',
    });
    expect(spoof.status).toBe(422);
    // Empty text.
    expect(
      (await reply(s.owner.accessToken, s.clinic.id, s.postId, s.commentId, { body: '  ' })).status,
    ).toBe(422);
    expect(
      await getTestDb()('organization_post_comments').whereNotNull('parent_comment_id'),
    ).toEqual([]);

    // A supervisor with the explicit grant may reply — still as the clinic.
    const grant = await request(app)
      .post(`${org(s.clinic.id)}/supervisors`)
      .set(bearer(s.owner.accessToken))
      .send({ email: s.supervisor.email, permissions: ['organization.post.manage'] });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    const sup = await reply(s.supervisor.accessToken, s.clinic.id, s.postId, s.commentId);
    expect(sup.status).toBe(201);
    expect(sup.body.data.author).toMatchObject({ name: 'Rahma Clinic', userId: null });
  });

  it('one level only; the DB refuses a clinic author on a top-level comment or another clinic', async () => {
    const s = await setup();
    const first = await reply(s.owner.accessToken, s.clinic.id, s.postId, s.commentId);
    const nested = await reply(s.owner.accessToken, s.clinic.id, s.postId, first.body.data.id);
    expect(nested.status).toBe(409);
    expect(nested.body.error.code).toBe('ORGANIZATION_POST_COMMENT_NOT_REPLYABLE');

    const db = getTestDb();
    // Direct writes that would let a comment speak for a clinic are rejected.
    await expect(
      db('organization_post_comments').insert({
        post_id: s.postId,
        organization_id: s.clinic.id,
        user_id: s.visitor.id,
        body: 'top-level as clinic',
        author_organization_id: s.clinic.id,
      }),
    ).rejects.toThrow(/chk_org_post_comments_org_reply/);
    await expect(
      db('organization_post_comments').insert({
        post_id: s.postId,
        organization_id: s.clinic.id,
        user_id: s.visitor.id,
        body: 'reply as another clinic',
        parent_comment_id: s.commentId,
        author_organization_id: s.otherClinic.id,
      }),
    ).rejects.toThrow(/chk_org_post_comments_org_reply/);
  });

  it('the commenter cannot delete the clinic reply; deleting the comment removes its replies (audited)', async () => {
    const s = await setup();
    const r1 = await reply(s.owner.accessToken, s.clinic.id, s.postId, s.commentId);
    // Even the member who typed it cannot remove it through the public route.
    const asAuthor = await request(app)
      .delete(`${org(s.clinic.id)}/public-posts/${s.postId}/comments/${r1.body.data.id}`)
      .set(bearer(s.owner.accessToken));
    expect(asAuthor.status).toBe(404);
    // The clinic removes its own reply from the dashboard.
    const own = await request(app)
      .delete(`${org(s.clinic.id)}/posts/${s.postId}/comments/${r1.body.data.id}`)
      .set(bearer(s.owner.accessToken));
    expect(own.status).toBe(200);

    await reply(s.owner.accessToken, s.clinic.id, s.postId, s.commentId);
    const del = await request(app)
      .delete(`${org(s.clinic.id)}/public-posts/${s.postId}/comments/${s.commentId}`)
      .set(bearer(s.visitor.accessToken));
    expect(del.status).toBe(200);
    expect(await getTestDb()('organization_post_comments').where({ post_id: s.postId })).toEqual(
      [],
    );
    const audit = await getTestDb()('audit_logs')
      .where({ action: 'ORGANIZATION_POST_COMMENT_DELETED' })
      .orderBy('created_at', 'desc')
      .first();
    expect(audit.metadata).toMatchObject({ commentId: s.commentId, replyCount: 1 });
  });
});
