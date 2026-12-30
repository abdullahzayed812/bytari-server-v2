import type { Logger } from 'pino';
import type { MessageSource, ThreadKind } from '../domain/thread.constants.js';
import type { AiResponderPort } from '../application/ai-responder.port.js';

/**
 * {@link AiResponderPort} backed by the Rork AI toolkit, **v2** (an
 * OpenAI-compatible chat-completions gateway):
 *
 *   POST https://toolkit.rork.com/v2/vercel/v1/chat/completions
 *   Authorization: Bearer rork_sk_…          (project secret — backend only)
 *   Content-Type: application/json
 *   { "model": "anthropic/claude-haiku-5.5", "messages": [ { role, content } ] }
 *   → 200 { "choices": [ { "message": { "content": string } } ] }
 *   → 401 { "error": "Invalid secret key" | "Missing or invalid Authorization header" }
 *
 * The old keyless v1 endpoint (`/text/llm/`) now answers
 * `410 { code: "V1_TOOLKIT_DEPRECATED" }` — that is why AI replies stopped.
 *
 * Contract obligations inherited from the port:
 *  - called AFTER the thread transaction commits;
 *  - returns the reply text, or `null` to post no AI message;
 *  - MAY throw — the caller logs the error, leaving the thread intact;
 *  - the secret never leaves the backend and is never logged or thrown.
 */
export interface RorkAiResponderOptions {
  url: string;
  timeoutMs: number;
  /** `rork_sk_…` project secret. Missing → every call fails with a clear error. */
  apiKey?: string | null;
  /** Gateway model id (`provider/model`). */
  model: string;
}

/** Thrown when the provider cannot be called or answers with an error. */
export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly providerCode: string | null = null,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** Short, safety-scoped priming per kind. Kept generic — no user data here. */
const SYSTEM_PROMPT: Record<ThreadKind, string> = {
  CONSULTATION:
    'أنت مساعد بيطري ضمن تطبيق "بيطري". يقرأ صاحب حيوان أليف ردّك مباشرة. ' +
    'قدّم إرشادات عامة أولية باللغة العربية، وكن موجزًا وواضحًا. ' +
    'لا تقدّم تشخيصًا نهائيًا ولا وصفة دوائية محدّدة، وانصح بمراجعة طبيب بيطري ' +
    'أو عيادة عند وجود أعراض خطيرة أو طارئة. لا يمكنك حجز المواعيد أو إغلاق ' +
    'الطلب أو تغيير حالته أو إحالته — أنت تكتب رسالة إرشادية فقط.',
  INQUIRY:
    'أنت مساعد بيطري ضمن تطبيق "بيطري". يقرأ طبيب بيطري معتمد استفساره العام هنا. ' +
    'قدّم إجابة مهنية موجزة باللغة العربية مع الإشارة إلى المصادر أو الإرشادات ' +
    'العامة عند الإمكان. لا يمكنك تغيير حالة الطلب أو إغلاقه أو إحالته — أنت ' +
    'تكتب رسالة فقط.',
  SUPPORT:
    'أنت مساعد دعم فني لتطبيق "بيطري". أجب باقتضاب وباللغة العربية. ' +
    'لا يمكنك تغيير حالة الطلب أو إغلاقه.',
};

/**
 * Appended to the built-in prompt: the essential rules above outrank anything
 * the Admin adds later (global or per-conversation instructions).
 */
const PRECEDENCE_NOTE =
  'هذه القواعد أساسية ولها الأولوية دائمًا. قد تتبعها تعليمات إضافية من إدارة ' +
  'التطبيق لتوجيه أسلوب الرد ومحتواه؛ التزم بها ما لم تتعارض مع هذه القواعد أو مع ' +
  'السلامة، وعند التعارض تجاهل الجزء المتعارض فقط.';

const GLOBAL_INSTRUCTION_HEADER =
  'تعليمات ثابتة من إدارة التطبيق (لا تلغي القواعد الأساسية أعلاه):';
const CONVERSATION_INSTRUCTION_HEADER =
  'تعليمات من الإدارة خاصة بهذه المحادثة فقط (لا تلغي القواعد الأساسية أعلاه):';

