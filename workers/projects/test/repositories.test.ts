import { afterEach, describe, expect, it, vi } from 'vitest';
import { READ_TIMEOUT_MS, repositoryName } from '../src/github';
import worker from '../src/index';
import type { Env } from '../src/types';

const shop = { id: 42, full_name: 'acme/shop', description: 'A shop', default_branch: 'main', url: 'https://github.com/acme/shop' };
const passage = { path: 'src/limit.ts', start: 1, end: 2, text: 'export const LIMIT = 30;', url: 'https://github.com/acme/shop/blob/abc/src/limit.ts#L1-L2' };
type Asked = { repository: string; repository_id?: number; question?: string };

function github(reply: (asked: Asked) => Response | Promise<Response>) {
  const asked: { url: string; body: Asked }[] = [];
  const env = {
    GITHUB: {
      fetch: async (url: string, init: RequestInit) => {
        const body = JSON.parse(init.body as string) as Asked;
        asked.push({ url, body });
        return reply(body);
      },
    },
  } as unknown as Env;
  return { env, asked };
}
const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
const post = (env: Env, path: string, body: unknown) =>
  worker.fetch(new Request(`https://shamwari-projects${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }), env, ctx);
const missing = () => Response.json({ error: 'not_found' }, { status: 404 });

afterEach(() => vi.useRealTimers());

describe('what a person types or pastes', () => {
  it.each([
    ['acme/shop', 'acme/shop'],
    [' https://github.com/acme/shop ', 'acme/shop'],
    ['github.com/acme/shop.git', 'acme/shop'],
    ['https://www.github.com/acme/shop/blob/main/README.md#top', 'acme/shop'],
    ['https://github.com/acme/shop?tab=readme', 'acme/shop'],
  ])('%s', (typed, want) => expect(repositoryName(typed)).toBe(want));

  it.each(['shop', '', 'acme/', 'acme/..', '../shop', 'https://gitlab.com/acme/shop', 'https://github.com.evil.test/acme/shop', 'acme/sh op', 'ac_me/shop'])('refused: %s', (typed) =>
    expect(repositoryName(typed)).toBeNull(),
  );
});

describe('choosing a repository', () => {
  it('says what it is', async () => {
    const { env, asked } = github(() => Response.json({ repository: shop }));
    const res = await post(env, '/v1/repositories/describe', { repository: 'https://github.com/acme/shop' });
    expect(await res.json()).toEqual({ repository: shop });
    expect(asked).toEqual([{ url: 'https://repositories.internal/v1/public', body: { repository: 'acme/shop' } }]);
  });

  it('says there is none, for a private one too', async () => {
    const res = await post(github(missing).env, '/v1/repositories/describe', { repository: 'acme/secret' });
    expect([res.status, await res.json()]).toEqual([404, { error: 'repository_not_found' }]);
  });

  it.each([
    ['a failure', () => Response.json({ error: 'unavailable' }, { status: 503 })],
    ['a release without the route', () => Response.json({ error: 'not found' }, { status: 404 })],
    ['something else', () => new Response('<html>')],
    ['no Worker', () => Promise.reject(new Error('no such service'))],
  ])('asks to try again on %s', async (_, reply) => {
    const res = await post(github(reply).env, '/v1/repositories/describe', { repository: 'acme/shop' });
    expect([res.status, res.headers.get('Retry-After')]).toEqual([503, '5']);
  });
});

describe('answering from the chosen repositories', () => {
  const chosen = [{ repository: 'acme/shop', repository_id: 42 }];

  it('gives passages with where each came from', async () => {
    const { env, asked } = github(() => Response.json({ repository: shop, sha: 'abc', passages: [{ path: null, text: 'Files: src/', url: shop.url }, passage] }));
    const res = await post(env, '/v1/repositories/context', { repositories: chosen, question: 'What is the limit?' });
    expect(await res.json()).toEqual({
      passages: [
        { repository: 'acme/shop', title: 'acme/shop', content: 'Files: src/', url: shop.url },
        { repository: 'acme/shop', title: 'acme/shop: src/limit.ts', content: passage.text, url: passage.url },
      ],
      unread: [],
    });
    expect(asked[0]!.body).toEqual({ repository: 'acme/shop', repository_id: 42, question: 'What is the limit?' });
  });

  it('refuses another repository that has taken the name', async () => {
    const { env } = github(() => Response.json({ repository: { ...shop, id: 7 }, passages: [passage] }));
    const res = await post(env, '/v1/repositories/context', { repositories: chosen, question: 'limit' });
    expect(await res.json()).toEqual({ passages: [], unread: [{ repository: 'acme/shop', why: 'not_found' }] });
  });

  it('drops a link that leaves GitHub', async () => {
    const { env } = github(() => Response.json({ repository: shop, passages: [{ ...passage, url: 'https://github.com.evil.test/x' }] }));
    const res = await post(env, '/v1/repositories/context', { repositories: chosen, question: 'limit' });
    expect(((await res.json()) as { passages: unknown[] }).passages).toEqual([]);
  });

  it('a slow repository costs only its own passages', async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const c = new AbortController();
      setTimeout(() => c.abort(), ms);
      return c.signal;
    });
    const { env } = github((a) => (a.repository === 'acme/slow' ? new Promise<Response>(() => {}) : Response.json({ repository: shop, passages: [passage] })));
    const res = post(env, '/v1/repositories/context', { repositories: [...chosen, { repository: 'acme/slow', repository_id: 9 }], question: 'limit' });
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
    const got = (await (await res).json()) as { passages: unknown[]; unread: unknown[] };
    expect(got.passages).toHaveLength(1);
    expect(got.unread).toEqual([{ repository: 'acme/slow', why: 'unavailable' }]);
  });

  it.each([
    ['none chosen', { repositories: [], question: 'x' }],
    ['too many', { repositories: Array.from({ length: 4 }, (_, i) => ({ repository: `acme/r${i}`, repository_id: i + 1 })), question: 'x' }],
    ['no number', { repositories: [{ repository: 'acme/shop' }], question: 'x' }],
    ['no question', { repositories: chosen, question: ' ' }],
    ['not JSON', '{'],
  ])('refuses %s without asking GitHub', async (_, body) => {
    const { env, asked } = github(missing);
    expect((await post(env, '/v1/repositories/context', body)).status).toBe(400);
    expect(asked).toEqual([]);
  });
});

it('serves nothing else', async () => {
  const { env } = github(missing);
  expect((await post(env, '/v1/projects', {})).status).toBe(404);
  expect((await worker.fetch(new Request('https://shamwari-projects/v1/repositories/context'), env, ctx)).status).toBe(405);
});
