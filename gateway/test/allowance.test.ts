// A signed-in person's allowance: seven hours, a week and a month, per plan. What these fail on:
// a window that never ends or ends on the wrong day, a limit that is counted but not enforced, a
// person counted together with another, an answer counted twice or not at all when it is stopped,
// anything but counts being stored, and a counter outage stopping people from asking.
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { JWK } from 'jose';
import worker, { PersonUsage } from '../src/index';
import {
  add,
  calendarStart,
  current,
  estimateTokens,
  exceeded,
  report,
  retryAfterSeconds,
  windowEnd,
  type UsageStorage,
} from '../src/allowance';
import limits from '../usage-limits.json';
import { DEVICE_CHARS, SUMMARY_REQUEST } from '../src/memory';
import { planOf } from '../src/plan';
import { resetJwksCache } from '../src/workos';
import type { Env, SinkMessage } from '../src/types';

vi.mock('../src/plan', () => ({ planOf: vi.fn(), RECHECK_MS: 15_000 }));

const at = (iso: string) => Date.parse(iso);

describe('windows', () => {
  it('turn over at midnight in Harare: weeks on Monday, months on the 1st', () => {
    // Thursday 31 December 2026, 23:30 in Harare.
    const nye = at('2026-12-31T21:30:00Z');
    expect(new Date(calendarStart('week', nye)).toISOString()).toBe('2026-12-27T22:00:00.000Z'); // Monday 28th
    expect(new Date(calendarStart('month', nye)).toISOString()).toBe('2026-11-30T22:00:00.000Z');
    expect(new Date(windowEnd('month', calendarStart('month', nye))).toISOString()).toBe('2026-12-31T22:00:00.000Z');
    // Half an hour later it is January, and still the same week.
    const jan = at('2026-12-31T22:00:00Z');
    expect(new Date(calendarStart('month', jan)).toISOString()).toBe('2026-12-31T22:00:00.000Z');
    expect(calendarStart('week', jan)).toBe(calendarStart('week', nye));
  });

  it('puts a Sunday in the week that began the Monday before', () => {
    expect(new Date(calendarStart('week', at('2027-01-03T12:00:00Z'))).toISOString()).toBe('2026-12-27T22:00:00.000Z');
  });

  it('opens the seven hours at the first use, not at each one', () => {
    const t0 = at('2026-12-28T08:00:00Z');
    const one = add(undefined, t0, 'm', 100);
    const two = add(one, t0 + 6 * 3_600_000, 'm', 50);
    expect(two.seven_hours).toEqual({ start: t0, tokens: 150 });
    const after = add(two, t0 + 7 * 3_600_000, 'm', 5);
    expect(after.seven_hours).toEqual({ start: t0 + 7 * 3_600_000, tokens: 5 });
    expect(after.week.tokens).toBe(155);
  });

  it('empties the month, and its models, when the month ends', () => {
    const s = add(undefined, at('2026-12-31T21:00:00Z'), 'm', 100);
    const next = current(s, at('2026-12-31T22:30:00Z'));
    expect(next.month.tokens).toBe(0);
    expect(next.models).toEqual({});
    expect(next.week.tokens).toBe(100);
  });

  it('counts answers by model, whatever the model is called', () => {
    let s = add(undefined, 0, 'constructor', 10);
    s = add(s, 1, 'constructor', 5);
    expect(s.models).toEqual({ constructor: { answers: 2, tokens: 15 } });
  });
});

