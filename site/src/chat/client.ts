import type { Answer, AskError, ChatRequest, ChatResponse, Citation, FailureReason, Result, UsageLimit } from './types';

export interface ClientConfig {
  /** e.g. https://api.shamwari.ai — no trailing slash needed. */
  baseUrl: string;
  /** Read at call time, so signing in or out needs no new client. May renew an expired credential. */
  getKey: () => string | null | Promise<string | null>;
  /**
   * Called once when the gateway answers 401. Return true if a fresh credential is
   * now available: the ask is then repeated, once, under the same Idempotency-Key.
   * A second 401 is final. Never loops.
   */
  onUnauthorized?: () => Promise<boolean>;
  fetch?: typeof fetch;
  /** A slow network is not a broken one: 2G round trips are many seconds. */
  timeoutMs?: number;
}

export interface AskOptions {
  /**
   * Sent as `Idempotency-Key`. The offline queue reuses one id per message, so
   * a retry after a dropped connection is replayed by the gateway instead of
   * answered, and metered, twice.
   */
  idempotencyKey?: string;
  signal?: AbortSignal;
  /**
   * Called with the answer so far as SSE tokens arrive. Also called once
   * with the full text when the gateway answers in one JSON piece.
   */
  onProgress?: (textSoFar: string) => void;
}

const fail = (
  kind: AskError['kind'],
  status: number | null = null,
  extra: Partial<AskError> = {},
): Result<never> => ({
  ok: false,
  error: { kind, status, retryAfterSec: null, upgradeUrl: null, ...extra },
});

const asObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Only http(s) links leave the app: a `javascript:` URL in Ground must not become an href. */
export const safeUrl = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
};

export function parseCitations(v: unknown): Citation[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((c) => {
    const o = asObject(c);
    const title = str(o.title);
    if (!title) return [];
    return [
      {
        title,
        heading: str(o.heading),
        authority: str(o.authority) ?? '',
        effective_from: str(o.effective_from),
        url: safeUrl(o.url),
      },
    ];
  });
}

/** The project's repositories, and the skills added from GitHub, that the answer was written without; and whether it was written with such a skill. */
function unreadOf(repositories: unknown, skills: unknown): Pick<Answer, 'repositoriesUnread' | 'addedSkills'> {
  const names = [repositories, skills].flatMap((v) => {
    const { unread } = asObject(v);
    return Array.isArray(unread) ? unread.slice(0, 3).flatMap((r) => str(asObject(r).name ?? asObject(r).repository)?.slice(0, 140) ?? []) : [];
  });
  const { used } = asObject(skills);
  return { ...(names.length && { repositoriesUnread: names }), ...(Array.isArray(used) && used.length && { addedSkills: true as const }) };
}

/** Turn the gateway's JSON into an Answer, or null if it is not an answer at all. */
export function parseAnswer(body: unknown): Answer | null {
  const b = asObject(body) as Partial<ChatResponse>;
  const text = str(b.choices?.[0]?.message?.content);
  const meta = asObject(b.shamwari);
  if (!text || typeof b.id !== 'string') return null;
  const scope = meta.scope;
  if (scope !== 'personal' && scope !== 'community' && scope !== 'platform') return null;
  return {
    id: b.id,
    text,
    scope,
    language: str(meta.language),
    grounded: meta.grounded === true,
    truncated: meta.truncated === true,
    inferencePath: str(meta.inference_path) ?? 'gateway',
    degraded: meta.degraded === true,
    modelServed: str(meta.model_served),
    ...(str(meta.model_name) ? { modelName: str(meta.model_name)! } : {}),
    citations: parseCitations(meta.citations),
    ...(typeof meta.memory_chars === 'number' ? { memoryChars: meta.memory_chars } : {}),
    ...(meta.answered_without_own_information === true ? { withoutOwnInformation: true as const } : {}),
    ...unreadOf(meta.repositories, meta.added_skills),
  };
}

const REASONS_MAX = 5;
const REASON_CHARS = 200;

/**
 * The gateway's reasons for a failure (gateway/src/failure.ts). Cleaned there; bounded again here so a
 * misbehaving server cannot fill the screen. Anything that is not the expected shape is dropped.
 */
export function parseReasons(v: unknown): FailureReason[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, REASONS_MAX).flatMap((r) => {
    const o = asObject(r);
    const message = str(o.message);
    if (!message) return [];
    const code = typeof o.code === 'number' ? String(o.code) : str(o.code);
    return [
      {
        step: (str(o.step) ?? 'gateway').slice(0, 40),
        status: typeof o.status === 'number' && Number.isFinite(o.status) ? o.status : null,
        code: code ? code.slice(0, 40) : null,
        message: message.length > REASON_CHARS ? `${message.slice(0, REASON_CHARS - 1)}…` : message,
      },
    ];
  });
}