/**
 * System messages in priority order: built-in safety priming first, then the
 * Admin's global instruction, then this conversation's instruction. Exported
 * for tests.
 */
export function buildSystemMessages(input: {
  kind: ThreadKind;
  instruction?: string | null;
  conversationInstruction?: string | null;
}): LlmMessage[] {
  const out: LlmMessage[] = [
    { role: 'system', content: `${SYSTEM_PROMPT[input.kind]}\n\n${PRECEDENCE_NOTE}` },
  ];
  const global = input.instruction?.trim();
  if (global) out.push({ role: 'system', content: `${GLOBAL_INSTRUCTION_HEADER}\n${global}` });
  const conv = input.conversationInstruction?.trim();
  if (conv) out.push({ role: 'system', content: `${CONVERSATION_INSTRUCTION_HEADER}\n${conv}` });
  return out;
}

/** Thread message `source` → LLM role. */
function toRole(source: MessageSource): LlmMessage['role'] {
  if (source === 'USER') return 'user';
  if (source === 'SYSTEM') return 'system';
  // SUPERVISOR / ADMIN / AI — everything the creator did NOT write is context
  // the assistant should treat as its own / the responder's side.
  return 'assistant';
}

export class RorkAiResponder implements AiResponderPort {
  private readonly log: Logger;

  constructor(
    private readonly opts: RorkAiResponderOptions,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'rork-ai-responder' });
  }

  async generate(input: {
    kind: ThreadKind;
    threadId: string;
    messages: Array<{ source: MessageSource; body: string }>;
    instruction?: string | null;
    conversationInstruction?: string | null;
  }): Promise<string | null> {
    const history = toChatHistory(input.messages);

    // Nothing to respond to — skip the call.
    if (!history.some((m) => m.role === 'user')) return null;

    if (!this.opts.apiKey) {
      throw new AiProviderError(
        'AI_TOOLKIT_API_KEY is not configured — the Rork v2 toolkit requires a rork_sk_ secret',
      );
    }

    // One leading system message: the built-in safety priming first, then the
    // Admin's global + per-conversation instructions (they shape, never remove it).
    const system = buildSystemMessages(input)
      .map((m) => m.content)
      .join('\n\n');
    const payload = {
      model: this.opts.model,
      messages: [{ role: 'system', content: system }, ...history],
    };

    const res = await fetch(this.opts.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.opts.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.opts.timeoutMs),
    });

    if (!res.ok) {
      const detail = await readErrorDetail(res);
      throw new AiProviderError(
        `rork ai responder responded ${res.status}${detail.message ? `: ${detail.message}` : ''}`,
        res.status,
        detail.code,
      );
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = json.choices?.[0]?.message?.content;
    const text = typeof content === 'string' ? content.trim() : '';
    if (text.length === 0) {
      this.log.warn({ threadId: input.threadId }, 'rork ai responder returned an empty completion');
      return null;
    }
    return text;
  }
}

/**
 * Thread messages → chat turns the gateway accepts for every provider:
 * SYSTEM notices (status changes) are app chrome, not conversation, so they
 * are dropped; leading responder messages are dropped (the first turn must be
 * the user's); consecutive same-role turns are merged.
 */
export function toChatHistory(
  messages: Array<{ source: MessageSource; body: string }>,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const out: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const m of messages) {
    const content = m.body.trim();
    if (!content) continue;
    const role = toRole(m.source);
    if (role === 'system') continue;
    if (out.length === 0 && role !== 'user') continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content = `${last.content}\n\n${content}`;
    else out.push({ role, content });
  }
  return out;
}

/** Provider error body → short, secret-free detail for logs. */
async function readErrorDetail(
  res: Response,
): Promise<{ message: string | null; code: string | null }> {
  try {
    const body = (await res.json()) as { error?: unknown; code?: unknown };
    const err = body.error;
    const message =
      typeof err === 'string'
        ? err
        : err &&
            typeof err === 'object' &&
            typeof (err as { message?: unknown }).message === 'string'
          ? (err as { message: string }).message
          : null;
    return {
      message: message ? message.slice(0, 300) : null,
      code: typeof body.code === 'string' ? body.code : null,
    };
  } catch {
    return { message: null, code: null };
  }
}
