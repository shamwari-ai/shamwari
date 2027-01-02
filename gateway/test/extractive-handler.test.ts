// The extractive rung through the real handler. The counts are the tests:
// an extractive answer must make no inference call, must never be stored as a
// conversation (rule 2: no teacher model, unknown mind_eligible terms), and the
// scope gate must run before any of it (rule 1).
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import worker from '../src/index';
import { refusedFields } from './store-rules';
import type { Env, GroundChunk, SinkMessage } from '../src/types';

const CHUNK: GroundChunk = {
  content: 'Every person has the right to life.',
  heading: 'Section 48',
  title: 'Constitution of Zimbabwe',
  authority: 'Parliament of Zimbabwe',
  resource_type: 'legislation',
  source_url: 'https://example.invalid/constitution',
  effective_from: '2013-05-22',
  scope: 'platform',
};

const AUTH = {
  apiKeyId: 'k1',
  ownerEntityId: 'e1',
  ownerPersonId: null,
  keyType: 'standard',
  tier: 'community',
  monthlyTokenCap: 100_000,
};

interface Calls {
  embed: number;
  ground: number;
  inference: number;
  sink: SinkMessage[];
}

function setup(
  opts: {
    chunks?: GroundChunk[];
    inferenceFails?: boolean;
    embedFails?: boolean;
    coreDown?: boolean;
    mind?: boolean;
    /** What the key is allowed to ask for; absent means the default (no personal). */
    scopes?: string[];
  } = {},
) {
  const calls: Calls = { embed: 0, ground: 0, inference: 0, sink: [] };
  const chunks = opts.chunks ?? [CHUNK];
  const env = {
    AI: {
      run: vi.fn(async () => {
        calls.embed += 1;
        if (opts.embedFails) throw new Error('workers ai down');
        if (opts.inferenceFails && calls.embed > 1) throw new Error('workers ai down');
        return { data: [Array.from({ length: 1024 }, () => 0.1)], response: 'generated' };
      }),
    },
    AUTH_CACHE: {
      get: async () => (opts.scopes ? { ...AUTH, scopes: opts.scopes } : AUTH),
      put: async () => {},
    },
    SINK: {
      send: async (m: SinkMessage) => void calls.sink.push(m),
      // A real queue refuses an empty batch, so the fake does too.
      sendBatch: async (ms: { body: SinkMessage }[]) => {
        if (ms.length === 0) throw new TypeError('sendBatch() requires at least one message');
        calls.sink.push(...ms.map((m) => m.body));
      },
    },
    CORE_URL: 'https://core.example',
    SHAMWARI_CORE_TOKEN: 't',
    EMBEDDING_MODEL: '@cf/baai/bge-m3',
    GROUND_TOP_K: '6',
    AUTH_CACHE_TTL: '300',
    ECONOMY_MODEL: '@cf/zai-org/glm-5.3-flash',
    STANDARD_MODEL: '@cf/zai-org/glm-5.3',
    SURFACE: 'shamwari.ai',
    MIND_AVAILABLE: opts.mind ? 'true' : 'false',
    CF_ACCOUNT_ID: 'acct',
    CF_GATEWAY_ID: 'gw',
    CF_ROUTE_NAME: 'shamwari',
    CF_AIG_TOKEN: { get: async () => 'aig' },
  } as unknown as Env;

  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/rollup')) return Response.json({ total_tokens: 0 });
    if (u.includes('/ground/search')) {
      calls.ground += 1;
      if (opts.coreDown) return new Response('down', { status: 503 });
      return Response.json({ chunks, hit: chunks.length > 0, scope: 'platform' });
    }
    calls.inference += 1;
    void init;
    return opts.inferenceFails
      ? new Response('down', { status: 503 })
      : Response.json({ choices: [{ message: { content: 'generated' } }], usage: {} });
  });
  return { env, calls };
}

const ctx = {
  waitUntil: (p: Promise<unknown>) => void p.catch(() => {}),
} as unknown as ExecutionContext;

