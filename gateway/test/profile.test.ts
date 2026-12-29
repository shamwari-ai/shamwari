import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { preflight, withCors } from '../src/cors';
import { missingFromProfile } from '../src/profile';
import type { Env } from '../src/types';

describe('what a profile still lacks', () => {
  let asked: Request[];
  let answer: () => Response | Promise<Response>;
  let env: Env;
  let warned: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    asked = [];
    answer = () => Response.json({ missing: ['family_name', 'birthdate'], given_name: 'Ada' });
    const fetch = async (url: string, init: RequestInit) => {
      asked.push(new Request(url, init));
      return answer();
    };
    env = { SERVERS_API: { fetch } } as unknown as Env;
  });
  afterEach(() => vi.restoreAllMocks());
  const read = async (signIn: string | undefined = 'their-sign-in') => {
    const res = await missingFromProfile(env, signIn);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    return [res.status, await res.json()];
  };

  it('asks with the person\'s own sign-in and no key, and passes on the names of the fields alone', async () => {
    expect(await read()).toEqual([200, { missing: ['family_name', 'birthdate'] }]);
    expect(new URL(asked[0]!.url).pathname).toBe('/v1/identity/person/me/profile/missing');
    expect(asked[0]!.method).toBe('GET');
    expect([...asked[0]!.headers]).toEqual([['authorization', 'Bearer their-sign-in']]);
  });

  it('says so when nothing is missing', async () => {
    answer = () => Response.json({ missing: [] });
    expect(await read()).toEqual([200, { missing: [] }]);
  });

  it('has nothing for somebody the Servers API does not answer for, or without a person\'s sign-in', async () => {
    answer = () => new Response('who they are', { status: 404 });
    expect(await read()).toEqual([404, { error: 'not_available' }]);
    asked = [];
    expect((await missingFromProfile(env, undefined)).status).toBe(404);
    expect(asked).toHaveLength(0);
    delete (env as { SERVERS_API?: unknown }).SERVERS_API;
    expect((await read())[0]).toBe(404);
  });

  it.each([
    ['a refusal', () => new Response('Ada', { status: 401 })],
    ['an outage', () => new Response('Ada', { status: 503 })],
    ['nothing answering', () => Promise.reject(new Error('Ada'))],
    ['an answer that is not JSON', () => new Response('<html>')],
    ['no list', () => Response.json({ missing: 'username' })],
    ['a value where a name belongs', () => Response.json({ missing: ['Ada Moyo'] })],
  ])('answers 503 and logs nothing about the person on %s', async (_, reply) => {
    answer = reply;
    expect(await read()).toEqual([503, { error: 'profile_unavailable' }]);
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/Ada|their-sign-in/);
  });

  it('answers the app\'s browser, and asks for a sign-in first', async () => {
    const req = (method: string, headers = {}) =>
      new Request('https://gw.example/v1/profile/missing', { method, headers: { Origin: 'https://shamwari.ai', ...headers } });
    const pre = preflight(req('OPTIONS', { 'Access-Control-Request-Method': 'GET' }), {});
    expect(pre?.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS');
    expect(withCors(req('GET'), {}, new Response()).headers.get('Access-Control-Allow-Origin')).toBe('https://shamwari.ai');
    const res = await worker.fetch(req('GET'), env, { waitUntil: () => {} } as unknown as ExecutionContext);
    expect(res.status).toBe(401);
    expect(asked).toHaveLength(0);
  });
});
