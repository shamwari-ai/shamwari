import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  boundMessages,
  capEmbeddingText,
  MAX_EMBEDDING_CHARS,
  MAX_HISTORY_CHARS,
  MAX_MESSAGE_CHARS,
  MAX_MESSAGES,
} from '../src/limits';
import { ground } from '../src/ground';
import worker from '../src/index';
import type { Env, Message } from '../src/types';

const user = (content: string): Message => ({ role: 'user', content });
const assistant = (content: string): Message => ({ role: 'assistant', content });

describe('boundMessages', () => {
  it('refuses an empty list', () => {
    expect(boundMessages([])).toEqual({ ok: false, error: 'messages_required' });
    expect(boundMessages(undefined)).toEqual({ ok: false, error: 'messages_required' });
  });

  it('keeps a short thread unchanged', () => {
    const messages = [user('hello'), assistant('hi'), user('VAT rate?')];
    expect(boundMessages(messages)).toEqual({ ok: true, messages });
  });

  it('drops oldest turns first and always keeps the latest user turn', () => {
    const messages: Message[] = [];
    for (let i = 0; i < 20; i++) {
      messages.push(user(`q${i}`), assistant(`a${i}`));
    }
    messages.push(user('latest question'));
    const out = boundMessages(messages);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.messages.length).toBeLessThanOrEqual(MAX_MESSAGES);
    expect(out.messages[out.messages.length - 1]).toEqual(user('latest question'));
    expect(out.messages.some((m) => m.content === 'q0')).toBe(false);
  });

  it('preserves a leading system prompt while trimming history', () => {
    const messages: Message[] = [{ role: 'system', content: 'stay brief' }];
    for (let i = 0; i < 20; i++) messages.push(user(`q${i}`), assistant(`a${i}`));
    messages.push(user('latest'));
    const out = boundMessages(messages);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.messages[0]).toEqual({ role: 'system', content: 'stay brief' });
    expect(out.messages[out.messages.length - 1]).toEqual(user('latest'));
  });

  it('trims by character budget as well as count', () => {
    const bulky = 'x'.repeat(3_000);
    const messages: Message[] = [];
    for (let i = 0; i < 12; i++) messages.push(user(bulky), assistant(bulky));
    messages.push(user('latest'));
    const out = boundMessages(messages);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const chars = out.messages.reduce((n, m) => n + m.content.length, 0);
    expect(chars).toBeLessThanOrEqual(MAX_HISTORY_CHARS);
    expect(out.messages[out.messages.length - 1]?.content).toBe('latest');
  });

  it('refuses a latest user turn that is itself too large', () => {
    const out = boundMessages([user('ok'), assistant('fine'), user('y'.repeat(MAX_MESSAGE_CHARS + 1))]);
    expect(out).toEqual({ ok: false, error: 'message_too_large', max: MAX_MESSAGE_CHARS });
  });
});

describe('embedding input cap', () => {
  it('slices text past MAX_EMBEDDING_CHARS', () => {
    expect(capEmbeddingText('short')).toBe('short');
    const long = 'z'.repeat(MAX_EMBEDDING_CHARS + 50);
    expect(capEmbeddingText(long)).toHaveLength(MAX_EMBEDDING_CHARS);
  });

  it('sends the capped question to the embedding model', async () => {
    const run = vi.fn(async () => ({ data: [Array.from({ length: 8 }, () => 0.1)] }));
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { scope: string };
      return Response.json({ chunks: [], hit: false, scope: body.scope });
    });
    const env = {
      AI: { run },
      EMBEDDING_MODEL: '@cf/baai/bge-m3',
      GROUND_TOP_K: '6',
      CORE_URL: 'https://core.example',
      SHAMWARI_CORE_TOKEN: 't',
    } as unknown as Env;
    const q = 'n'.repeat(MAX_EMBEDDING_CHARS + 80);
    await ground(
      env,
      [{ role: 'user', content: q }],
      'e1',
      { scope: 'platform', destination: 'cloud', grants: ['platform'], withoutOwnInformation: false },
      'en',
    );
    expect(run).toHaveBeenCalled();
    const sent = (run.mock.calls[0] as unknown as [string, { text: string[] }])[1];
    expect(sent.text[0]).toHaveLength(MAX_EMBEDDING_CHARS);
    vi.unstubAllGlobals();
  });
});

describe('chat endpoint payload bounds', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const AUTH = {
    apiKeyId: 'k1',
    ownerEntityId: 'e1',
    ownerPersonId: null,
    keyType: 'standard',
    tier: 'community',
    monthlyTokenCap: 100_000,
  };

  function handlerEnv() {
    return {
      AI: { run: vi.fn(async () => ({ data: [Array.from({ length: 8 }, () => 0.1)], response: 'ok' })) },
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
    } as unknown as Env;
  }

  const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;

  it('returns 413 when the latest user turn is too large, and does not call a provider', async () => {
    const env = handlerEnv();
    const fetch = vi.fn(async () => Response.json({ total_tokens: 0 }));
    vi.stubGlobal('fetch', fetch);
    const res = await worker.fetch(
      new Request('https://gw.example/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer sk_shamwari_test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'y'.repeat(MAX_MESSAGE_CHARS + 1) }] }),
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toBe('message_too_large');
    expect(env.AI.run).not.toHaveBeenCalled();
  });
});
