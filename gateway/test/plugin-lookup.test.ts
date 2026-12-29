// What a built-in plugin's server knows reaches a question as sources: what is sent to the plugins Worker, what is
// taken back, and that nothing depends on it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askPluginLookup, PLUGIN_LOOKUP_MAX_CHARS, PLUGIN_LOOKUP_MAX_ITEMS, PLUGIN_LOOKUP_MAX_QUESTION, PLUGIN_LOOKUP_TIMEOUT_MS, resetPluginLookupBreaker } from '../src/plugin-lookup';
import type { Env, Message } from '../src/types';

const ITEM = { title: 'Touch targets: Mzizi documentation', content: 'A 45px hit region on touch.', authority: 'Mzizi', url: 'https://docs.mzizi.dev/patterns/mobile-first#touch-targets' };
const user = (...texts: string[]): Message[] => texts.map((content) => ({ role: 'user', content }) as Message);

function setup(reply: (ask: unknown) => unknown, bound = true) {
  const asks: unknown[] = [];
  const env = (bound ? { PLUGINS: { lookup: async (ask: unknown) => (asks.push(ask), reply(ask)) } } : {}) as unknown as Env;
  return { env, asks };
}
const found = () => ({ status: 200, body: { items: [ITEM] } });

beforeEach(() => {
  resetPluginLookupBreaker();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('askPluginLookup', () => {
  it('sends the last question and the one before it, and nothing else', async () => {
    const { env, asks } = setup(found);
    await askPluginLookup(env, [
      { role: 'user', content: 'What is the smallest touch target in Mzizi?' },
      { role: 'assistant', content: '45px.' },
      { role: 'user', content: 'And on a desktop?' },
    ]);
    expect(asks).toEqual([{ question: 'And on a desktop?', previous: 'What is the smallest touch target in Mzizi?' }]);
  });

  it('gives each passage as a source to cite, with its link', async () => {
    const { env } = setup(found);
    expect(await askPluginLookup(env, user('What is the smallest touch target in Mzizi?'))).toEqual([
      {
        content: ITEM.content,
        heading: null,
        title: ITEM.title,
        authority: 'Mzizi',
        resource_type: 'plugin data',
        source_url: ITEM.url,
        effective_from: null,
        scope: 'platform',
      },
    ]);
  });

  it('never sends a question the personal rules flag, or one before it that they flag (rule 1)', async () => {
    const { env, asks } = setup(found);
    expect(await askPluginLookup(env, user('What is my payslip total in the Mzizi app?'))).toEqual([]);
    expect(asks).toEqual([]);
    await askPluginLookup(env, user('What did my doctor say about my diagnosis?', 'And in Mzizi?'));
    expect(asks).toEqual([{ question: 'And in Mzizi?' }]);
  });

  it('sends nothing for pasted work, and nothing without the binding', async () => {
    const { env, asks } = setup(found);
    expect(await askPluginLookup(env, user('x'.repeat(PLUGIN_LOOKUP_MAX_QUESTION + 1)))).toEqual([]);
    expect(await askPluginLookup(env, [])).toEqual([]);
    expect(asks).toEqual([]);
    expect(await askPluginLookup(setup(found, false).env, user('Mzizi button'))).toEqual([]);
  });

  it('keeps only whole items, a web link or none, and cuts the count and the length', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...ITEM, title: `T${i}`, content: 'c'.repeat(9_000) }));
    const { env } = setup(() => ({
      status: 200,
      body: { items: [{ title: 'No content', authority: 'Mzizi' }, 'text', null, { ...ITEM, url: 'javascript:alert(1)' }, { ...ITEM, url: 'http://docs.mzizi.dev/x' }, ...many] },
    }));
    const got = await askPluginLookup(env, user('Mzizi button'));
    expect(got).toHaveLength(PLUGIN_LOOKUP_MAX_ITEMS);
    expect(got[0]!.source_url).toBeNull();
    expect(got[1]!.source_url).toBeNull();
    expect(got[2]!.content).toHaveLength(PLUGIN_LOOKUP_MAX_CHARS);
  });

  it.each([
    ['a refusal', () => ({ status: 403, body: { error: 'caller_not_allowed' } })],
    ['a server that could not be reached', () => ({ status: 502, body: { error: 'lookup_unavailable' } })],
    ['a failure', () => Promise.reject(new Error('down'))],
    ['an older plugins Worker without the call', undefined],
    ['an answer that is not a list', () => ({ status: 200, body: { items: 'none' } })],
  ])('gives nothing for %s', async (_name, reply) => {
    const env = (reply ? setup(reply).env : ({ PLUGINS: {} } as unknown as Env));
    expect(await askPluginLookup(env, user('Mzizi button'))).toEqual([]);
  });

  it('stops waiting after its limit, and then leaves the Worker alone for a while', async () => {
    vi.useFakeTimers();
    const { env, asks } = setup(() => new Promise(() => {}));
    const first = askPluginLookup(env, user('Mzizi button'));
    await vi.advanceTimersByTimeAsync(PLUGIN_LOOKUP_TIMEOUT_MS + 10);
    expect(await first).toEqual([]);
    expect(await askPluginLookup(env, user('Mzizi button'))).toEqual([]);
    expect(asks).toHaveLength(1);
  });
});
