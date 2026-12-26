// AI Gateway fetch and Workers AI calls must not hang past the client budget.
// Streaming keeps the same open timeout, then lets a live SSE body finish.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GATEWAY_TIMEOUT_MS,
  infer,
  inferStream,
  viaGateway,
  viaWorkersAI,
  WORKERS_AI_TIMEOUT_MS,
} from '../src/gateway';
import type { RequestMetadata } from '../src/gateway';
import { targets } from '../src/router';
import type { Env, Message } from '../src/types';

const messages: Message[] = [{ role: 'user', content: 'What is the VAT rate?' }];
const meta: RequestMetadata = {
  tier: 'standard',
  scope: 'platform',
  ownerEntityId: 'e-1',
  surface: 'shamwari.ai',
  requestId: 'r-1',
};

function fakeEnv(run?: Env['AI']['run']) {
  return {
    AI: { run: run ?? vi.fn(async () => ({ response: 'fallback answer' })) },
    CF_ACCOUNT_ID: 'acct',
    CF_GATEWAY_ID: 'gw',
    CF_ROUTE_NAME: 'shamwari',
    CF_AIG_TOKEN: { get: async () => 'aig' },
    ECONOMY_MODEL: '@cf/zai-org/glm-5.3-flash',
    STANDARD_MODEL: '@cf/zai-org/glm-5.3',
  } as unknown as Env;
}

beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('AI Gateway fetch timeout', () => {
  it('passes an abort signal so a silent gateway is cut off', async () => {
    let seen: AbortSignal | undefined;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen = init.signal as AbortSignal;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'hello' } }] }), {
        headers: { 'Content-Type': 'application/json' },
      });
    });
    await infer(fakeEnv(), targets(fakeEnv()).standard, messages, meta);
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(GATEWAY_TIMEOUT_MS).toBeLessThanOrEqual(24_000);
    expect(GATEWAY_TIMEOUT_MS + WORKERS_AI_TIMEOUT_MS).toBeLessThan(45_000);
    expect(AbortSignal.timeout).toBeDefined();
  });

  it('falls back to Workers AI when the gateway accepts and never answers', async () => {
    // AbortSignal.timeout uses the real clock, so shorten it rather than fake timers.
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => real(25));
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            (init.signal as AbortSignal).addEventListener('abort', () => reject(init.signal!.reason));
          }),
      ),
    );
    const env = fakeEnv();
    const r = await infer(env, targets(env).standard, messages, meta);
    expect(r.path).toBe('workers-ai');
    expect(r.text).toBe('fallback answer');
  });

  it('viaGateway returns null on timeout so the next rung can run', async () => {
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => real(25));
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            (init.signal as AbortSignal).addEventListener('abort', () => reject(init.signal!.reason));
          }),
      ),
    );
    const env = fakeEnv();
    expect(await viaGateway(env, targets(env).standard, messages, meta)).toBeNull();
  });
});

describe('Workers AI timeout', () => {
  it('throws when the binding never answers, so extractive fallback can run', async () => {
    vi.useFakeTimers();
    const env = fakeEnv(vi.fn(() => new Promise(() => undefined)) as never);
    const pending = viaWorkersAI(env, targets(env).standard, messages, 'platform');
    const caught = pending.catch((e) => e);
    await vi.advanceTimersByTimeAsync(WORKERS_AI_TIMEOUT_MS + 10);
    expect(await caught).toBeInstanceOf(Error);
    expect(String(await caught)).toMatch(/timed out/);
  });
});

describe('streaming timeout does not break a live SSE body', () => {
  it('opens with an abort signal, then still delivers later tokens', async () => {
    const encoder = new TextEncoder();
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello' }, finish_reason: null }] })}\n\n`),
        );
      },
    });
    let seen: AbortSignal | undefined;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen = init.signal as AbortSignal;
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const env = fakeEnv();
    const live = await inferStream(env, targets(env).standard, messages, meta);
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(live.first).toBe('Hello');
    const chunks: string[] = [];
    const consumed = live.consume((t) => {
      if (t.text) chunks.push(t.text);
    });
    streamController!.enqueue(
      encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: ' world' }, finish_reason: 'stop' }] })}\n\n`),
    );
    streamController!.enqueue(encoder.encode('data: [DONE]\n\n'));
    streamController!.close();
    const out = await consumed;
    expect(chunks.join('')).toBe('Hello world');
    expect(out.text).toBe('Hello world');
    expect(seen!.aborted).toBe(false);
  });

  it('falls back to Workers AI when the streaming gateway never answers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            (init.signal as AbortSignal).addEventListener('abort', () => reject(init.signal!.reason));
          }),
      ),
    );
    const env = fakeEnv(
      vi.fn(async (_m: string, input: { stream?: boolean }) => {
        if (input?.stream) {
          const encoder = new TextEncoder();
          return new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: 'fallback' }, finish_reason: 'stop' }] })}\n\n`,
                ),
              );
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
            },
          });
        }
        return { response: 'fallback' };
      }) as never,
    );
    const pending = inferStream(env, targets(env).standard, messages, meta);
    await vi.advanceTimersByTimeAsync(GATEWAY_TIMEOUT_MS + 10);
    const live = await pending;
    expect(live.path).toBe('workers-ai');
    expect(live.first).toBe('fallback');
  });
});
