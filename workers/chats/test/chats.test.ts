import text from '../wrangler.jsonc?raw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { upstream, type Env } from '../src/index';

const ID = '0198d2f0-6c1a-7b00-8000-0000000c0001';
const line = (o: object) => `${JSON.stringify(o)}\n`;
const exchange = (scope = 'platform') =>
  JSON.stringify({ after: 0, messages: [{ id: ID, role: 'user', text: 'q', scope }] });

const signIn = (sub: string) => `Bearer h.${btoa(JSON.stringify({ sub }))}.s`;
const ADA = signIn('ada');

describe('saved chats', () => {
  let asked: Request[];
  let answer: () => Response | Promise<Response>;
  let env: Env;
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    asked = [];
    answer = () => Response.json({ conversations: [] }, { headers: { 'x-inside': 'secret' } });
    const fetch = async (url: string, init: RequestInit) => {
      asked.push(new Request(url, init));
      return answer();
    };
    env = { SERVERS_API: { fetch } } as unknown as Env;
  });
  afterEach(() => vi.restoreAllMocks());

  const ask = (method: string, path: string, body?: string, headers: Record<string, string> = { Authorization: ADA }) =>
    worker.fetch(new Request(`https://chats.internal/v1/conversations${path}`, { method, body, headers: { 'x-shamwari-person': 'p-ben', ...headers } }), env);

  it('passes on the sign-in and nothing that names anyone', async () => {
    const res = await ask('GET', '?limit=50&before=1700000000000&person=p-ben');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('x-inside')).toBeNull();
    const [sent] = asked;
    expect(new URL(sent!.url).pathname).toBe('/v1/shamwari/conversations');
    expect(new URL(sent!.url).search).toBe('?before=1700000000000&limit=50');
    expect([...sent!.headers]).toEqual([['authorization', ADA]]);
  });

  it('knows a fixed list of requests', () => {
    const to = (method: string, path: string) => upstream(method, new URL(`https://chats.internal/v1/conversations${path}`));
    expect(to('DELETE', '')).toBe('/history');
    expect(to('POST', '/import?deleted=')).toBe('/import?deleted=stay');
    expect(to('POST', '/import?restore=1')).toBe('/import');
    expect(upstream('GET', new URL('https://chats.internal/v1/conversationsx'))).toBeNull();
    expect(to('PATCH', `/${ID}`)).toBe(`/conversations/${ID}`);
    expect(to('DELETE', `/${ID}`)).toBe(`/conversations/${ID}`);
    expect(to('GET', `/${ID}/messages?after=4&limit=100`)).toBe(`/conversations/${ID}/messages?after=4&limit=100`);
    expect(to('POST', `/${ID}/messages`)).toBe(`/conversations/${ID}/messages`);
    for (const [method, path] of [
      ['POST', ''],
      ['GET', '/import'],
      ['PUT', `/${ID}`],
      ['DELETE', `/${ID}/messages`],
      ['GET', `/${ID}/messages/x`],
      ['GET', '/..%2Fsink'],
      ['GET', `/${ID.toUpperCase()}`],
    ] as const) {
      expect(to(method, path), `${method} ${path}`).toBeNull();
    }
  });

  it('never lets a personal exchange out, nor one whose scope it cannot read', async () => {
    const message = (scope?: string) => line({ type: 'Header', bci: '0.1.0' }) + line({ type: 'Message', scope });
    for (const [path, body] of [
      [`/${ID}/messages`, exchange('personal')],
      [`/${ID}/messages`, '{"after":0,"messages":[null]}'],
      [`/${ID}/messages`, '{"after":0,"message":{"scope":"platform"}}'],
      [`/${ID}/messages`, 'not json'],
      ['/import', message('personal')],
      ['/import', message()],
      ['/import', 'not json'],
      ['/import', message('platform') + line({ type: 'Artifact', text: 'a saved answer' })],
      ['/import', message('platform') + line({ type: 'Project', name: 'Home' })],
    ] as const) {
      expect((await ask('POST', path, body)).status, body).toBe(409);
    }
    expect(asked).toHaveLength(0);
    expect((await ask('POST', '/import', message('community'))).status).toBe(200);
    expect((await ask('POST', `/${ID}/messages`, exchange())).status).toBe(200);
    expect(asked.map((r) => r.headers.get('content-type'))).toEqual(['application/x-ndjson', 'application/json']);
    expect(await asked[1]!.text()).toBe(exchange());
  });

  it('refuses a body that is too large before anything is asked', async () => {
    expect((await ask('PATCH', `/${ID}`, 'x'.repeat(64 * 1024 + 1))).status).toBe(413);
    expect(asked).toHaveLength(0);
  });

  it('passes on what the app acts on, and turns the rest into "saving is down"', async () => {
    for (const status of [404, 409, 410, 422, 429]) {
      answer = () => new Response('{}', { status, headers: { 'Retry-After': '9' } });
      const res = await ask('GET', `/${ID}`);
      expect([res.status, res.headers.get('Retry-After')]).toEqual([status, '9']);
    }
    // A 401 from there would sign people out over a wrong setting.
    for (const a of [() => new Response('', { status: 401 }), () => new Response('', { status: 503 }), () => Promise.reject(new Error('down'))]) {
      answer = a;
      const res = await ask('GET', '');
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'saving_unavailable' });
    }
  });

  it('counts each person on their own, and whole batches as well', async () => {
    const counted: string[] = [];
    const limiter = (name: string, max: number) => ({
      limit: async ({ key }: { key: string }) => ({ success: counted.push(`${name} ${key}`) && counted.filter((c) => c === `${name} ${key}`).length <= max }),
    });
    env = { ...env, PER_PERSON: limiter('all', 2), IMPORTS_PER_PERSON: limiter('import', 0) } as unknown as Env;
    expect((await ask('GET', '')).status).toBe(200);
    const many = await ask('POST', '/import', line({ type: 'Header' }));
    expect([many.status, many.headers.get('Retry-After')]).toEqual([429, '60']);
    expect((await ask('GET', '')).status).toBe(429);
    expect((await ask('GET', '', undefined, { Authorization: signIn('ben') })).status).toBe(200);
    expect(asked).toHaveLength(2);
  });

  it('needs a sign-in, and a Servers API to ask', async () => {
    for (const h of [{}, { Authorization: 'Bearer sk_key' }] as Record<string, string>[]) expect((await ask('GET', '', undefined, h)).status).toBe(401);
    expect(asked).toHaveLength(0);
    env = {};
    expect((await ask('GET', '')).status).toBe(503);
  });
});

it('has no address of its own, and says who it is to the Servers API', () => {
  const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')) as Record<string, unknown>;
  expect(config).toMatchObject({ workers_dev: false, preview_urls: false });
  expect(config.ratelimits).toHaveLength(2);
  for (const open of ['route', 'routes', 'env', 'vars']) expect(config).not.toHaveProperty(open);
  expect(config.services).toEqual([{ binding: 'SERVERS_API', service: 'nyuchi-servers-api-edge', props: { caller: 'shamwari-chats' } }]);
});
