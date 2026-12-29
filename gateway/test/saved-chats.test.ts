import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { preflight, withCors } from '../src/cors';
import { savedChats, savedChatsOn } from '../src/saved-chats';
import type { AuthContext, Env } from '../src/types';

const ID = '0198d2f0-6c1a-7b00-8000-0000000c0001';
const person = { ok: true, auth: { ownerEntityId: 'p-ada', keyType: 'workos' } as AuthContext } as const;
const exchange = (scope = 'platform') =>
  JSON.stringify({ after: 0, messages: [{ id: ID, role: 'user', text: 'q', scope }] });

describe('saved chats', () => {
  let asked: Request[];
  let answer: () => Response | Promise<Response>;
  let env: Env;
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    asked = [];
    answer = () => Response.json({ conversations: [] }, { headers: { 'Cache-Control': 'no-store' } });
    const fetch = async (url: string, init: RequestInit) => {
      asked.push(new Request(url, init));
      return answer();
    };
    env = { SAVED_CHATS: 'on', CHATS: { fetch } } as unknown as Env;
  });
  afterEach(() => vi.restoreAllMocks());

  const ask = (method: string, path: string, body?: string, who = person as typeof person, headers = {}) =>
    savedChats(
      new Request(`https://gw.example/v1/conversations${path}`, {
        method,
        body,
        headers: { Authorization: 'Bearer their-sign-in', 'x-shamwari-person': 'p-ben', ...headers },
      }),
      env,
      who,
    );

  it('passes on the sign-in, the address and the body, and nothing that names anyone', async () => {
    expect((await ask('GET', '?limit=50')).status).toBe(200);
    expect((await ask('POST', `/${ID}/messages`, exchange())).status).toBe(200);
    expect(asked.map((r) => r.url)).toEqual(['https://chats.internal/v1/conversations?limit=50', `https://chats.internal/v1/conversations/${ID}/messages`]);
    for (const r of asked) {
      expect(r.headers.get('authorization')).toBe('Bearer their-sign-in');
      expect(r.headers.get('x-shamwari-person')).toBeNull();
    }
    expect(await asked[1]!.text()).toBe(exchange());
  });

  it('is off until it is turned on, and can be on for some people first', async () => {
    const some = `sha256:${createHash('sha256').update('p-ada').digest('hex')}`;
    expect(await savedChatsOn({}, 'p-ada')).toBe(false);
    for (const off of ['', 'off', 'true', 'sha256:', 'p-ada']) expect(await savedChatsOn({ SAVED_CHATS: off }, 'p-ada')).toBe(false);
    expect(await savedChatsOn({ SAVED_CHATS: `sha256:00, ${some}` }, 'p-ada')).toBe(true);
    expect(await savedChatsOn({ SAVED_CHATS: some }, 'p-ben')).toBe(false);
    env.SAVED_CHATS = 'off';
    for (const [method, path, body] of [['GET', ''], ['POST', `/${ID}/messages`, exchange()], ['DELETE', '']] as const) {
      const res = await ask(method, path, body);
      expect([res.status, await res.json()]).toEqual([404, { error: 'saved_chats_off' }]); // the app's sync.ts reads this
    }
    expect(asked).toHaveLength(0);
  });

  it('is for people, not for API keys', async () => {
    const key = { ok: true, auth: { ownerEntityId: 'p-ada', keyType: 'secret' } } as unknown as typeof person;
    expect((await ask('GET', '', undefined, key)).status).toBe(404);
    expect(asked).toHaveLength(0);
  });

  it('answers 503 for this part alone when it is down or not there', async () => {
    answer = () => Promise.reject(new Error('down'));
    const down = await ask('GET', '');
    expect([down.status, down.headers.get('Retry-After'), await down.json()]).toEqual([503, '5', { error: 'module_unavailable', module: 'chats', retry: true }]);
    delete env.CHATS;
    expect((await ask('GET', '')).status).toBe(503);
  });

  it('answers the app\'s browser, and asks for a sign-in first', async () => {
    const req = (method: string, headers = {}) =>
      new Request(`https://gw.example/v1/conversations/${ID}`, { method, headers: { Origin: 'https://shamwari.ai', ...headers } });
    const pre = preflight(req('OPTIONS', { 'Access-Control-Request-Method': 'DELETE' }), {});
    expect(pre?.headers.get('Access-Control-Allow-Methods')).toBe('GET, POST, PATCH, DELETE, OPTIONS');
    expect(withCors(req('GET'), {}, new Response()).headers.get('Access-Control-Allow-Origin')).toBe('https://shamwari.ai');
    const res = await worker.fetch(req('GET'), env, { waitUntil: () => {} } as unknown as ExecutionContext);
    expect(res.status).toBe(401);
    expect(asked).toHaveLength(0);
  });
});
