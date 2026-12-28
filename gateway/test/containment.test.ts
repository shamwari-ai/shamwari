// One part failing must not take the chat with it. Each case breaks one thing the gateway leans on, in the
// three ways a binding can break (it throws at once, it rejects, it never answers), and asks a question.
// What these fail on: a new dependency reached without a guard or a time limit, on the way to an answer or
// after it was given.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/types';

const AUTH = {
  apiKeyId: 'k1',
  ownerEntityId: 'e1',
  ownerPersonId: null,
  keyType: 'standard',
  tier: 'community',
  monthlyTokenCap: 100_000,
};
/** The same key, as Core answers. */
const KEY = {
  api_key_id: AUTH.apiKeyId,
  owner_entity_id: AUTH.ownerEntityId,
  owner_person_id: null,
  key_type: AUTH.keyType,
  tier: AUTH.tier,
  monthly_token_cap: AUTH.monthlyTokenCap,
};
const ANSWER = 'Section 48 protects the right to life.';

function sse(): Response {
  const line = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
  return new Response(
    line({ choices: [{ delta: { content: ANSWER }, finish_reason: null }] }) +
      line({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 3 } }) +
      'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
}

const realSetTimeout = globalThis.setTimeout;

const WAYS = {
  'throws at once': () => {
    throw new Error('broken');
  },
  rejects: () => Promise.reject(new Error('broken')),
  'never answers': () => new Promise<never>(() => {}),
} as const;
type Way = keyof typeof WAYS;

/** What each fault replaces, given a call that breaks. */
const PARTS: Record<string, (env: Record<string, unknown>, broken: () => unknown) => void> = {
  'the saved-key cache, on read': (env, broken) => {
    env.AUTH_CACHE = { ...(env.AUTH_CACHE as object), get: broken };
  },
  'the AI Gateway token': (env, broken) => {
    env.CF_AIG_TOKEN = { get: broken };
  },
  'the record queue': (env, broken) => {
    env.SINK = { send: broken, sendBatch: broken };
  },
  // Nothing saved, so the key service is asked and the verdict cannot be kept.
  'the saved-key cache, on write': (env, broken) => {
    env.AUTH_CACHE = { get: async () => null, put: broken, delete: async () => undefined };
  },
};

function makeEnv(): Record<string, unknown> {
  return {
    AI: {
      run: vi.fn(async (_m: string, input: { stream?: boolean }) =>
        input?.stream ? sse().body : { data: [Array.from({ length: 1024 }, () => 0.1)], response: ANSWER },
      ),
    },
    AUTH_CACHE: {
      get: async (k: string) => (k.startsWith('auth:') ? AUTH : null),
      put: async () => undefined,
      delete: async () => undefined,
    },
    SINK: { send: async () => undefined, sendBatch: async () => undefined },
    CORE_URL: 'https://core.example',
    SHAMWARI_CORE_TOKEN: 't',
    EMBEDDING_MODEL: '@cf/baai/bge-m3',
    GROUND_TOP_K: '6',
    AUTH_CACHE_TTL: '300',
    ECONOMY_MODEL: '@cf/zai-org/glm-5.3-flash',
    STANDARD_MODEL: '@cf/zai-org/glm-5.3',
    SURFACE: 'shamwari.ai',
    MIND_AVAILABLE: 'false',
    CF_ACCOUNT_ID: 'acct',
    CF_GATEWAY_ID: 'gw',
    CF_ROUTE_NAME: 'shamwari',
    CF_AIG_TOKEN: { get: async () => 'aig' },
  };
}

const ctx = { waitUntil: (p: Promise<unknown>) => void p.catch(() => {}) } as unknown as ExecutionContext;

const ask = (stream: boolean) =>
  new Request('https://gw.example/v1/chat/completions', {
    method: 'POST',
    // The web chat sends an Idempotency-Key with every question, so that store is on the way to every answer too.
    headers: { Authorization: 'Bearer sk_shamwari_test', 'Content-Type': 'application/json', 'Idempotency-Key': 'q1' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'What does section 48 say?' }], stream }),
  });

/** The whole reply, with the clock run forward so a part that never answers meets its time limit. */
async function reply(env: Record<string, unknown>, stream: boolean): Promise<{ status: number; text: string; ms: number }> {
  const from = Date.now();
  let done: { status: number; text: string; ms: number } | undefined;
  const work = Promise.resolve(worker.fetch(ask(stream), env as unknown as Env, ctx)).then(async (res) => {
    done = { status: res.status, text: await res.text(), ms: Date.now() - from };
  });
  for (let i = 0; i < 300 && !done; i++) {
    // Real work (hashing, streams) gets real time before the clock moves, so only waiting is counted.
    for (let j = 0; j < 4 && !done; j++) await new Promise((r) => realSetTimeout(r, 1));
    if (!done) await vi.advanceTimersByTimeAsync(100);
  }
  if (!done) throw new Error('no reply within 30 seconds');
  await work;
  return done;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/ground/search')) return Response.json({ chunks: [], hit: false, scope: 'platform' });
    if (u.includes('/auth/verify')) return Response.json(KEY);
    if (new URL(u).origin === 'https://core.example') return Response.json({ ok: true, total_tokens: 0 });
    const sent = JSON.parse(String(init?.body ?? '{}')) as { stream?: boolean };
    if (sent.stream) return sse();
    return Response.json({
      choices: [{ message: { content: ANSWER }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 9 },
    });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('one part failing leaves the answer standing', () => {
  for (const [part, breakIt] of Object.entries(PARTS)) {
    for (const way of Object.keys(WAYS) as Way[]) {
      for (const stream of [false, true]) {
        it(`${part} ${way} (${stream ? 'streamed' : 'whole'})`, async () => {
          const env = makeEnv();
          breakIt(env, WAYS[way]);
          const r = await reply(env, stream);
          expect(r.status, r.text).toBe(200);
          expect(r.text).toContain(ANSWER);
          expect(r.text).not.toContain('server_error');
          if (stream) expect(r.text.trimEnd().endsWith('data: [DONE]')).toBe(true);
          // Waiting on a broken part costs a moment, not the chat.
          expect(r.ms).toBeLessThan(5_000);
        });
      }
    }
  }

  it('the metrics store throws', async () => {
    const env = makeEnv();
    env.METRICS = { writeDataPoint: WAYS['throws at once'] };
    expect((await reply(env, false)).status).toBe(200);
  });
});

describe('a broken cache never lets a key in', () => {
  for (const way of Object.keys(WAYS) as Way[]) {
    it(`refuses a key the key service refuses, when the cache ${way}`, async () => {
      const env = makeEnv();
      env.AUTH_CACHE = { get: WAYS[way], put: WAYS[way], delete: async () => undefined };
      vi.stubGlobal('fetch', async () => Response.json({ detail: { error: 'invalid_key' } }, { status: 401 }));
      const r = await reply(env, false);
      expect(r.status).toBe(401);
      expect(r.text).not.toContain(ANSWER);
    });
  }
});
