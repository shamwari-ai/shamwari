import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { resetReady } from '../src/ready';
import type { Env } from '../src/types';

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

describe('GET /ready', () => {
  let asked: Request[];
  let answer: () => Response | Promise<Response>;
  let env: Env;
  const get = () => worker.fetch(new Request('https://api.shamwari.ai/ready', { headers: { Authorization: 'Bearer someone' } }), env, ctx);
  beforeEach(() => {
    resetReady();
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 28) });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    asked = [];
    answer = () => Response.json({ status: 'ready' });
    const fetch = async (url: string, init: RequestInit) => {
      asked.push(new Request(url, init));
      return answer();
    };
    env = { SERVERS_API: { fetch } } as unknown as Env;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('says ready when the Servers API does, and passes no sign-in on', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ready' });
    expect(new URL(asked[0]!.url).pathname).toBe('/ready');
    expect([...asked[0]!.headers]).toEqual([]);
  });

  it.each([
    ['an outage', () => new Response('database x is down', { status: 503 })],
    ['a challenge page', () => new Response('<html>', { status: 200 })],
    ['another status', () => Response.json({ status: 'starting' })],
    ['an empty answer', () => Response.json(null)],
    ['nothing answering', () => Promise.reject(new Error('down'))],
  ])('says not ready, and not why, on %s', async (_, bad) => {
    answer = bad;
    const res = await get();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not_ready' });
  });

  it('says not ready when the binding is missing', async () => {
    env = {} as Env;
    expect((await get()).status).toBe(503);
  });

  it('asks again only after ten seconds', async () => {
    await get();
    answer = () => new Response('', { status: 503 });
    expect((await get()).status).toBe(200);
    expect(asked).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    expect((await get()).status).toBe(503);
  });
});