/** The used-up window a signed-in person's 429 names, or null when it is any other 429. */
function parseLimit(o: Record<string, unknown>): UsageLimit | null {
  const { window, resets_at: at } = o;
  if (window !== 'seven_hours' && window !== 'week' && window !== 'month') return null;
  return typeof at === 'string' && Number.isFinite(Date.parse(at)) ? { window, resetsAt: at } : null;
}

function classify(status: number, body: unknown, headers: Headers): Result<never> {
  const r = classifyKind(status, body, headers);
  if (r.ok) return r;
  const o = asObject(body);
  const reasons = parseReasons(o.reasons);
  const requestId = str(o.request_id);
  return reasons.length || requestId ? { ok: false, error: { ...r.error, reasons, requestId: requestId?.slice(0, 64) ?? null } } : r;
}

function classifyKind(status: number, body: unknown, headers: Headers): Result<never> {
  const o = asObject(body);
  const code = str(o.error);
  const retry = Number(headers.get('Retry-After'));
  const retryAfterSec = Number.isFinite(retry) && retry > 0 ? retry : null;

  // 409 is two different things: the Rule 1 refusal, and "I am still answering
  // that exact request". Only the first is the scope explanation.
  if (status === 409) {
    if (code === 'scope_requires_local_inference') return fail('scope_requires_local_inference', 409);
    return fail('busy', 409, { retryAfterSec });
  }
  if (status === 401) return fail('unauthorized', 401);
  if (status === 402) return fail('payment_required', 402, { upgradeUrl: safeUrl(o.upgrade) });
  if (status === 403 && code === 'not_provisioned') return fail('setting_up', 403);
  if (status === 403) return fail('forbidden_scope', 403);
  if (status === 429) {
    const limit = parseLimit(o);
    return fail('rate_limited', 429, { retryAfterSec, upgradeUrl: safeUrl(o.upgrade), ...(limit ? { limit } : {}) });
  }
  if (status === 400) return fail(code === 'model_not_available' ? 'model_unavailable' : 'bad_request', 400);
  if (status >= 500) return fail('unavailable', status, { retryAfterSec });
  return fail('unknown', status);
}

/** Split a growing SSE buffer into complete events. */
export function takeSseEvents(buf: string): { events: string[]; rest: string } {
  const normalised = buf.replace(/\r\n/g, '\n');
  const events: string[] = [];
  let rest = normalised;
  for (;;) {
    const i = rest.indexOf('\n\n');
    if (i < 0) break;
    events.push(rest.slice(0, i));
    rest = rest.slice(i + 2);
  }
  return { events, rest };
}

export function sseDataLines(event: string): string {
  return event
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => l.slice(5).replace(/^ /, ''))
    .join('\n');
}

/**
 * Read a chat-completions SSE body into one Answer. `onChunk` resets the idle
 * timeout so a live stream is not killed while tokens are still arriving.
 */
async function readChatStream(
  res: Response,
  opts: AskOptions,
  onChunk: () => void,
): Promise<Result<Answer>> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let id = '';
  let text = '';
  let finish = '';
  let complete = false;
  let shamwari: unknown = {};
  const onAbort = () => void reader.cancel().catch(() => undefined);
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    while (!complete) {
      const { value, done } = await reader.read();
      if (done) {
        buf += dec.decode();
        break;
      }
      onChunk();
      buf += dec.decode(value, { stream: true });
      const taken = takeSseEvents(buf);
      buf = taken.rest;
      for (const ev of taken.events) {
        const data = sseDataLines(ev);
        if (!data) continue;
        if (data === '[DONE]') {
          complete = true;
          break;
        }
        let chunk: {
          id?: string;
          choices?: { delta?: { content?: string }; finish_reason?: string | null }[];
          shamwari?: unknown;
          error?: unknown;
        };
        try {
          chunk = JSON.parse(data) as typeof chunk;
        } catch {
          continue;
        }
        if (chunk.error) return fail('unavailable', res.status);
        if (typeof chunk.id === 'string') id = chunk.id;
        const piece = chunk.choices?.[0]?.delta?.content;
        if (typeof piece === 'string' && piece) {
          text += piece;
          opts.onProgress?.(text);
        }
        if (chunk.choices?.[0]?.finish_reason) finish = chunk.choices[0].finish_reason ?? finish;
        if (chunk.shamwari) shamwari = chunk.shamwari;
      }
    }
    // EOF is not completion. Keep the question queued under its existing
    // idempotency key rather than persisting an unconfirmed partial answer.
    if (opts.signal?.aborted || !complete) return fail('offline');
    if (!finish) return fail('unavailable', res.status);
    const answer = parseAnswer({
      id,
      choices: [{ message: { role: 'assistant', content: text }, finish_reason: finish }],
      shamwari,
    });
    return answer ? { ok: true, value: answer } : fail('unknown', res.status);
  } catch {
    return fail('offline');
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      /* cancelled */
    }
  }
}

