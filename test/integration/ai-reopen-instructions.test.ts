import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { DomainEvent } from '../../src/shared/events/index.js';
import { ALL_EVENTS } from '../../src/shared/events/index.js';
import type { AiResponderPort } from '../../src/modules/consultations/index.js';
import { buildSystemMessages } from '../../src/modules/consultations/infrastructure/rork-ai-responder.js';
import { buildTestApp } from '../helpers/app.js';
import { closeTestDb, ensureSchema, getTestDb, resetDb } from '../helpers/db.js';
import {
  bearer,
  createConsultation,
  createInquiry,
  listThreadMessages,
  registerAdmin,
  registerApprovedVet,
  registerSupportSupervisor,
  registerUser,
  sendThreadMessage,
  setAiSettings,
} from '../helpers/factories.js';

/** Records what the domain hands to the AI provider; numbered replies. */
class RecordingAiResponder implements AiResponderPort {
  inputs: Array<Parameters<AiResponderPort['generate']>[0]> = [];
  generate(input: Parameters<AiResponderPort['generate']>[0]): Promise<string | null> {
    this.inputs.push(input);
    return Promise.resolve(`رد آلي رقم ${this.inputs.length}`);
  }
}

const ai = new RecordingAiResponder();
const { app, container } = buildTestApp({ aiResponder: ai });
const events: DomainEvent[] = [];
container.eventBus.subscribe(ALL_EVENTS, (e: DomainEvent) => {
  if (e.name.startsWith('consultation.') || e.name.startsWith('inquiry.')) events.push(e);
});
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

const reopen = (token: string, base: 'consultations' | 'inquiries', id: string) =>
  request(app).post(`/api/v1/admin/${base}/${id}/reopen`).set(bearer(token));
const close = (token: string, base: 'consultations' | 'inquiries', id: string) =>
  request(app).post(`/api/v1/${base}/${id}/close`).set(bearer(token));
const setThreadInstruction = (
  token: string,
  base: 'consultations' | 'inquiries',
  id: string,
  aiInstruction: string | null,
) =>
  request(app)
    .put(`/api/v1/admin/${base}/${id}/ai-instruction`)
    .set(bearer(token))
    .send({ aiInstruction });
const sources = async (token: string, base: 'consultations' | 'inquiries', id: string) =>
  ((await listThreadMessages(app, token, base, id)).body.data as Array<{ source: string }>).map(
    (m) => m.source,
  );

beforeAll(() => ensureSchema());
beforeEach(async () => {
  await resetDb();
  await getTestDb()('ai_settings').update({ enabled: false, instruction: null });
  ai.inputs = [];
  events.length = 0;
});
afterAll(() => closeTestDb());

