import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { answer } from '../src/index';
import { aboutOf, asksNews, news, parseStories, refresh } from '../src/news';
import type { Env } from '../src/types';

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse('2026-12-29T01:00:00Z');
const uuid = (n: number) => `01a2bf19-283e-730d-9d10-${String(n).padStart(12, '0')}`;
const block = (n: number, title: string, { source = 'DailyNews', date = '28 Dec 2026', tags = '', text = 'Body.' } = {}) =>
  [
    `[${n}] # ${title}`,
    `Source: ${source} | Category: general | Country: ZW`,
    `Published: ${date} · 76 words · ~1 min read`,
    '',
    text,
    '',
    `Read in app: https://news.mukoko.com/article/${uuid(n)}`,
    `URL: https://example.co.zw/${n}`,
    ...(tags ? [`Tags: ${tags}`] : []),
  ].join('\n');
const page = (...blocks: string[]) => `Found ${blocks.length} article(s) for ZW:\n\n${blocks.join('\n\n---\n\n')}`;
const sse = (text: string) => new Response(`event: message\ndata: ${JSON.stringify({ result: { content: [{ type: 'text', text }] } })}\n\n`);

function env(reply: () => Response) {
  const kv = new Map<string, string>();
  const fetched = vi.fn(async (_: string, init: RequestInit) => {
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    return reply();
  });
  const e = {
    NEWS_GATEWAY: { fetch: fetched },
    HEADLINES: { get: async (k: string) => JSON.parse(kv.get(k) ?? 'null'), put: async (k: string, v: string) => void kv.set(k, v) },
  } as unknown as Env;
  return { e, kv, fetched };
}

describe('which questions ask for news', () => {
  it.each(["What's the latest news in Zimbabwe?", 'news', 'Any headlines from Bulawayo today?', "what's happening in Zimbabwe", 'nhau dzanhasi', 'izindaba zalamuhla', 'Zanu PF news'])(
    '%s',
    (q) => expect(asksNews(q)).toBe(true),
  );
  it.each(['I have good news', 'How do I start a news website?', 'Write a headline for my shop', 'Who is the best news anchor?', 'What does news mean?', "what's happening in Harare this weekend", 'Will it rain in Harare?'])(
    'not: %s',
    (q) => expect(asksNews(q)).toBe(false),
  );
  it.each([
    ["What's the latest news in Zimbabwe?", ''],
    ['Tell me the most important news today', ''],
    ['news about the heat wave', 'heat wave'],
    ['Zanu PF news', 'Zanu PF'],
    ['any news from kuBulawayo?', 'Bulawayo'],
    ["what's in the news", ''],
    ["what's happening in Zimbabwe", ''],
  ])('%s is about "%s"', (q, about) => expect(aboutOf(q).join(' ')).toBe(about));
});

describe('collecting headlines', () => {
  it('keeps the headline, publisher, date and id, and drops world news filed under Zimbabwe', () => {
    const got = parseStories(page(block(1, 'Heat\u0007 wave', { tags: 'Gonarezhou' }), block(2, 'Le monde', { source: 'RFI' }), 'garbage'));
    expect(got).toEqual([{ id: uuid(1), title: 'Heat wave', source: 'DailyNews', date: '28 Dec 2026', text: 'heat wave gonarezhou body.' }]);
  });

  it('adds to what is stored, newest first, once each, and lets old stories go', async () => {
    let body = page(block(1, 'Old', { date: '20 Dec 2026' }), block(2, 'Two'), block(3, 'Three'));
    const { e, kv } = env(() => sse(body));
    expect(await refresh(e, NOW)).toBe(2);
    body = page(block(4, 'Four', { date: '29 Dec 2026' }), block(3, 'Three, corrected'));
    expect(await refresh(e, NOW)).toBe(3);
    expect(JSON.parse(kv.get('headlines:ZW')!).stories.map((s: { title: string }) => s.title)).toEqual(['Four', 'Three, corrected', 'Two']);
  });

  it('keeps the last headlines when a run fails', async () => {
    const replies = [sse(page(block(1, 'One'))), new Response('', { status: 503 }), sse('Found 0 article(s) for ZW:')];
    const { e, kv } = env(() => replies.shift()!);
    await refresh(e, NOW);
    const before = kv.get('headlines:ZW');
    await expect(worker.scheduled({} as ScheduledController, e)).rejects.toThrow('news_http_503');
    await expect(refresh(e, NOW)).rejects.toThrow('news_empty');
    expect(kv.get('headlines:ZW')).toBe(before);
  });
});

describe('the answer', () => {
  async function stored(...blocks: string[]) {
    const x = env(() => sse(page(...blocks)));
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    await refresh(x.e, NOW);
    x.fetched.mockClear();
    return x;
  }

  it('reads the store only, with at most three from one publisher', async () => {
    const { e, fetched } = await stored(...[1, 2, 3, 4].map((n) => block(n, `Daily ${n}`)), block(5, 'Other', { source: 'The Zimbabwean' }));
    const a = await answer({ question: 'latest news in Zimbabwe' }, e, [news]);
    expect(fetched).not.toHaveBeenCalled();
    expect(a.items[0]!.content.split('\n').slice(1)).toEqual([
      `- "Other" (The Zimbabwean, 28 Dec 2026). https://news.mukoko.com/article/${uuid(5)}`,
      ...[4, 3, 2].map((n) => `- "Daily ${n}" (DailyNews, 28 Dec 2026). https://news.mukoko.com/article/${uuid(n)}`),
    ]);
    expect(a.items[0]!.content).not.toContain('Body.');
  });

  it('finds a subject or a town, in a follow-up too', async () => {
    const { e } = await stored(block(1, 'Police warning'), block(2, 'Fuel price rises', { text: 'Queues in Bulawayo.' }));
    const titles = async (question: string, previous?: string) =>
      (await answer({ question, ...(previous ? { previous } : {}) }, e, [news])).items[0]?.content.match(/(?<=^- ")[^"]+/gm) ?? [];
    expect(await titles('news about fuel prices')).toEqual(['Fuel price rises']);
    expect(await titles('news about the war')).toEqual([]);
    // Named in the headline first, then in the story.
    const two = await stored(block(1, 'Bulawayo roads'), block(2, 'Robber jailed', { text: 'In Bulawayo.' }));
    const a = await answer({ question: 'news in Bulawayo' }, two.e, [news]);
    expect(a.items[0]!.content.match(/(?<=^- ")[^"]+/gm)).toEqual(['Bulawayo roads', 'Robber jailed']);
    expect(await titles('What about Bulawayo?', 'latest news in Zimbabwe')).toEqual(['Fuel price rises']);
  });

  it('says so when no headline mentions it', async () => {
    const { e } = await stored(block(1, 'One'));
    const a = await answer({ question: 'news in Kenya' }, e, [news]);
    expect(a.items).toEqual([]);
    expect(a.notes[0]).toContain('"Kenya"');
  });

  it('says news cannot be checked when nothing is stored, or it is over 6 hours old', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const empty = env(() => sse(''));
    expect((await answer({ question: 'news' }, empty.e, [news])).notes).toEqual([news.unavailable]);
    const { e } = await stored(block(1, 'One'));
    vi.spyOn(Date, 'now').mockReturnValue(NOW + 7 * 3_600_000);
    expect((await answer({ question: 'news' }, e, [news])).notes).toEqual([news.unavailable]);
  });
});