function ask(body: Record<string, unknown>) {
  return new Request('https://gw.example/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer sk_shamwari_test', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'Do I have a right to life?' }],
      ...body,
    }),
  });
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('mode: extractive', () => {
  it('answers with the cited passage and makes no inference call', async () => {
    const { env, calls } = setup();
    const res = await worker.fetch(ask({ mode: 'extractive' }), env, ctx);
    const j = (await res.json()) as any;
    expect(res.status).toBe(200);
    expect(j.choices[0].message.content).toContain('Every person has the right to life.');
    expect(j.choices[0].message.content).toContain('Closest source: Constitution of Zimbabwe');
    expect(j.shamwari.inference_path).toBe('extractive');
    expect(j.shamwari.degraded).toBe(false);
    expect(j.shamwari.citations).toHaveLength(1);
    expect(j.usage.total_tokens).toBe(0);
    expect(calls.inference).toBe(0);
  });

  it('is metered, and is never stored as a conversation or marked trainable', async () => {
    const { env, calls } = setup();
    await worker.fetch(ask({ mode: 'extractive' }), env, ctx);
    await Promise.resolve();
    expect(calls.sink.map((m) => m.collection)).toEqual(['usageEvents']);
    expect(calls.sink.some((m) => m.collection === 'conversations')).toBe(false);
    expect(calls.sink[0]?.doc).toMatchObject({
      scope: 'platform',
      inferencePath: 'extractive',
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it('says plainly that it found nothing, and cites nothing, when Ground is empty', async () => {
    const { env } = setup({ chunks: [] });
    const j = (await (await worker.fetch(ask({ mode: 'extractive' }), env, ctx)).json()) as any;
    expect(j.shamwari.grounded).toBe(false);
    expect(j.shamwari.citations).toEqual([]);
    expect(j.choices[0].message.content).toMatch(/will not guess/);
  });

  // RULE 1. The scope gate runs in admit(), before the mode is read.
  it('still refuses personal scope for a cloud destination, before anything is called', async () => {
    const { env, calls } = setup();
    const res = await worker.fetch(ask({ mode: 'extractive', scope: 'personal' }), env, ctx);
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toBe('scope_requires_local_inference');
    expect(calls.embed + calls.ground + calls.inference).toBe(0);
  });

  it('rejects a mode it does not know instead of ignoring it', async () => {
    const { env, calls } = setup();
    const res = await worker.fetch(ask({ mode: 'turbo' }), env, ctx);
    expect(res.status).toBe(400);
    expect(calls.embed + calls.ground + calls.inference).toBe(0);
  });
});

describe('when every inference path fails', () => {
  it('answers from Ground, says it degraded, rather than failing', async () => {
    const { env } = setup({ inferenceFails: true });
    const res = await worker.fetch(ask({}), env, ctx);
    const j = (await res.json()) as any;
    expect(res.status).toBe(200);
    expect(j.shamwari.inference_path).toBe('extractive');
    expect(j.shamwari.degraded).toBe(true);
    expect(j.choices[0].message.content).toContain('Closest source: Constitution of Zimbabwe');
  });

  it('has nothing honest to say without a Ground hit, so the failure stands', async () => {
    const { env } = setup({ inferenceFails: true, chunks: [] });
    // The failure stands: no invented answer. It is a 503 the caller may retry,
    // with when, not a 500: nothing is wrong with the request.
    const res = await worker.fetch(ask({}), env, ctx);
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('15');
    const body = (await res.json()) as { error: string; retry: boolean; request_id: string; reasons: unknown[] };
    expect(body.error).toBe('inference_unavailable');
    expect(body.retry).toBe(true);
    // WHY travels with it, step by step, so the app can show it (an AI Gateway block once hid behind
    // a bare "unavailable" for days), with the request id that finds the logs.
    expect(body.request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.reasons).toEqual([
      { step: 'ai-gateway', status: 503, message: 'down' },
      { step: 'workers-ai', message: 'workers ai down' },
    ]);
  });
});

describe('a normal answer is unchanged', () => {
  it('still goes to inference and still stores the conversation', async () => {
    const { env, calls } = setup();
    const res = await worker.fetch(ask({}), env, ctx);
    const j = (await res.json()) as any;
    expect(j.shamwari.inference_path).toBe('gateway');
    expect(calls.inference).toBe(1);
    await Promise.resolve();
    expect(calls.sink.map((m) => m.collection).sort()).toEqual(['conversations', 'usageEvents']);
    // Every usage event carries the scope label, on every path.
    const usage = calls.sink.find((m) => m.collection === 'usageEvents')?.doc as any;
    expect(usage).toMatchObject({ scope: 'platform' });
    expect(refusedFields('usageEvents', usage)).toEqual([]);
    // The cost is an estimate from a versioned table; null when the model is unpriced.
    expect(usage.priceTableVersion).toBeTruthy();
    expect(usage).toHaveProperty('costUsdEstimate');
    expect(usage.costUsdEstimate === null || typeof usage.costUsdEstimate === 'number').toBe(true);
  });
});

describe('the web chat keeps no content on the server', () => {
  const pwa = (body: Record<string, unknown> = {}) => {
    const r = ask(body);
    r.headers.set('X-Shamwari-Channel', 'pwa');
    return r;
  };

  it('writes no conversation, but still writes the usage event', async () => {
    const { env, calls } = setup();
    const res = await worker.fetch(pwa(), env, ctx);
    expect(res.status).toBe(200);
    await Promise.resolve();
    expect(calls.sink.map((m) => m.collection)).toEqual(['usageEvents']);
    const usage = calls.sink[0]?.doc as any;
    expect(usage).toMatchObject({ scope: 'platform', inferencePath: 'gateway' });
    expect(typeof usage.requestId).toBe('string');
    expect(usage.inputTokens).toBeGreaterThanOrEqual(0);
    // Nothing that was typed or answered is in anything that was stored.
    const stored = JSON.stringify(calls.sink);
    expect(stored).not.toContain('Do I have a right to life?');
    expect(stored).not.toContain('generated');
  });

  it('keeps nothing of a question asked from the Mukoko app either', async () => {
    const { env, calls } = setup();
    const r = ask({});
    r.headers.set('X-Shamwari-Channel', 'Mukoko');
    expect((await worker.fetch(r, env, ctx)).status).toBe(200);
    await Promise.resolve();
    expect(calls.sink.map((m) => m.collection)).toEqual(['usageEvents']);
    expect(JSON.stringify(calls.sink)).not.toContain('Do I have a right to life?');
  });

  it('never asks the queue to send an empty batch', async () => {
    const { env } = setup();
    const sendBatch = vi.spyOn(env.SINK, 'sendBatch');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await worker.fetch(pwa(), env, ctx);
      // sendBatch is reached synchronously while the response is built, so no waiting on ticks.
      for (const [batch] of sendBatch.mock.calls) expect(batch).not.toHaveLength(0);
      expect(err.mock.calls.filter((c) => c[0] === 'sink enqueue failed')).toEqual([]);
    } finally {
      err.mockRestore();
      sendBatch.mockRestore();
    }
  });

  it('is matched by the channel name only, so SMS still behaves as before', async () => {
    const { env, calls } = setup();
    const r = ask({});
    r.headers.set('X-Shamwari-Channel', 'sms');
    await worker.fetch(r, env, ctx);
    await Promise.resolve();
    const conv = calls.sink.find((m) => m.collection === 'conversations')?.doc as any;
    expect(conv).toBeTruthy();
    expect(conv.trainingEligible).toBe(false);
  });

  it('leaves everyone else alone: a plain request still stores the conversation', async () => {
    const { env, calls } = setup();
    await worker.fetch(ask({}), env, ctx);
    await Promise.resolve();
    expect(calls.sink.map((m) => m.collection).sort()).toEqual(['conversations', 'usageEvents']);
  });

  it('rule 1 is unchanged: personal scope is still refused before anything is called', async () => {
    const { env, calls } = setup({ scopes: ['personal', 'community', 'platform'] });
    const res = await worker.fetch(pwa({ scope: 'personal' }), env, ctx);
    expect(res.status).toBe(409);
    expect(((await res.json()) as any).error).toBe('scope_requires_local_inference');
    expect(calls.embed + calls.ground + calls.inference).toBe(0);
    expect(calls.sink).toEqual([]);
  });
});

describe('what the review found', () => {
  it('still answers when the embedding model is down, by keyword search', async () => {
    const { env, calls } = setup({ embedFails: true });
    const res = await worker.fetch(ask({ mode: 'extractive' }), env, ctx);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).shamwari.grounded).toBe(true);
    expect(calls.ground).toBe(1);
  });

  it('does not tell a person the corpus lacks something when Core could not be asked', async () => {
    const { env } = setup({ coreDown: true });
    const res = await worker.fetch(ask({ mode: 'extractive' }), env, ctx);
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('30');
    expect(((await res.json()) as any).error).toBe('ground_unavailable');
  });

  it('the degraded answer is metered as degraded and is never stored as a conversation', async () => {
    const { env, calls } = setup({ inferenceFails: true });
    await worker.fetch(ask({}), env, ctx);
    await Promise.resolve();
    expect(calls.sink.map((m) => m.collection)).toEqual(['usageEvents']);
    expect(calls.sink[0]?.doc).toMatchObject({ inferencePath: 'extractive', degraded: true });
  });

  it('personal scope is refused on the degraded path as well, with nothing called', async () => {
    const { env, calls } = setup({ inferenceFails: true });
    const res = await worker.fetch(ask({ scope: 'personal' }), env, ctx);
    expect(res.status).toBe(409);
    expect(calls.embed + calls.ground + calls.inference).toBe(0);
  });

  it('does not make the mind endpoint start refusing a field it has always ignored', async () => {
    const { env } = setup({ mind: true, scopes: ['personal', 'community', 'platform'] });
    const req = new Request('https://gw.example/v1/ground/context', {
      method: 'POST',
      headers: { Authorization: 'Bearer sk_shamwari_test', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'ndiri kuda alert' }],
        scope: 'personal',
        mode: 'chat',
      }),
    });
    const calls = (env as unknown as { SINK: { send: (m: unknown) => void } }).SINK;
    const sent: any[] = [];
    calls.send = (m) => void sent.push(m);
    const res = await worker.fetch(req, env, ctx);
    expect(res.status).toBe(200);
    await Promise.resolve();
    expect(sent.find((m) => m.collection === 'usageEvents')?.doc).toMatchObject({
      scope: 'personal',
      inferencePath: 'mind',
    });
  });
});

