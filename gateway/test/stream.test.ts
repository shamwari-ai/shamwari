// stream: true on /v1/chat/completions. Non-streaming JSON is unchanged; SSE
// is framed as data events ending in [DONE]; a mid-stream failure is reported
// on the stream rather than as a JSON body the caller is no longer reading.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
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

const Q = 'What does section 48 of the Constitution say?';

function sseBody(parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const p of parts) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: p }, finish_reason: null }] })}\n\n`),
        );
      }
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 3 } })}\n\n`,
        ),
      );
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
}

function setup(opts: { sse?: boolean; fail?: boolean } = {}) {
  const store = new Map<string, string>();
  const env = {
    AI: {
      run: vi.fn(async (_m: string, input: { stream?: boolean }) => {
        if (opts.fail) throw new Error('workers ai down');
        if (input?.stream) return sseBody(['fallback']);
        return { data: [Array.from({ length: 1024 }, () => 0.1)], response: 'fallback' };
      }),
    },
    AUTH_CACHE: {
      get: async (k: string) => (k.startsWith('auth:') ? AUTH : JSON.parse(store.get(k) ?? 'null')),
      put: async (k: string, v: string) => void (!k.startsWith('auth:') && store.set(k, v)),
      delete: async (k: string) => void store.delete(k),
    },
    SINK: {
      send: async (_m: SinkMessage) => undefined,
      sendBatch: async (_ms: { body: SinkMessage }[]) => undefined,
    },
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
  } as unknown as Env;

  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/rollup')) return Response.json({ total_tokens: 0 });
    if (u.includes('/usage') || u.includes('/meter')) return Response.json({ ok: true });
    if (u.includes('/ground/search')) {
      return Response.json({ chunks: [CHUNK], hit: true, scope: 'platform' });
    }
    if (opts.fail) return new Response('down', { status: 503 });
    const sent = JSON.parse(String(init?.body ?? '{}')) as { stream?: boolean };
    if (opts.sse && sent.stream) {
      return new Response(sseBody(['Section 48 ', 'protects life.']), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    return Response.json({
      choices: [{ message: { content: 'Section 48 protects the right to life.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 9 },
    });
  });
  return env;
}

const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p.catch(() => {})) } as unknown as ExecutionContext;
const settle = () => Promise.all(pending.splice(0));

const chat = (extra: Record<string, unknown> = {}) =>
  new Request('https://gw.example/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer sk_shamwari_test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: Q }], ...extra }),
  });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('chat completions streaming', () => {
  it('omitting stream, or sending false, is still a JSON completion', async () => {
    const env = setup();
    for (const extra of [{}, { stream: false }]) {
      const res = await worker.fetch(chat(extra), env, ctx);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('application/json');
      const j = (await res.json()) as { choices: { message: { content: string } }[] };
      expect(j.choices[0]?.message.content).toContain('Section 48');
    }
  });

  it('stream true is text/event-stream with data chunks and [DONE]', async () => {
    const env = setup({ sse: true });
    const res = await worker.fetch(chat({ stream: true }), env, ctx);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type') ?? '').toContain('text/event-stream');
    const body = await res.text();
    await settle();
    expect(body).toMatch(/^data: /);
    expect(body).toContain('"content":"Section 48 "');
    expect(body).toContain('"content":"protects life."');
    expect(body).toContain('"shamwari"');
    expect(body.trimEnd().endsWith('data: [DONE]')).toBe(true);
  });

  it('an upstream that answers JSON to a stream request is still framed as SSE', async () => {
    const env = setup();
    const res = await worker.fetch(chat({ stream: true }), env, ctx);
    const body = await res.text();
    await settle();
    expect(res.headers.get('Content-Type') ?? '').toContain('text/event-stream');
    expect(body).toContain('Section 48 protects the right to life.');
    expect(body).toContain('data: [DONE]');
  });

  it('asks AI Gateway to stream when the caller asked to stream', async () => {
    const env = setup({ sse: true });
    let sent: { stream?: boolean } = {};
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).includes('/compat/chat/completions')) sent = JSON.parse(String(init?.body ?? '{}'));
      return inner(url, init);
    });
    await (await worker.fetch(chat({ stream: true }), env, ctx)).text();
    expect(sent.stream).toBe(true);
  });

  it('does not send stream to AI Gateway when the caller did not ask', async () => {
    const env = setup();
    let sent: { stream?: boolean } = {};
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).includes('/compat/chat/completions')) sent = JSON.parse(String(init?.body ?? '{}'));
      return inner(url, init);
    });
    await worker.fetch(chat(), env, ctx);
    expect(sent.stream).toBeUndefined();
  });

  it('a non-boolean stream is a 400 and nothing is generated', async () => {
    const env = setup();
    const res = await worker.fetch(chat({ stream: 'yes' }), env, ctx);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_stream');
  });

  it('inference failure with no Ground stays a JSON 503 even when stream was asked', async () => {
    const env = setup({ fail: true });
    vi.stubGlobal('fetch', async (url: string) => {
      const u = String(url);
      if (u.includes('/rollup')) return Response.json({ total_tokens: 0 });
      if (u.includes('/ground/search')) return Response.json({ chunks: [], hit: false, scope: 'platform' });
      return new Response('down', { status: 503 });
    });
    const res = await worker.fetch(chat({ stream: true }), env, ctx);
    expect(res.status).toBe(503);
    expect(res.headers.get('Content-Type')).toBe('application/json');
    expect(((await res.json()) as { error: string }).error).toBe('inference_unavailable');
  });
});