describe('limits', () => {
  it('grow with the plan and with the window, and are the ecosystem plans only', () => {
    const { free, plus, pro } = limits.plans;
    expect(Object.keys(limits.plans)).toEqual(['free', 'plus', 'pro']);
    for (const p of [free, plus, pro]) {
      expect(p.seven_hours).toBeLessThan(p.week);
      expect(p.week).toBeLessThan(p.month);
    }
    for (const w of ['seven_hours', 'week', 'month'] as const) {
      expect(free[w]).toBeLessThan(plus[w]);
      expect(plus[w]).toBeLessThan(pro[w]);
    }
  });

  it('name the window that ends last when more than one is used up', () => {
    const now = at('2026-12-28T08:00:00Z');
    expect(exceeded(report(add(undefined, now, 'm', limits.plans.free.seven_hours - 1), 'free'))).toBeNull();
    expect(exceeded(report(add(undefined, now, 'm', limits.plans.free.seven_hours), 'free'))?.window).toBe('seven_hours');
    // The month ends (31 December) before the week does (3 January).
    expect(exceeded(report(add(undefined, now, 'm', limits.plans.free.month), 'free'))?.window).toBe('week');
  });

  it('never sends a Retry-After a client timer would overflow on', () => {
    expect(retryAfterSeconds('2026-12-31T00:00:00Z', at('2026-12-01T00:00:00Z'))).toBe(86_400);
    expect(retryAfterSeconds('2026-12-01T00:00:10Z', at('2026-12-01T00:00:00Z'))).toBe(10);
    expect(retryAfterSeconds('2026-11-30T00:00:00Z', at('2026-12-01T00:00:00Z'))).toBe(1);
  });

  it('estimates an answer the model gave no count for', () => {
    expect(estimateTokens([{ role: 'user', content: 'x'.repeat(40) }], 'y'.repeat(8))).toBe(12);
  });
});

function memory() {
  const kept = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage: UsageStorage = {
    get: async (k) => structuredClone(kept.get(k)),
    put: async (k, v) => void kept.set(k, structuredClone(v)),
    deleteAll: async () => kept.clear(),
    setAlarm: async (t) => void (alarm = t),
  };
  return { storage, kept, alarm: () => alarm };
}

describe('PersonUsage', () => {
  const post = (body: unknown) => new Request('https://person-usage/', { method: 'POST', body: JSON.stringify(body) });

  it('refuses a count that is not a positive whole number, and stores nothing for it', async () => {
    const m = memory();
    const o = new PersonUsage(m);
    for (const bad of [null, {}, { model: 'm', tokens: -5 }, { model: 'm', tokens: 1.5 }, { model: 'm', tokens: '9' }, { tokens: 5 }])
      expect((await o.fetch(post(bad))).status).toBe(400);
    expect(m.kept.size).toBe(0);
  });

  it('reading it writes nothing', async () => {
    const m = memory();
    expect((await new PersonUsage(m).fetch(new Request('https://person-usage/'))).status).toBe(200);
    expect(m.kept.size).toBe(0);
  });

  it('deletes itself after the month, if the person has not been back', async () => {
    const m = memory();
    const o = new PersonUsage(m);
    await o.fetch(post({ model: 'm', tokens: 5 }));
    expect(m.alarm()).toBeGreaterThan(windowEnd('month', calendarStart('month', Date.now())));
    await o.alarm();
    expect(m.kept.size).toBe(0);
  });
});

