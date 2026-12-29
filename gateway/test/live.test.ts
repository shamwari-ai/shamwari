import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASE, ground } from '../src/ground';
import { askLive, LIVE_MAX_QUESTION, LIVE_TIMEOUT_MS } from '../src/live';
import type { Env, Message } from '../src/types';

const FACT = { service: 'weather', title: 'Weather in Harare', content: 'Today: 17°C to 23°C.', authority: 'Mukoko Weather', url: 'https://weather.mukoko.com/harare' };
const user = (...texts: string[]): Message[] => texts.map((content) => ({ role: 'user', content }) as Message);
const cloud = { scope: 'platform', destination: 'cloud', grants: ['platform'], withoutOwnInformation: false } as never;

function setup(reply: () => Response | Promise<Response>, bound = true) {
  const sent: { url: string; init: RequestInit }[] = [];
  const env = {
    CORE_URL: 'https://core.invalid',
    SHAMWARI_CORE_TOKEN: 't',
    GROUND_TOP_K: '6',
    EMBEDDING_MODEL: 'm',
    AI: { run: async () => ({ data: [[0.5, 0.25]] }) },
    ...(bound
      ? {
          LIVE: {
            fetch: async (url: string, init: RequestInit) => {
              sent.push({ url, init });
              return reply();
            },
          },
        }
      : {}),
  } as unknown as Env;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async () => Response.json({ scope: 'platform', chunks: [], hit: false }));
  return { env, sent };
}
const facts = () => Response.json({ items: [FACT], notes: [] });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('live facts in an answer', () => {
  it('puts the fact in the sources, with its name and link to cite', async () => {
    const { env } = setup(facts);
    const g = await ground(env, user('weather in Harare'), 'o', cloud, 'en');
    expect(g.hit).toBe(true);
    expect(g.chunks[0]).toMatchObject({ title: 'Weather in Harare', authority: 'Mukoko Weather', source_url: FACT.url });
    expect(g.sources).toContain('[1] Weather in Harare — Mukoko Weather\nLink: https://weather.mukoko.com/harare\nToday: 17°C to 23°C.');
  });

  it('passes on a note with nothing to cite', async () => {
    const { env } = setup(() => Response.json({ items: [], notes: ['Ask which town.'] }));
    const g = await ground(env, user('will it rain'), 'o', cloud, 'en');
    expect(g).toMatchObject({ hit: false, chunks: [], sources: '--- FOR THIS QUESTION ---\nAsk which town.' });
    expect(g.systemPrompt).toBe(`${BASE}\n\n${g.sources}`);
  });

  it('sends the last two questions and nothing else', async () => {
    const { env, sent } = setup(facts);
    await ground(
      env,
      [...user('first', 'rain in Harare?'), { role: 'assistant', content: 'An answer' } as Message, ...user('and tomorrow?')],
      'owner-1',
      cloud,
      'en',
      'person-token',
    );
    expect(JSON.parse(sent[0]!.init.body as string)).toEqual({ question: 'and tomorrow?', previous: 'rain in Harare?' });
    expect(JSON.stringify(sent)).not.toMatch(/owner-1|person-token|An answer/);
  });

  it.each([
    ['needs their own information', { scope: 'platform', destination: 'cloud', grants: ['platform'], withoutOwnInformation: true }],
    ['is personal', { scope: 'personal', destination: 'mind', grants: ['personal'], withoutOwnInformation: false }],
    ['belongs to a community', { scope: 'community', destination: 'cloud', grants: ['community'], withoutOwnInformation: false }],
  ])('is never asked when the question %s', async (_, decision) => {
    const { env, sent } = setup(facts);
    await ground(env, user('weather in Harare'), 'o', decision as never, 'en');
    expect(sent).toEqual([]);
  });

  it('does not send a long text', async () => {
    const { env, sent } = setup(facts);
    await askLive(env, user('x'.repeat(LIVE_MAX_QUESTION + 1)));
    expect(sent).toEqual([]);
  });
});

describe('when it is missing, failing or slow', () => {
  const none = { chunks: [], notes: [] };

  it('answers as before without the binding', async () => {
    const { env } = setup(facts, false);
    expect((await ground(env, user('weather in Harare'), 'o', cloud, 'en')).systemPrompt).toBe(BASE);
  });

  it.each([
    ['an error', () => new Response('no', { status: 503 })],
    ['a page', () => new Response('<html>')],
    ['a crash', () => Promise.reject(new Error('down'))],
  ])('adds nothing after %s, then leaves it alone for a while', async (_, reply) => {
    const { env, sent } = setup(reply as () => Response);
    expect(await askLive(env, user('weather in Harare'))).toEqual(none);
    expect(await askLive(env, user('weather in Harare'))).toEqual(none);
    expect(sent).toHaveLength(1);
  });

  it('drops items it cannot use and links that are not https', async () => {
    const { env } = setup(() => Response.json({ items: [null, {}, { ...FACT, url: 'javascript:alert(1)' }], notes: [1, ''] }));
    const got = await askLive(env, user('weather in Harare'));
    expect(got.chunks).toHaveLength(1);
    expect(got.chunks[0]!.source_url).toBeNull();
    expect(got.notes).toEqual([]);
  });

  it('does not wait past its limit', async () => {
    vi.useFakeTimers();
    const { env } = setup(() => new Promise<Response>(() => {}));
    const got = askLive(env, user('weather in Harare'));
    await vi.advanceTimersByTimeAsync(LIVE_TIMEOUT_MS + 1);
    expect(await got).toEqual(none);
  });
});
