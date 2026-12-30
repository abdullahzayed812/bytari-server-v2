import { afterEach, describe, expect, it, vi } from 'vitest';
import { pino } from 'pino';
import {
  RorkAiResponder,
  toChatHistory,
} from '../../src/modules/consultations/infrastructure/rork-ai-responder.js';
import type { MessageSource } from '../../src/modules/consultations/domain/thread.constants.js';

const logger = pino({ level: 'silent' });
const URL = 'https://toolkit.example/v2/vercel/v1/chat/completions';
const KEY = 'rork_sk_test';
const MODEL = 'anthropic/claude-haiku-5.5';

function make(apiKey: string | null = KEY): RorkAiResponder {
  return new RorkAiResponder({ url: URL, timeoutMs: 5_000, apiKey, model: MODEL }, logger);
}

const completion = (content: unknown) => ({
  choices: [{ message: { role: 'assistant', content } }],
});

function msg(source: MessageSource, body: string): { source: MessageSource; body: string } {
  return { source, body };
}

function jsonResponse(body: unknown, init: { ok?: boolean; status?: number } = {}): Response {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('RorkAiResponder', () => {
  it('POSTs {model, messages} with a Bearer secret, one system prompt + mapped roles', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(completion('  hello there  ')));
    vi.stubGlobal('fetch', fetchMock);

    const out = await make().generate({
      kind: 'CONSULTATION',
      threadId: 't1',
      messages: [
        msg('USER', 'my cat is sick'),
        msg('AI', 'earlier ai note'),
        msg('SUPERVISOR', 'a vet replied'),
        msg('SYSTEM', 'system note'),
      ],
    });

    expect(out).toBe('hello there');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(URL);
    expect(opts.method).toBe('POST');
    const headers = opts.headers as Record<string, string>;
    expect(headers['content-type']).toBe('application/json');
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    const payload = JSON.parse(opts.body as string) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
    };
    expect(payload.model).toBe(MODEL);
    expect(payload.messages[0]?.role).toBe('system');
    // AI + SUPERVISOR merge into one assistant turn; the SYSTEM notice is dropped.
    expect(payload.messages.slice(1).map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(payload.messages[2]?.content).toBe('earlier ai note\n\na vet replied');
    expect(payload.messages.filter((m) => m.role === 'system')).toHaveLength(1);
    expect(payload.messages.map((m) => m.content)).not.toContain('');
  });

  it('returns null for a blank / missing completion', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(completion('   '))));
    expect(
      await make().generate({ kind: 'INQUIRY', threadId: 't', messages: [msg('USER', 'q')] }),
    ).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({})));
    expect(
      await make().generate({ kind: 'INQUIRY', threadId: 't', messages: [msg('USER', 'q')] }),
    ).toBeNull();
  });

  it('never calls the endpoint when there is no user message to answer', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const out = await make().generate({
      kind: 'CONSULTATION',
      threadId: 't',
      messages: [msg('SYSTEM', 'note'), msg('USER', '   ')],
    });
    expect(out).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws on a non-2xx response with the provider error (caller logs it)', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ error: 'Invalid secret key' }, { ok: false, status: 401 }),
        ),
    );
    await expect(
      make().generate({ kind: 'CONSULTATION', threadId: 't', messages: [msg('USER', 'q')] }),
    ).rejects.toThrow(/401: Invalid secret key/);
  });

  it('fails clearly without calling the provider when no secret is configured', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      make(null).generate({ kind: 'INQUIRY', threadId: 't', messages: [msg('USER', 'q')] }),
    ).rejects.toThrow(/AI_TOOLKIT_API_KEY/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('toChatHistory drops leading responder turns so the first turn is the user', () => {
    expect(
      toChatHistory([msg('ADMIN', 'hello from admin'), msg('USER', 'hi'), msg('USER', 'more')]),
    ).toEqual([{ role: 'user', content: 'hi\n\nmore' }]);
  });

  it('propagates a network / timeout rejection', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('The operation timed out')));
    await expect(
      make().generate({ kind: 'CONSULTATION', threadId: 't', messages: [msg('USER', 'q')] }),
    ).rejects.toThrow(/timed out/);
  });
});