describe('Reopening AI-closed conversations', () => {
  it('admin reopens → creator + admin continue, AI keeps answering → close → reopen again (same id, full history)', async () => {
    const admin = await registerAdmin(app);
    await setAiSettings(app, admin.accessToken, { consultationAiEnabled: true });
    const owner = await registerUser(app);

    const created = await createConsultation(app, owner.accessToken, 'my cat sneezes');
    const id = created.body.data.id as string;
    expect(created.body.data).toMatchObject({
      status: 'CLOSED',
      aiResponded: true,
      aiContinued: false,
    });

    // --- reopen #1 ---
    const r1 = await reopen(admin.accessToken, 'consultations', id);
    expect(r1.status).toBe(200);
    expect(r1.body.data).toMatchObject({ id, status: 'OPEN', aiContinued: true, closedAt: null });

    // creator follow-up → AI answers, thread stays OPEN (no auto-close)
    expect(
      (await sendThreadMessage(app, owner.accessToken, 'consultations', id, 'still sneezing'))
        .status,
    ).toBe(201);
    // admin posts too (human reply; the AI does not answer the admin)
    expect(
      (await sendThreadMessage(app, admin.accessToken, 'consultations', id, 'admin note')).status,
    ).toBe(201);
    // another creator message → another AI answer
    expect(
      (await sendThreadMessage(app, owner.accessToken, 'consultations', id, 'and fever?')).status,
    ).toBe(201);

    let t = await request(app).get(`/api/v1/consultations/${id}`).set(bearer(owner.accessToken));
    expect(t.body.data).toMatchObject({ id, status: 'OPEN', aiContinued: true });
    expect(await sources(owner.accessToken, 'consultations', id)).toEqual([
      'USER',
      'AI',
      'USER',
      'AI',
      'ADMIN',
      'USER',
      'AI',
    ]);
    expect(ai.inputs).toHaveLength(3);
    // the AI sees the whole conversation history of the SAME thread
    expect(ai.inputs[2]!.threadId).toBe(id);
    expect(ai.inputs[2]!.messages.map((m) => m.body)).toEqual([
      'my cat sneezes',
      'رد آلي رقم 1',
      'still sneezing',
      'رد آلي رقم 2',
      'admin note',
      'and fever?',
    ]);

    // --- close again ---
    const c1 = await close(admin.accessToken, 'consultations', id);
    expect(c1.status).toBe(200);
    expect(c1.body.data).toMatchObject({ status: 'CLOSED', aiContinued: false });
    expect((await sendThreadMessage(app, owner.accessToken, 'consultations', id, 'x')).status).toBe(
      409,
    );

    // --- reopen #2 (repeatable) ---
    expect((await reopen(admin.accessToken, 'consultations', id)).body.data).toMatchObject({
      id,
      status: 'OPEN',
      aiContinued: true,
    });
    await sendThreadMessage(app, owner.accessToken, 'consultations', id, 'one more');
    expect(ai.inputs).toHaveLength(4);
    expect((await close(admin.accessToken, 'consultations', id)).body.data.status).toBe('CLOSED');

    // no second thread was ever created; history intact
    expect(await getTestDb()('consultations').count<{ count: string }[]>('* as count')).toEqual([
      { count: '1' },
    ]);
    expect(await sources(owner.accessToken, 'consultations', id)).toHaveLength(9);

    // audit trail: auto-close, reopen, close, reopen, close
    const audit = await getTestDb()('audit_logs')
      .where({ entity_id: id })
      .whereIn('action', ['CONSULTATION_CLOSED', 'CONSULTATION_REOPENED'])
      .orderBy('created_at', 'asc')
      .select('action', 'actor_user_id', 'metadata');
    expect(audit.map((a) => a.action)).toEqual([
      'CONSULTATION_CLOSED',
      'CONSULTATION_REOPENED',
      'CONSULTATION_CLOSED',
      'CONSULTATION_REOPENED',
      'CONSULTATION_CLOSED',
    ]);
    expect(audit[0]!.metadata).toMatchObject({ reason: 'AI_SINGLE_RESPONSE' });
    expect(audit[1]).toMatchObject({ actor_user_id: admin.id });
    expect(audit[1]!.metadata).toMatchObject({ previousClosedByUserId: null, aiResponded: true });

    await tick();
    expect(events.map((e) => e.name)).toContain('consultation.reopened');
    t = await request(app).get(`/api/v1/consultations/${id}`).set(bearer(owner.accessToken));
    expect(t.body.data.status).toBe('CLOSED');
  });

  it('works for inquiries too', async () => {
    const admin = await registerAdmin(app);
    await setAiSettings(app, admin.accessToken, { inquiryAiEnabled: true });
    const vet = await registerApprovedVet(app);
    const id = (await createInquiry(app, vet.accessToken, 'dose?')).body.data.id as string;
    expect((await reopen(admin.accessToken, 'inquiries', id)).body.data.status).toBe('OPEN');
    await sendThreadMessage(app, vet.accessToken, 'inquiries', id, 'for a 5kg dog?');
    expect(await sources(vet.accessToken, 'inquiries', id)).toEqual(['USER', 'AI', 'USER', 'AI']);
    const audit = await getTestDb()('audit_logs').where({
      entity_id: id,
      action: 'INQUIRY_REOPENED',
    });
    expect(audit).toHaveLength(1);
  });

  it('authorization: the creator, a domain supervisor and a stranger cannot reopen; an open thread → 409', async () => {
    const admin = await registerAdmin(app);
    await setAiSettings(app, admin.accessToken, { consultationAiEnabled: true });
    const owner = await registerUser(app);
    const sup = await registerSupportSupervisor(app, admin.accessToken, 'CONSULTATION');
    const stranger = await registerUser(app);
    const id = (await createConsultation(app, owner.accessToken, 'q')).body.data.id as string;

    expect((await reopen(owner.accessToken, 'consultations', id)).status).toBe(403);
    expect((await reopen(sup.accessToken, 'consultations', id)).status).toBe(403);
    expect((await reopen(stranger.accessToken, 'consultations', id)).status).toBe(403);
    const after = await request(app)
      .get(`/api/v1/consultations/${id}`)
      .set(bearer(owner.accessToken));
    expect(after.body.data.status).toBe('CLOSED');

    expect((await reopen(admin.accessToken, 'consultations', id)).status).toBe(200);
    expect((await reopen(admin.accessToken, 'consultations', id)).status).toBe(409);
    // unknown id → 404
    expect(
      (await reopen(admin.accessToken, 'consultations', '00000000-0000-4000-8000-000000000000'))
        .status,
    ).toBe(404);
  });

  it('a sender block survives reopening', async () => {
    const admin = await registerAdmin(app);
    await setAiSettings(app, admin.accessToken, { consultationAiEnabled: true });
    const owner = await registerUser(app);
    const id = (await createConsultation(app, owner.accessToken, 'q')).body.data.id as string;
    await request(app)
      .post(`/api/v1/consultations/${id}/block`)
      .set(bearer(admin.accessToken))
      .expect(200);
    await reopen(admin.accessToken, 'consultations', id).expect(200);
    expect(
      (await sendThreadMessage(app, owner.accessToken, 'consultations', id, 'hi')).status,
    ).toBe(403);
  });
});

