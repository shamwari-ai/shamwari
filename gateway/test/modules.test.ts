// A module that is down must cost its own part of the page and nothing else.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromModule, moduleResponse } from '../src/modules';

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  log.mockRestore();
});

const notDeployed = undefined as unknown as { fetch(): Promise<Response> };
const FAULTS: Array<[string, () => Promise<Response>, string]> = [
  ['throws', () => { throw new Error('PRIVATE TEXT'); }, 'error'],
  ['rejects', async () => { throw new Error('PRIVATE TEXT'); }, 'error'],
  ['is not deployed', () => notDeployed.fetch(), 'error'],
  ['never answers', () => new Promise(() => {}), 'timeout'],
  ['starts and never ends', async () => new Response(new ReadableStream()), 'timeout'],
  ['answers 500', async () => new Response('PRIVATE TEXT', { status: 500 }), 'status_500'],
];

describe('a page that asks a module', () => {
  it.each(FAULTS)('gets a 503 naming the module when it %s', async (_what, call, why) => {
    const res = await moduleResponse('projects', call, 20);
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(await res.json()).toEqual({ error: 'module_unavailable', module: 'projects', retry: true });
    expect(log.mock.calls).toEqual([[`module unavailable: module=projects why=${why}`]]);
  });

  it("gets the module's own answer, a refusal included", async () => {
    for (const status of [200, 201, 404, 429]) {
      const res = await moduleResponse('tasks', async () => Response.json({ status }, { status, headers: { 'X-Kept': 'yes' } }));
      expect([res.status, res.headers.get('X-Kept'), await res.json()]).toEqual([status, 'yes', { status }]);
    }
    for (const status of [204, 304]) {
      expect((await moduleResponse('tasks', async () => new Response(null, { status }))).status).toBe(status);
    }
    expect(log).not.toHaveBeenCalled();
  });

  it('passes on how long to wait, and only a plain number', async () => {
    const wait = async (v: string) =>
      (await moduleResponse('chats', async () => new Response(null, { status: 503, headers: { 'Retry-After': v } }))).headers.get('Retry-After');
    expect(await wait('30')).toBe('30');
    expect(await wait('soon')).toBe('5');
  });
});

describe('an answer that can do without a module', () => {
  it.each(FAULTS.slice(0, 4))('carries on when it %s', async (_what, call) => {
    expect(await fromModule('live', call, 20)).toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE');
  });

  it('gets what the module gave', async () => {
    expect(await fromModule('live', async () => ({ rain: false }))).toEqual({ rain: false });
  });
});
