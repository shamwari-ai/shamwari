import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/types';

const person = 'person_01ABCDEF';
const shop = { id: 42, full_name: 'acme/shop', description: null, default_branch: 'main', url: 'https://github.com/acme/shop' };
type Call = { via: 'GITHUB' | 'GITHUB_LINK'; url: string; body: Record<string, unknown>; signal: unknown };

function setup(reply: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const kept: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void kept.push(p) } as unknown as ExecutionContext;
  const binding = (via: Call['via']) => ({
    fetch: async (url: string, init: RequestInit) => {
      const call = { via, url, body: JSON.parse(init.body as string) as Record<string, unknown>, signal: init.signal };
      calls.push(call);
      return reply(call);
    },
  });
  const env = { GITHUB: binding('GITHUB'), GITHUB_LINK: binding('GITHUB_LINK') } as unknown as Env;
  const post = (path: string, body: unknown) => worker.fetch(new Request(`https://shamwari-projects${path}`, { method: 'POST', body: JSON.stringify(body) }), env, ctx);
  return { calls, kept, post };
}

describe("a person's own GitHub account", () => {
  it.each(['start', 'status', 'repositories', 'remove'])('%s is asked for that person, and nothing else goes along', async (action) => {
    const { calls, post } = setup(() => Response.json({ linked: true }));
    const res = await post(`/v1/github/${action}`, { person, code: 'x', other: 'y' });
    expect([res.status, res.headers.get('Cache-Control')]).toEqual([200, 'no-store']);
    expect(calls).toEqual([{ via: 'GITHUB_LINK', url: `https://link.internal/v1/link/${action}`, body: { person }, signal: undefined }]);
  });

  it('finish passes on what GitHub sent back, and needs both parts', async () => {
    const { calls, post } = setup(() => Response.json({ linked: true, login: 'tariro' }));
    expect(await (await post('/v1/github/finish', { person, code: 'c', state: 's' })).json()).toEqual({ linked: true, login: 'tariro' });
    expect(calls[0]!.body).toEqual({ person, code: 'c', state: 's' });
    expect((await post('/v1/github/finish', { person, code: 'c' })).status).toBe(400);
    expect((await post('/v1/github/finish', { person, state: 's' })).status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it.each([undefined, '', 'a b', 7, 'x'.repeat(65)])('nobody named (%s): nothing is asked', async (who) => {
    const { calls, post } = setup(() => Response.json({}));
    expect((await post('/v1/github/status', { person: who })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it.each([
    ['not_linked', 409, 'not_linked'],
    ['link_expired', 409, 'link_expired'],
    ['organisation_sign_in_required', 403, 'organisation_sign_in_required'],
    ['linking_off', 503, 'linking_off'],
    ['something of its own', 503, 'unavailable'],
    ['toString', 503, 'unavailable'],
  ])('%s is answered %s', async (error, status, said) => {
    const res = await setup(() => Response.json({ error }, { status: 500 })).post('/v1/github/repositories', { person });
    expect([res.status, await res.json()]).toEqual([status, { error: said }]);
  });

  it('a Worker that is not there is ours to say sorry for', async () => {
    expect((await setup(() => Promise.reject(new Error('gone'))).post('/v1/github/status', { person })).status).toBe(503);
  });
});

describe.each([{ private: true }, { account: true }])('account repositories in an answer (%j)', (ownership) => {
  const ask = { question: 'What is the limit?', repositories: [{ repository: 'acme/shop', repository_id: 42, ...ownership }] };
  const found = () => Response.json({ repository: shop, passages: [{ path: 'a.ts', text: 'LIMIT = 30', url: `${shop.url}/blob/abc/a.ts` }] });

  it("are read with the person's own account, and never cut off half way", async () => {
    const { calls, post } = setup(found);
    const got = (await (await post('/v1/repositories/context', { ...ask, person })).json()) as { passages: unknown[] };
    expect(got.passages).toHaveLength(1);
    expect(calls).toEqual([
      { via: 'GITHUB_LINK', url: 'https://link.internal/v1/link/read', body: { person, repository: 'acme/shop', repository_id: 42, question: ask.question }, signal: undefined },
    ]);
  });

  it('go on when the answer has gone out without them', async () => {
    vi.useFakeTimers();
    let settle = (_: Response) => {};
    const { kept, post } = setup(() => new Promise<Response>((r) => (settle = r)));
    const res = post('/v1/repositories/context', { ...ask, person });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await (await res).json()).toEqual({ passages: [], unread: [{ repository: 'acme/shop', why: 'unavailable' }] });
    expect(kept).toHaveLength(1);
    settle(found());
    await kept[0];
    vi.useRealTimers();
  });

  it('are not read for nobody', async () => {
    const { calls, post } = setup(found);
    expect(await (await post('/v1/repositories/context', ask)).json()).toEqual({ passages: [], unread: [{ repository: 'acme/shop', why: 'not_linked' }] });
    expect(calls).toEqual([]);
  });

  it('say when the account has to be linked again', async () => {
    const { post } = setup(() => Response.json({ error: 'not_linked' }, { status: 409 }));
    expect(await (await post('/v1/repositories/context', { ...ask, person })).json()).toEqual({ passages: [], unread: [{ repository: 'acme/shop', why: 'not_linked' }] });
  });

  it('a public one never uses the account, even when the person is named', async () => {
    const { calls, post } = setup(found);
    await post('/v1/repositories/context', { ...ask, repositories: [{ repository: 'acme/shop', repository_id: 42 }], person });
    expect(calls.map((c) => [c.via, 'person' in c.body])).toEqual([['GITHUB', false]]);
  });
});