describe('Reopen notifications', () => {
  const notifTypes = async (userId: string): Promise<string[]> => {
    await new Promise((r) => setTimeout(r, 150));
    const rows = await getTestDb()('notifications')
      .where({ recipient_user_id: userId })
      .orderBy('created_at', 'asc')
      .select('type', 'data');
    return rows.map((r: { type: string }) => r.type);
  };

  it('the creator is notified on every reopen (deep-link data = thread id) and on every later close', async () => {
    const admin = await registerAdmin(app);
    await setAiSettings(app, admin.accessToken, { consultationAiEnabled: true });
    const owner = await registerUser(app);
    const id = (await createConsultation(app, owner.accessToken, 'q')).body.data.id as string;

    await reopen(admin.accessToken, 'consultations', id).expect(200);
    await close(admin.accessToken, 'consultations', id).expect(200);
    await reopen(admin.accessToken, 'consultations', id).expect(200);
    await close(admin.accessToken, 'consultations', id).expect(200);

    const types = (await notifTypes(owner.id)).filter((t) => t !== 'CONSULTATION_MESSAGE_RECEIVED');
    expect(types).toEqual([
      'CONSULTATION_REOPENED',
      'CONSULTATION_CLOSED',
      'CONSULTATION_REOPENED',
      'CONSULTATION_CLOSED',
    ]);
    const row = await getTestDb()('notifications')
      .where({ recipient_user_id: owner.id, type: 'CONSULTATION_REOPENED' })
      .first();
    expect(row).toMatchObject({ entity_type: 'CONSULTATION', entity_id: id });
    expect(row.data).toMatchObject({ consultationId: id });
    expect(row.title).toBe('أُعيد فتح استشارتك');

    // visible through the API too
    const list = await request(app).get('/api/v1/notifications').set(bearer(owner.accessToken));
    expect((list.body.data as Array<{ type: string }>).map((n) => n.type)).toContain(
      'CONSULTATION_REOPENED',
    );
  });

  it('inquiries: the vet who asked is notified', async () => {
    const admin = await registerAdmin(app);
    await setAiSettings(app, admin.accessToken, { inquiryAiEnabled: true });
    const vet = await registerApprovedVet(app);
    const id = (await createInquiry(app, vet.accessToken, 'dose?')).body.data.id as string;
    await reopen(admin.accessToken, 'inquiries', id).expect(200);
    expect(await notifTypes(vet.id)).toContain('INQUIRY_REOPENED');
  });

  it('an admin reopening their own consultation gets no self-notification', async () => {
    const admin = await registerAdmin(app);
    await setAiSettings(app, admin.accessToken, { consultationAiEnabled: true });
    const id = (await createConsultation(app, admin.accessToken, 'test')).body.data.id as string;
    await reopen(admin.accessToken, 'consultations', id).expect(200);
    expect(await notifTypes(admin.id)).not.toContain('CONSULTATION_REOPENED');
  });
});