export function createClient(config: ClientConfig) {
  const base = config.baseUrl.replace(/\/+$/, '');
  const doFetch = config.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

  async function once(req: ChatRequest, opts: AskOptions): Promise<Result<Answer>> {
    const key = await config.getKey();
    if (!key) return fail('unauthorized');

    const timeout = new AbortController();
    let timer = setTimeout(() => timeout.abort(), config.timeoutMs ?? 45_000);
    const onAbort = () => timeout.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.signal?.aborted) timeout.abort(); // already stopped: the listener above would never fire

    try {
      const res = await doFetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        signal: timeout.signal,
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          // The gateway never keeps requests with this header as Mind training
          // material (gateway/src/index.ts). Nobody using the chat has been asked
          // whether their questions may train a model, so the answer is no until
          // the owner decides otherwise.
          'X-Shamwari-Channel': 'pwa',
          ...(opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}),
        },
        body: JSON.stringify({ reach: 'r2', stream: true, ...req }),
      });
      const ctype = res.headers.get('Content-Type') ?? '';
      if (res.ok && ctype.includes('text/event-stream') && res.body) {
        const streamed = await readChatStream(res, { ...opts, signal: timeout.signal }, () => {
          clearTimeout(timer);
          timer = setTimeout(() => timeout.abort(), config.timeoutMs ?? 45_000);
        });
        return streamed;
      }
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) return classify(res.status, body, res.headers);
      const answer = parseAnswer(body);
      if (answer) opts.onProgress?.(answer.text);
      return answer ? { ok: true, value: answer } : fail('unknown', res.status);
    } catch {
      // fetch rejects for no network, DNS, TLS, CORS and our own timeout. To
      // the person these are one thing: the answer did not arrive.
      return fail('offline');
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  async function ask(req: ChatRequest, opts: AskOptions = {}): Promise<Result<Answer>> {
    const first = await once(req, opts);
    if (first.ok) return first;
    const settingUp = first.error.kind === 'setting_up';
    if (!settingUp && (first.error.kind !== 'unauthorized' || first.error.status !== 401)) return first;
    // A 401 from the gateway (not a missing key), or a sign-in from before the account was ready: one silent renewal, one more try.
    if (!config.onUnauthorized) return first;
    if (!(await config.onUnauthorized())) {
      // The renewal did not produce a fresh credential (offline, a 5xx, a firewall). The gateway
      // did reject the old one, but nothing was repeated, so this is not the final 401 that ends
      // a session: report "no credential" and let the caller treat it as "did not arrive".
      return settingUp ? first : { ok: false, error: { ...first.error, status: null } };
    }
    return once(req, opts);
  }

  /** Fetch only on demand, with the same authenticated session as chat. Never infer availability from a model name. */
  async function models(signal: AbortSignal): Promise<Result<unknown>> {
    const once = async (): Promise<Result<unknown>> => {
      const key = await config.getKey();
      if (!key) return fail('unauthorized');
      const controller = new AbortController();
      const stop = () => controller.abort();
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      const timer = setTimeout(stop, config.timeoutMs ?? 45_000);
      try {
        const res = await doFetch(`${base}/v1/models`, {
          signal: controller.signal,
          cache: 'no-store',
          headers: { Authorization: `Bearer ${key}`, 'X-Shamwari-Channel': 'pwa' },
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) return classify(res.status, body, res.headers);
        return body === null ? fail('unknown', res.status) : { ok: true, value: body };
      } catch {
        return fail('offline');
      } finally {
        signal.removeEventListener('abort', stop);
        clearTimeout(timer);
      }
    };
    const first = await once();
    if (!first.ok && first.error.status === 401 && !signal.aborted && await config.onUnauthorized?.()) return once();
    return first;
  }

  return { ask, models };
}

export type Client = ReturnType<typeof createClient>;
