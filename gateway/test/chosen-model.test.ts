// A model a person chose by name (#486): it answers, or nothing does. These pin that the choice reaches the provider,
// that the last step tries the same model and never another, and that the answer and the count name it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { longWindow, LONG_WINDOW } from '../src/memory';
import { CHAT_MODELS } from '../src/router';
import type { Env, SinkMessage } from '../src/types';

const QWEN = '@cf/qwen/qwen3.8-27b';
const AUTH = { apiKeyId: 'k1', ownerEntityId: 'e1', ownerPersonId: null, keyType: 'standard', tier: 'community', monthlyTokenCap: 100_000 };

/** How Workers AI really streams (read live, 2026-12-28): empty lines first from Qwen, counts per chunk that end on zero, then the totals. */
const stream = (parts: string[]): ReadableStream<Uint8Array> => {
  const events: unknown[] = [
    ...parts.map((content) => ({ choices: [{ delta: { content }, finish_reason: null }], usage: { prompt_tokens: 0, completion_tokens: 1 } })),
    { choices: [], usage: { prompt_tokens: 0, completion_tokens: 0 } },
    { response: '', usage: { prompt_tokens: 86, completion_tokens: 392 } },
  ];
  return new Response(`${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`).body!;
};

function setup(gateway: 'ok' | 'down', binding: 'ok' | 'down' = 'ok') {
  const asked: { gateway: string[]; binding: string[] } = { gateway: [], binding: [] };
  const usage: Record<string, unknown>[] = [];
  const keep = (m: SinkMessage) => void (m.collection === 'usageEvents' && usage.push(m.doc as Record<string, unknown>));
  const env = {
    AI: {
      run: async (model: string, input: { stream?: boolean }) => {
        if (model.includes('bge')) return { data: [Array.from({ length: 1024 }, () => 0.1)] };
        asked.binding.push(model);
        if (binding === 'down') throw new Error('down');
        return input.stream ? stream(['\n\n', 'An ', 'answer.']) : { response: 'An answer.' };
      },
    },
    AUTH_CACHE: { get: async (k: string) => (k.startsWith('auth:') ? AUTH : null), put: async () => undefined, delete: async () => undefined },
    SINK: { send: async (m: SinkMessage) => keep(m), sendBatch: async (ms: { body: SinkMessage }[]) => ms.forEach((m) => keep(m.body)) },
    CORE_URL: 'https://core.example', SHAMWARI_CORE_TOKEN: 't', EMBEDDING_MODEL: '@cf/baai/bge-m3', GROUND_TOP_K: '6', AUTH_CACHE_TTL: '300',
    ECONOMY_MODEL: '@cf/zai-org/glm-5.3', STANDARD_MODEL: '@cf/zai-org/glm-5.3', SURFACE: 'shamwari.ai', MIND_AVAILABLE: 'false',
    CF_ACCOUNT_ID: 'acct', CF_GATEWAY_ID: 'gw', CF_ROUTE_NAME: 'shamwari', CF_AIG_TOKEN: { get: async () => 'aig' },
  } as unknown as Env;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/rollup')) return Response.json({ total_tokens: 0 });
    if (u.includes('/ground/search')) return Response.json({ chunks: [], hit: false, scope: 'platform' });
    if (!u.includes('/compat/chat/completions')) return Response.json({ ok: true });
    const sent = JSON.parse(String(init?.body)) as { model: string; stream?: boolean };
    asked.gateway.push(sent.model);
    if (gateway === 'down') return new Response('down', { status: 503 });
    return sent.stream
      ? new Response(stream(['\n\n', 'An ', 'answer.']), { headers: { 'Content-Type': 'text/event-stream' } })
      : Response.json({ choices: [{ message: { content: 'An answer.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 86, completion_tokens: 392 } });
  });
  return { env, asked, usage };
}

const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p.catch(() => undefined)) } as unknown as ExecutionContext;
const ask = (env: Env, extra: Record<string, unknown>) =>
  worker.fetch(
    new Request('https://gw.example/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer sk_shamwari_test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'What is a budget?' }], reach: 'r2', ...extra }),
    }),
    env,
    ctx,
  );
const lastChunk = (sse: string) =>
  sse.split('\n\n').filter((e) => e.startsWith('data: {')).map((e) => JSON.parse(e.slice(6))).find((c) => c.shamwari);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a model chosen by name', () => {
  it.each(CHAT_MODELS.map((m) => [m.name, m.id]))('%s is asked for itself, and the answer says so', async (name, id) => {
    const { env, asked } = setup('ok');
    const res = await ask(env, { model: id });
    expect(res.status).toBe(200);
    expect(asked).toEqual({ gateway: [`workers-ai/${id}`], binding: [] });
    expect(await res.json()).toMatchObject({ model: id, shamwari: { model_served: `workers-ai/${id}`, model_name: name, model_substituted: false } });
  });

  it('streams a model that opens with empty lines, and counts its real totals', async () => {
    const { env, asked, usage } = setup('ok');
    const body = await (await ask(env, { model: QWEN, stream: true })).text();
    await Promise.all(pending.splice(0));
    expect(asked).toEqual({ gateway: [`workers-ai/${QWEN}`], binding: [] });
    expect(body).toContain('"content":"An "');
    expect(lastChunk(body)).toMatchObject({ model: QWEN, usage: { total_tokens: 478 }, shamwari: { model_name: 'Qwen 3.8 27B' } });
    expect(usage[0]).toMatchObject({ model: QWEN, requestedModel: QWEN, inputTokens: 86, outputTokens: 392, licenseClass: 'restricted' });
  });

  it.each([false, true])('when AI Gateway is down the last step asks the same model (stream: %s)', async (wantStream) => {
    const { env, asked } = setup('down');
    const res = await ask(env, { model: QWEN, stream: wantStream });
    const text = await res.text();
    expect(asked.binding).toEqual([QWEN]);
    const meta = (wantStream ? lastChunk(text) : JSON.parse(text)).shamwari;
    expect(meta).toMatchObject({ model_served: `workers-ai/${QWEN}`, model_substituted: false, inference_path: 'workers-ai' });
  });

  it('when it cannot answer, no other model does', async () => {
    const { env, asked } = setup('down', 'down');
    expect((await ask(env, { model: QWEN })).status).toBe(503);
    expect([...asked.gateway, ...asked.binding].every((m) => m.endsWith(QWEN))).toBe(true);
  });

  it('refuses one that is not offered, or not on this reach, before anything is asked', async () => {
    const { env, asked } = setup('ok');
    for (const extra of [{ model: '@cf/retired/model' }, { model: QWEN, reach: 'r0' }]) {
      const res = await ask(env, extra);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'model_not_available' });
    }
    expect(asked).toEqual({ gateway: [], binding: [] });
  });

  it('no choice, an alias and a stranger to us still go to the route', async () => {
    const { env, asked } = setup('ok');
    for (const extra of [{}, { model: 'shamwari-standard' }, { model: 'gpt-4o' }]) expect((await ask(env, extra)).status).toBe(200);
    expect(asked.gateway).toEqual(['dynamic/shamwari', 'dynamic/shamwari', 'dynamic/shamwari']);
  });

  it('a chat is never longer than the chosen model can read', () => {
    for (const m of CHAT_MODELS) expect(longWindow(m.contextTokens).chars / 3).toBeLessThan(m.contextTokens);
    expect(longWindow()).toEqual(LONG_WINDOW);
    expect(longWindow(262_144).chars).toBeLessThan(LONG_WINDOW.chars);
  });
});