describe('Persistent AI instructions (global saved + per-conversation)', () => {
  it('global instruction is saved once, persisted in the DB, sent on every request, and edits apply to the next request', async () => {
    const admin = await registerAdmin(app);
    await setAiSettings(app, admin.accessToken, {
      consultationAiEnabled: true,
      consultationAiInstruction: 'تعليمات v1',
    });
    const row = await getTestDb()('ai_settings').where({ key: 'CONSULTATION_AI' }).first();
    expect(row.instruction).toBe('تعليمات v1');
    // read back (what the dashboard shows after a reload)
    const view = await request(app).get('/api/v1/admin/ai-settings').set(bearer(admin.accessToken));
    expect(view.body.data.consultationAiInstruction).toBe('تعليمات v1');

    const owner = await registerUser(app);
    await createConsultation(app, owner.accessToken, 'a');
    await createConsultation(app, owner.accessToken, 'b');
    expect(ai.inputs.map((i) => i.instruction)).toEqual(['تعليمات v1', 'تعليمات v1']);

    await setAiSettings(app, admin.accessToken, { consultationAiInstruction: 'تعليمات v2' });
    await createConsultation(app, owner.accessToken, 'c');
    expect(ai.inputs[2]!.instruction).toBe('تعليمات v2');

    // audit: setting changes recorded, text itself kept out
    const audits = await getTestDb()('audit_logs').where({ action: 'AI_SETTING_UPDATED' });
    expect(audits.some((a) => a.metadata.instructionLength === 'تعليمات v2'.length)).toBe(true);
  });

  it('per-conversation instruction is separate from the global one, admin-only, hidden from the creator', async () => {
    const admin = await registerAdmin(app);
    await setAiSettings(app, admin.accessToken, {
      consultationAiEnabled: true,
      consultationAiInstruction: 'GLOBAL',
    });
    const owner = await registerUser(app);
    const sup = await registerSupportSupervisor(app, admin.accessToken, 'CONSULTATION');
    const id = (await createConsultation(app, owner.accessToken, 'q')).body.data.id as string;
    const other = (await createConsultation(app, owner.accessToken, 'q2')).body.data.id as string;

    // only an AI manager may set it
    expect((await setThreadInstruction(sup.accessToken, 'consultations', id, 'x')).status).toBe(
      403,
    );
    expect((await setThreadInstruction(owner.accessToken, 'consultations', id, 'x')).status).toBe(
      403,
    );
    const set = await setThreadInstruction(admin.accessToken, 'consultations', id, '  CONVO  ');
    expect(set.status).toBe(200);
    expect(set.body.data).toMatchObject({ id, aiInstruction: 'CONVO' });

    // the creator and the supervisor never see it; the admin does
    const asOwner = await request(app)
      .get(`/api/v1/consultations/${id}`)
      .set(bearer(owner.accessToken));
    expect(asOwner.body.data).not.toHaveProperty('aiInstruction');
    const asSup = await request(app)
      .get(`/api/v1/consultations/${id}`)
      .set(bearer(sup.accessToken));
    expect(asSup.body.data).not.toHaveProperty('aiInstruction');
    const asAdmin = await request(app)
      .get(`/api/v1/admin/consultations/${id}`)
      .set(bearer(admin.accessToken));
    expect(asAdmin.body.data.aiInstruction).toBe('CONVO');

    // reopen + continue: both instructions reach the AI, separately
    await reopen(admin.accessToken, 'consultations', id).expect(200);
    await sendThreadMessage(app, owner.accessToken, 'consultations', id, 'more');
    expect(ai.inputs.at(-1)).toMatchObject({
      instruction: 'GLOBAL',
      conversationInstruction: 'CONVO',
    });

    // the global instruction is untouched; the other conversation has none
    const view = await request(app).get('/api/v1/admin/ai-settings').set(bearer(admin.accessToken));
    expect(view.body.data.consultationAiInstruction).toBe('GLOBAL');
    await reopen(admin.accessToken, 'consultations', other).expect(200);
    await sendThreadMessage(app, owner.accessToken, 'consultations', other, 'more');
    expect(ai.inputs.at(-1)).toMatchObject({
      instruction: 'GLOBAL',
      conversationInstruction: null,
    });

    // clearing
    expect(
      (await setThreadInstruction(admin.accessToken, 'consultations', id, '')).body.data
        .aiInstruction,
    ).toBeNull();
    const audits = await getTestDb()('audit_logs').where({
      entity_id: id,
      action: 'CONSULTATION_AI_INSTRUCTION_UPDATED',
    });
    expect(audits).toHaveLength(2);
    expect(JSON.stringify(audits)).not.toContain('CONVO');
  });

  it('prompt layering: built-in safety rules first (with precedence), then global, then conversation', () => {
    const msgs = buildSystemMessages({
      kind: 'CONSULTATION',
      instruction: 'GLOBAL',
      conversationInstruction: 'CONVO',
    });
    expect(msgs.map((m) => m.role)).toEqual(['system', 'system', 'system']);
    expect(msgs[0]!.content).toContain('لا تقدّم تشخيصًا نهائيًا');
    expect(msgs[0]!.content).toContain('لها الأولوية دائمًا');
    expect(msgs[1]!.content).toMatch(/GLOBAL$/);
    expect(msgs[2]!.content).toMatch(/CONVO$/);
    expect(buildSystemMessages({ kind: 'INQUIRY' })).toHaveLength(1);
  });
});