describe('through the gateway', () => {
  const CLIENT = 'client_test';
  const ISSUER = 'https://auth.example.test';
  let signing: CryptoKey;
  let jwk: JWK;
  beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    signing = pair.privateKey as CryptoKey;
    jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  });
  const token = (person: string) =>
    new SignJWT({ person_id: person, sid: 's1', client_id: CLIENT })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuedAt()
      .setExpirationTime('5m')
      .setIssuer(ISSUER)
      .setSubject('user_1')
      .sign(signing);

  let people: Map<string, { o: PersonUsage; m: ReturnType<typeof memory> }>;
  let modelCalls: number;
  let sentToModel: { messages: { role: string; content: string }[]; max_tokens: number; affinity: string | null }[];
  let coreCalls: string[];
  let upstream: () => Response;
  let pending: Promise<unknown>[];
  let sunk: SinkMessage[];
  let ctx: ExecutionContext;
  const settle = async () => {
    while (pending.length) await Promise.all(pending.splice(0));
  };

  const makeEnv = (over: Record<string, unknown> = {}) =>
    ({
      AI: { run: async () => ({ data: [Array.from({ length: 8 }, () => 0.1)] }) },
      AUTH_CACHE: { get: async () => null, put: async () => undefined, delete: async () => undefined },
      SINK: { send: async (m: SinkMessage) => void sunk.push(m), sendBatch: async () => undefined },
      PERSON_USAGE: {
        idFromName: (n: string) => n,
        get: (id: string) => {
          if (!people.has(id)) {
            const m = memory();
            people.set(id, { o: new PersonUsage(m), m });
          }
          return { fetch: (u: string, init?: RequestInit) => people.get(id)!.o.fetch(new Request(u, init)) };
        },
      },
      CORE_URL: 'https://core.example',
      SHAMWARI_CORE_TOKEN: 't',
      EMBEDDING_MODEL: 'e',
      GROUND_TOP_K: '6',
      AUTH_CACHE_TTL: '60',
      ECONOMY_MODEL: '@cf/zai-org/glm-5.3',
      STANDARD_MODEL: '@cf/zai-org/glm-5.3',
      SURFACE: 'shamwari.ai',
      MIND_AVAILABLE: 'false',
      CF_ACCOUNT_ID: 'a',
      CF_GATEWAY_ID: 'g',
      CF_ROUTE_NAME: 'shamwari',
      CF_AIG_TOKEN: { get: async () => 'x' },
      WORKOS_CLIENT_ID: CLIENT,
      WORKOS_ISSUER: ISSUER,
      WORKOS_JWKS_URL: 'https://jwks.example/keys',
      WORKOS_MONTHLY_TOKEN_CAP: '1000',
      ...over,
    }) as unknown as Env;

  const answer = (prompt: number, completion: number, headers: Record<string, string> = {}) => () =>
    Response.json(
      { choices: [{ message: { content: 'An answer.' }, finish_reason: 'stop' }], usage: { prompt_tokens: prompt, completion_tokens: completion } },
      { headers },
    );

  beforeEach(() => {
    resetJwksCache();
    vi.mocked(planOf).mockResolvedValue('free');
    people = new Map();
    modelCalls = 0;
    sentToModel = [];
    coreCalls = [];
    pending = [];
    sunk = [];
    upstream = answer(3_000, 1_000);
    ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const u = String(input instanceof Request ? input.url : input);
      const { hostname } = new URL(u);
      if (hostname === 'jwks.example') return Response.json({ keys: [jwk] });
      if (hostname === 'gateway.ai.cloudflare.com') {
        modelCalls++;
        const sent = JSON.parse(String(init?.body)) as Omit<(typeof sentToModel)[number], 'affinity'>;
        sentToModel.push({ ...sent, affinity: new Headers(init?.headers).get('x-session-affinity') });
        return upstream();
      }
      if (hostname === 'core.example') coreCalls.push(u);
      if (u.includes('/ground/search')) return Response.json({ chunks: [], hit: false, scope: 'platform' });
      return Response.json({ total_tokens: 0 });
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const ask = async (env: Env, person: string, extra: Record<string, unknown> = {}) =>
    worker.fetch(
      new Request('https://gw.example/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${await token(person)}`, 'Content-Type': 'application/json', 'X-Shamwari-Channel': 'pwa' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'When do I plant maize?' }], ...extra }),
      }),
      env,
      ctx,
    );
  const usage = async (env: Env, person: string, headers: Record<string, string> = {}) =>
    worker.fetch(
      new Request('https://gw.example/v1/usage', { headers: { Authorization: `Bearer ${await token(person)}`, ...headers } }),
      env,
      ctx,
    );
  interface Body {
    plan: string;
    windows: { window: string; used: number; limit: number; resets_at: string | null }[];
    models: { model: string; answers: number; tokens: number }[];
  }

  it('shows each person their own use, on the Free plan, and never asks Core for a total', async () => {
    const env = makeEnv();
    expect((await ask(env, 'person_a')).status).toBe(200);
    await settle();
    const a = (await (await usage(env, 'person_a')).json()) as Body;
    expect(a.plan).toBe('free');
    expect(a.windows.map((w) => [w.window, w.used, w.limit])).toEqual([
      ['seven_hours', 4_000, limits.plans.free.seven_hours],
      ['week', 4_000, limits.plans.free.week],
      ['month', 4_000, limits.plans.free.month],
    ]);
    expect(a.models).toEqual([{ model: '@cf/zai-org/glm-5.3', answers: 1, tokens: 4_000 }]);
    const b = (await (await usage(env, 'person_b')).json()) as Body;
    expect(b.windows.every((w) => w.used === 0)).toBe(true);
    expect(b.windows[0]?.resets_at).toBeNull();
    expect(coreCalls.filter((u) => u.includes('rollup'))).toEqual([]);
  });

  it('stops at the limit with the window and its end, before any model is called', async () => {
    const env = makeEnv();
    upstream = answer(limits.plans.free.seven_hours, 0);
    expect((await ask(env, 'person_a')).status).toBe(200);
    await settle();
    modelCalls = 0;
    const res = await ask(env, 'person_a');
    expect(res.status).toBe(429);
    const body = (await res.json()) as Record<string, string>;
    expect(body).toMatchObject({ error: 'quota_exceeded', plan: 'free', window: 'seven_hours' });
    expect(Date.parse(body.resets_at!)).toBeGreaterThan(Date.now());
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(6 * 3_600);
    expect(modelCalls).toBe(0);
    // Someone else is not stopped.
    expect((await ask(env, 'person_b')).status).toBe(200);
  });

  it('reads the plan again before stopping someone, who may have just moved to a bigger one', async () => {
    const env = makeEnv();
    upstream = answer(limits.plans.free.seven_hours, 0);
    await ask(env, 'person_a');
    await settle();
    vi.mocked(planOf).mockClear();
    vi.mocked(planOf).mockImplementation(async (_env, _auth, _signIn, atMost) => (atMost === undefined ? 'free' : 'plus'));
    expect((await ask(env, 'person_a')).status).toBe(200);
    // With the sign-in they asked with, and not only an id.
    expect(vi.mocked(planOf).mock.calls.every(([, auth, signIn]) => auth.ownerEntityId === 'person_a' && signIn!.split('.').length === 3)).toBe(true);
  });

  it('stops no one whose plan is not known, and does not call them Free', async () => {
    vi.mocked(planOf).mockResolvedValue(null);
    const env = makeEnv();
    upstream = answer(limits.plans.free.month * 2, 0);
    expect((await ask(env, 'person_a')).status).toBe(200);
    await settle();
    expect((await ask(env, 'person_a')).status).toBe(200);
    const a = (await (await usage(env, 'person_a')).json()) as Body;
    expect(a.plan).toBeNull();
    expect(a.windows[0]?.limit).toBe(limits.plans.free.seven_hours);
  });

  it('counts each limit once when it is reached, by plan and window and never by person', async () => {
    const points: AnalyticsEngineDataPoint[] = [];
    const env = makeEnv({ LIMITS: { writeDataPoint: (p: AnalyticsEngineDataPoint) => void points.push(p) } });
    vi.mocked(planOf).mockResolvedValue(null);
    upstream = answer(limits.plans.free.seven_hours, 0);
    for (let i = 0; i < 2; i++) {
      await ask(env, 'person_a');
      await settle();
    }
    expect(points).toEqual([{ indexes: ['seven_hours'], blobs: ['unknown', 'seven_hours'], doubles: [1] }]);
  });

  it('gives a paying member the amounts of their plan', async () => {
    vi.mocked(planOf).mockResolvedValue('pro');
    const env = makeEnv();
    upstream = answer(limits.plans.plus.seven_hours, 0);
    await ask(env, 'person_a');
    await settle();
    expect((await ask(env, 'person_a')).status).toBe(200);
    expect(((await (await usage(env, 'person_a')).json()) as Body).plan).toBe('pro');
  });

  it('stores counts and a model name, and nothing that was asked or answered or says who', async () => {
    const env = makeEnv();
    await ask(env, 'person_a');
    await settle();
    const text = JSON.stringify([...people.get('person_a')!.m.kept]);
    expect(text).not.toMatch(/maize|answer\.|person_a|user_1/i);
  });

  it('counts a streamed answer once, estimating when the model gives no count', async () => {
    const env = makeEnv();
    upstream = () =>
      new Response('data: {"choices":[{"delta":{"content":"Plant in November."}}]}\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    await (await ask(env, 'person_a', { stream: true })).text();
    await settle();
    const a = (await (await usage(env, 'person_a')).json()) as Body;
    expect(a.models[0]?.answers).toBe(1);
    expect(a.windows[0]?.used).toBeGreaterThan(0);
  });

  it('counts an answer the person stops part way, once', async () => {
    const env = makeEnv();
    const enc = new TextEncoder();
    let finish: () => void = () => undefined;
    upstream = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"Plant "}}]}\n\n'));
            finish = () => {
              try {
                c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"later"}}]}\n\n'));
                c.close();
              } catch {
                /* already cancelled */
              }
            };
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    const reader = (await ask(env, 'person_a', { stream: true })).body!.getReader();
    await reader.read();
    await reader.cancel();
    finish();
    await new Promise((r) => setTimeout(r, 10));
    await settle();
    const a = (await (await usage(env, 'person_a')).json()) as Body;
    expect(a.models[0]?.answers).toBe(1);
    expect(a.windows[0]?.used).toBeGreaterThan(0);
  });

  it('takes nothing for a cached answer', async () => {
    const env = makeEnv();
    upstream = answer(3_000, 1_000, { 'cf-aig-cache-status': 'HIT' });
    await ask(env, 'person_a');
    await settle();
    expect(((await (await usage(env, 'person_a')).json()) as Body).windows[0]?.used).toBe(0);
  });

  it('keeps answering when the counter is down, and says so on the usage endpoint', async () => {
    const env = makeEnv({
      PERSON_USAGE: { idFromName: (n: string) => n, get: () => ({ fetch: async () => { throw new Error('down'); } }) },
    });
    expect((await ask(env, 'person_a')).status).toBe(200);
    await settle();
    const res = await usage(env, 'person_a');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'usage_unavailable' });
  });

  it('can be read by the app origin and no other, and is never cached', async () => {
    const env = makeEnv();
    const res = await usage(env, 'person_a', { Origin: 'https://shamwari.ai' });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://shamwari.ai');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect((await usage(env, 'person_a', { Origin: 'https://evil.example' })).headers.get('Access-Control-Allow-Origin')).toBeNull();
    const pre = await worker.fetch(
      new Request('https://gw.example/v1/usage', {
        method: 'OPTIONS',
        headers: { Origin: 'https://shamwari.ai', 'Access-Control-Request-Method': 'GET' },
      }),
      env,
      ctx,
    );
    expect(pre.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS');
  });

  it('refuses a caller who is not signed in, and has nothing to show for an API key', async () => {
    const env = makeEnv();
    expect((await worker.fetch(new Request('https://gw.example/v1/usage'), env, ctx)).status).toBe(401);
    const keyed = makeEnv({
      AUTH_CACHE: {
        get: async () => ({ apiKeyId: 'k', ownerEntityId: 'e', ownerPersonId: null, keyType: 'standard', tier: 'community', monthlyTokenCap: 1 }),
        put: async () => undefined,
      },
    });
    const res = await worker.fetch(
      new Request('https://gw.example/v1/usage', { headers: { Authorization: 'Bearer sk_shamwari_test' } }),
      keyed,
      ctx,
    );
    expect(res.status).toBe(404);
  });

  it('passes the same sign-in on to ask what a profile lacks, and an API key gets nothing (src/profile.ts)', async () => {
    const signIns: (string | null)[] = [];
    const SERVERS_API = {
      fetch: async (_: string, init: RequestInit) => {
        signIns.push(new Headers(init.headers).get('authorization'));
        return Response.json({ missing: ['username'] });
      },
    };
    const get = (env: Env, credential: string) =>
      worker.fetch(new Request('https://gw.example/v1/profile/missing', { headers: { Authorization: `Bearer ${credential}` } }), env, ctx);
    const mine = await token('person_a');
    const res = await get(makeEnv({ SERVERS_API }), mine);
    expect([res.status, await res.json()]).toEqual([200, { missing: ['username'] }]);
    const AUTH_CACHE = {
      get: async () => ({ apiKeyId: 'k', ownerEntityId: 'e', ownerPersonId: null, keyType: 'standard', tier: 'community', monthlyTokenCap: 1 }),
      put: async () => undefined,
    };
    expect((await get(makeEnv({ SERVERS_API, AUTH_CACHE }), 'sk_shamwari_test')).status).toBe(404);
    expect(signIns).toEqual([`Bearer ${mine}`]);
  });

  describe('a chat longer than the short window', () => {
    const chat = Array.from({ length: 60 }, (_, i) => [
      { role: 'user', content: `Question ${i} about maize` },
      { role: 'assistant', content: `Answer ${i}` },
    ]).flat();
    const messages = [...chat, { role: 'user', content: 'And when do I weed it?' }];
    const personal = { role: 'user', content: 'My salary is 900 dollars, what tax do I pay?' };
    const memory = async (res: Response) => ((await res.json()) as { shamwari: { memory_chars?: number } }).shamwari.memory_chars;

    it.each(['plus', 'pro'] as const)('goes to the model whole on %s', async (plan) => {
      vi.mocked(planOf).mockResolvedValue(plan);
      const res = await ask(makeEnv(), 'person_a', { messages });
      expect(await memory(res)).toBe(DEVICE_CHARS);
      expect(sentToModel[0]!.messages.slice(1)).toEqual(messages);
      expect(sentToModel[0]!.affinity).toMatch(/^[0-9a-f]{32}$/);
    });

    it.each(['free', null] as const)('is cut to the last few messages on %s', async (plan) => {
      vi.mocked(planOf).mockResolvedValue(plan);
      const res = await ask(makeEnv(), 'person_a', { messages });
      expect(await memory(res)).toBe(0);
      expect(sentToModel[0]!.messages.length).toBeLessThanOrEqual(24 + 1);
      expect(sentToModel[0]!.messages.at(-1)).toEqual(messages.at(-1));
      expect(sentToModel[0]!.affinity).toBeNull();
    });

    it.each(['pro', 'free'] as const)('never sends an earlier personal question on %s (Rule 1)', async (plan) => {
      vi.mocked(planOf).mockResolvedValue(plan);
      const thread = [personal, { role: 'assistant', content: 'The cited passage.' }, ...chat.slice(0, 6), messages.at(-1)];
      expect((await ask(makeEnv(), 'person_a', { messages: thread })).status).toBe(200);
      const sent = JSON.stringify(sentToModel[0]);
      expect(sent).not.toContain('900 dollars');
      expect(sent).not.toContain('The cited passage.');
      expect(sent).toContain('Question 2 about maize');
    });

    it('counts what the provider had just seen at a fifth', async () => {
      vi.mocked(planOf).mockResolvedValue('plus');
      upstream = () =>
        Response.json({
          choices: [{ message: { content: 'An answer.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10_000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 9_000 } },
        });
      const env = makeEnv();
      await ask(env, 'person_a', { messages });
      await settle();
      expect(((await (await usage(env, 'person_a')).json()) as Body).windows[0]!.used).toBe(1_000 + 1_800 + 500);
    });

    it('is summarised when the device asks, with nothing looked up', async () => {
      vi.mocked(planOf).mockResolvedValue('pro');
      const res = await ask(makeEnv(), 'person_a', { messages: chat, summarise: true, reach: 'r2' });
      expect(res.status).toBe(200);
      expect(sentToModel[0]!.messages.slice(1)).toEqual([...chat, { role: 'user', content: SUMMARY_REQUEST }]);
      // Not held to the length of an answer on a small screen.
      expect(sentToModel[0]!.max_tokens).toBe(2048);
      expect(coreCalls.filter((u) => u.includes('/ground/'))).toEqual([]);
    });

    it('is not summarised on Free, or when its latest questions are personal', async () => {
      expect((await ask(makeEnv(), 'person_a', { messages: chat, summarise: true })).status).toBe(403);
      vi.mocked(planOf).mockResolvedValue('pro');
      expect((await ask(makeEnv(), 'person_a', { messages: [...chat, personal], summarise: true })).status).toBe(403);
      expect((await ask(makeEnv(), 'person_a', { messages: chat, summarise: 'yes' })).status).toBe(400);
      expect(modelCalls).toBe(0);
    });
  });
});
