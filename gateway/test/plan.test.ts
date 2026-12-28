import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planOf, RECHECK_MS, resetPlans } from '../src/plan';
import type { AuthContext, Env } from '../src/types';

const person = (id: string) => ({ ownerEntityId: id }) as AuthContext;

describe('reading a person\'s plan', () => {
  let asked: Request[];
  let answer: () => Response | Promise<Response>;
  let env: Env;
  beforeEach(() => {
    resetPlans();
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 28) });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    asked = [];
    answer = () => Response.json({ plan: 'plus' });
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

  it('asks with the person\'s own sign-in, and with no key', async () => {
    expect(await planOf(env, person('a'), 'their-sign-in')).toBe('plus');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.method).toBe('GET');
    expect(new URL(asked[0]!.url).pathname).toBe('/v1/events/me/plan');
    expect([...asked[0]!.headers]).toEqual([['authorization', 'Bearer their-sign-in']]);
  });

  it('keeps each person\'s answer apart, for ten minutes', async () => {
    await planOf(env, person('a'), 't');
    answer = () => Response.json({ plan: 'free' });
    expect(await planOf(env, person('b'), 't')).toBe('free');
    expect(await planOf(env, person('a'), 't')).toBe('plus');
    expect(asked).toHaveLength(2);
    vi.advanceTimersByTime(10 * 60_000);
    expect(await planOf(env, person('a'), 't')).toBe('free');
  });

  it('reads again sooner when asked for a recent answer', async () => {
    answer = () => Response.json({ plan: 'free' });
    await planOf(env, person('a'), 't');
    answer = () => Response.json({ plan: 'pro' });
    expect(await planOf(env, person('a'), 't', RECHECK_MS)).toBe('free');
    vi.advanceTimersByTime(RECHECK_MS);
    expect(await planOf(env, person('a'), 't', RECHECK_MS)).toBe('pro');
  });

  it.each([
    ['a refusal', () => new Response('no', { status: 401 })],
    ['an outage', () => new Response('no', { status: 503 })],
    ['nothing answering', () => Promise.reject(new Error('down'))],
    ['an answer that is not JSON', () => new Response('<html>')],
    ['a plan with no amounts here', () => Response.json({ plan: 'custom' })],
    ['a name every object has', () => Response.json({ plan: 'constructor' })],
    ['null', () => Response.json(null)],
  ])('says it does not know, never Free, on %s', async (_, a) => {
    answer = a;
    expect(await planOf(env, person('a'), 't')).toBeNull();
    // Not asked on every question, and believed again once it answers.
    answer = () => Response.json({ plan: 'pro' });
    expect(await planOf(env, person('a'), 't')).toBeNull();
    expect(asked).toHaveLength(1);
    vi.advanceTimersByTime(60_000);
    expect(await planOf(env, person('a'), 't')).toBe('pro');
  });

  it('asks nobody without a sign-in or the binding', async () => {
    expect(await planOf(env, person('a'), undefined)).toBeNull();
    expect(await planOf({} as Env, person('a'), 't')).toBeNull();
    expect(asked).toHaveLength(0);
  });
});