describe('a key may only ask for the scopes it holds', () => {
  const mindAsk = (scope: string) =>
    new Request('https://gw.example/v1/ground/context', {
      method: 'POST',
      headers: { Authorization: 'Bearer sk_shamwari_test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'my payslip' }], scope }),
    });

  it('RULE 1: a key without personal cannot make a personal request, and nothing is called', async () => {
    const { env, calls } = setup({ mind: true }); // default scopes: community and platform
    const res = await worker.fetch(mindAsk('personal'), env, ctx);
    expect(res.status).toBe(403);
    expect(((await res.json()) as any).error).toBe('scope_not_permitted_for_key');
    expect(calls.embed).toBe(0);
    expect(calls.ground).toBe(0);
    expect(calls.inference).toBe(0);
    expect(calls.sink).toEqual([]);
  });

  it('a key that holds personal may use it on the retrieval-only endpoint', async () => {
    const { env, calls } = setup({ mind: true, scopes: ['personal', 'platform'] });
    const res = await worker.fetch(mindAsk('personal'), env, ctx);
    expect(res.status).toBe(200);
    expect(calls.inference).toBe(0);
  });

  it('holding personal never lets personal reach Cloud: chat still answers 409', async () => {
    const { env, calls } = setup({ scopes: ['personal', 'community', 'platform'] });
    const res = await worker.fetch(ask({ scope: 'personal' }), env, ctx);
    expect(res.status).toBe(409);
    expect(calls.embed + calls.ground + calls.inference).toBe(0);
  });

  it('a key that holds neither community nor platform is refused, whatever the client asks for', async () => {
    const { env, calls } = setup({ scopes: ['personal'] });
    const res = await worker.fetch(ask({ scope: 'community' }), env, ctx);
    expect(res.status).toBe(403);
    expect(calls.embed + calls.ground + calls.inference).toBe(0);
  });

  it('the default allows community and platform, so existing keys keep working', async () => {
    const { env } = setup();
    expect((await worker.fetch(ask({ scope: 'platform' }), env, ctx)).status).toBe(200);
  });
});

describe('Core down: the AI does not stop', () => {
  it('a general question is still answered by the model, ungrounded, and Core is tried once, not on every question', async () => {
    const { env, calls } = setup({ coreDown: true });
    for (let i = 0; i < 3; i++) {
      const res = await worker.fetch(ask({}), env, ctx);
      expect(res.status).toBe(200);
      const j = (await res.json()) as any;
      expect(j.choices[0].message.content).toBe('generated');
      expect(j.shamwari.grounded).toBe(false);
      expect(j.shamwari.citations).toHaveLength(0);
    }
    // The first question found Core down; the breaker skipped it for the next two.
    expect(calls.ground).toBe(1);
    expect(calls.inference).toBe(3);
  });

  it('RULE 1 holds with the breaker open: a question that needs the person\'s own information gets no model, only a 503', async () => {
    const { env, calls } = setup({ coreDown: true });
    await worker.fetch(ask({}), env, ctx); // opens the breaker
    const before = calls.inference;
    const res = await worker.fetch(ask({ own_information: true }), env, ctx);
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error).toBe('ground_unavailable');
    expect(calls.inference).toBe(before);
  });
});
