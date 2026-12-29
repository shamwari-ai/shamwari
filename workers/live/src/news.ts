import { isZimbabwe, placesIn, townsIn } from './places';
import { topicOf, W } from './topic';
import type { Env, LiveService } from './types';
import { line } from './untrusted';

/**
 * Headlines from Mukoko News. Its search takes 3 seconds or more, longer than chat waits, so a schedule collects
 * them here (`refresh`) and a question only reads the store. Zimbabwe first.
 *
 * Only the headline, publisher, date and link reach an answer. The start of the article is kept for matching and
 * is never shown: it is other people's text, and often behind their paywall.
 */

export interface Headline {
  /** Time-ordered, so sorting by it puts the newest first. */
  id: string;
  title: string;
  source: string;
  /** As published: "28 Dec 2026". */
  date: string;
  /** Lower case, for matching only. */
  text: string;
}
interface Store {
  at: number;
  stories: Headline[];
}

const KEY = 'headlines:ZW';
const MCP = 'https://news.mukoko.com/mcp';
/** The most the search returns at once. Each run adds what is new, so the store grows to a few days. */
const PER_RUN = 20;
const MAX_KEPT = 200;
const KEEP_MS = 4 * 86_400_000;
/** Past this the refresh is broken, and "latest" would not be true. */
const STALE_MS = 6 * 3_600_000;
const MAX_SHOWN = 8;
const MAX_PER_SOURCE = 3;
/** Filed under Zimbabwe, but world news or adverts (checked 2026-12-29). */
const NOT_ZIMBABWEAN = /^(?:rfi|rt|hararemetronews)$/i;

/** The tool answers in text, one block for each story. */
export function parseStories(text: string): Headline[] {
  return text.split(/\n---\n/).flatMap((block) => {
    const title = line(block.match(/^\[\d+\] # (.+)$/m)?.[1], 160);
    const source = line(block.match(/^Source: (.+?) \|/m)?.[1], 40);
    const date = block.match(/^Published: (\d{1,2} \w{3} \d{4})/m)?.[1];
    const id = block.match(/^Read in app: https:\/\/news\.mukoko\.com\/article\/([0-9a-f-]{36})$/m)?.[1];
    if (!title || !source || !date || !id || NOT_ZIMBABWEAN.test(source)) return [];
    const excerpt = block.match(/^Published: .*\n\n(.*)$/m)?.[1];
    const tags = block.match(/^Tags: (.+)$/m)?.[1];
    return [{ id, title, source, date, text: [title, line(tags, 200), line(excerpt, 300)].join(' ').toLowerCase() }];
  });
}

/** Run by the schedule. A failure keeps the last headlines and is tried again at the next run. */
export async function refresh(env: Env, now = Date.now()): Promise<number> {
  const res = await env.NEWS_GATEWAY!.fetch(MCP, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'news_find_stories', arguments: { country: 'ZW', limit: PER_RUN } },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`news_http_${res.status}`);
  }
  const body = await res.text();
  const data = body.trimStart().startsWith('{') ? body : body.match(/^data: ?(.+)$/m)?.[1];
  const reply = JSON.parse(data ?? '') as { result?: { isError?: boolean; content?: { text?: string }[] } };
  const text = reply.result?.content?.[0]?.text;
  if (reply.result?.isError || typeof text !== 'string') throw new Error('news_shape');
  const fresh = parseStories(text);
  if (!fresh.length) throw new Error('news_empty');

  const before = (await env.HEADLINES!.get<Store>(KEY, 'json'))?.stories ?? [];
  const byId = new Map([...before, ...fresh].map((s) => [s.id, s]));
  const stories = [...byId.values()]
    .filter((s) => now - Date.parse(`${s.date} UTC`) < KEEP_MS)
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .slice(0, MAX_KEPT);
  await env.HEADLINES!.put(KEY, JSON.stringify({ at: now, stories } satisfies Store));
  return stories.length;
}

const NEWS = W(
  [
    'news|headlines?|top stories|latest stories|nhau|izindaba',
    "what(?:['’]?s| is) (?:happening|going on) in (?:zimbabwe|zim|the country)",
  ].join('|'),
);
/** News as a subject or a figure of speech, not a wish to read it. */
const NOT_NEWS = W(
  [
    'good news|bad news|great news|fake news|old news|no news|break the news|news to me|hacker news',
    'essay|story about|poem|write|draft|email|translate|means?|meaning|definition|summari[sz]e this|rewrite|headline for|headlines for',
    'code|javascript|python|api|app|website|rss|newsletters?|anchors?|readers?|presenters?|journalism|journalists?',
    'why|how do|how does|how to|how can|history|start|build|create|make|job|jobs|subscribe|advertis\\w+',
  ].join('|'),
);

export function asksNews(text: string): boolean {
  return NEWS.test(text) && !NOT_NEWS.test(text);
}

const COMMON = new Set(
  (
    'a an the this that these my our your is are was be do does did has have can could will would and or but any some all more ' +
    'me us it i you we what whats what\'s which who when where tell show give get find read see know hear want need please thanks ' +
    'news headline headlines story stories nhau izindaba latest recent newest current breaking top main big biggest important most interesting good new just quick few five ten short ' +
    'daily local national today todays today\'s tonight yesterday now tomorrow week weekend month morning afternoon evening ' +
    'happening going on in at for from of to about around regarding with there here country world everything anything something ' +
    'zimbabwe zimbabwean zimbabweans zim nhasi zvino lamuhla namuhla manje'
  ).split(' '),
);
const wordsOf = (s: string) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).filter((w) => !COMMON.has(w.toLowerCase().replace(/’/g, "'")));

/** What the news should be about: a town, or the words beside "news". Empty for the news in general. */
export function aboutOf(question: string): string[] {
  const towns = townsIn(question);
  if (towns.length) return towns.slice(0, 1).flatMap((t) => t.split(' '));
  const after = question.match(/(?<![\p{L}])(?:about|on|regarding|in|from|of)\s+([^?.!,;]+)/iu)?.[1];
  const before = question.match(/([^?.!,;]*?)(?<![\p{L}])(?:news|headlines?|nhau|izindaba)(?![\p{L}])/iu)?.[1];
  const found = wordsOf(after ?? '');
  return (found.length ? found : wordsOf(before ?? '')).slice(0, 4);
}

const plural = (w: string) => w.toLowerCase().replace(/['’]s$/, '').replace(/(?<=\p{L}{3})s$/u, '');
/** "arrest" finds "arrested", but a short word must stand alone: "war" is not "warning". */
const mentions = (text: string, about: string[]) =>
  about.every((w) => {
    const root = plural(w);
    const end = root.length > 4 ? '' : '(?:s|es)?(?![\\p{L}\\p{N}])';
    return new RegExp(`(?<![\\p{L}\\p{N}])${root.replace(/[^\p{L}\p{N}]/gu, '.')}${end}`, 'u').test(text);
  });

export const news: LiveService = {
  name: 'news',
  timeoutMs: 1000,
  unavailable:
    "Mukoko News did not answer just now. Say the latest news can't be checked at the moment and that it is at https://news.mukoko.com. Do not give news from memory.",
  plan(q) {
    const topic = topicOf(q, asksNews, NOT_NEWS);
    if (!topic) return null;
    const own = asksNews(q.question) ? aboutOf(q.question) : placesIn(q.question).flatMap((p) => (isZimbabwe(p) ? [] : wordsOf(p)));
    return async (env) => {
      const store = await env.HEADLINES!.get<Store>(KEY, 'json');
      if (!store || Date.now() - store.at > STALE_MS) throw new Error('news_stale');
      const perSource = new Map<string, number>();
      const found = store.stories.filter((s) => mentions(s.text, own));
      const inTitle = (s: Headline) => mentions(s.title.toLowerCase(), own);
      const shown = [...found.filter(inTitle), ...found.filter((s) => !inTitle(s))]
        .filter((s) => {
          const n = (perSource.get(s.source) ?? 0) + 1;
          perSource.set(s.source, n);
          return n <= MAX_PER_SOURCE;
        })
        .slice(0, MAX_SHOWN);
      const about = line(own.join(' '), 60);
      if (!shown.length) {
        return {
          items: [],
          notes: [
            `None of the recent Zimbabwean headlines in Mukoko News mention "${about}". Say so, that only news from Zimbabwe is covered so far, and offer the main headlines instead. Do not give news from memory, and do not say nothing happened.`,
          ],
        };
      }
      return {
        items: [
          {
            service: 'news',
            title: about ? `News from Zimbabwe: ${about}` : 'News from Zimbabwe',
            content: [
              'Recent headlines, not all there are. Only the headline is known, not the article: do not add details. Say which publisher reported it and on what date, give its link, and treat a claim as that publisher\'s report, not as settled fact.',
              ...shown.map((s) => `- "${s.title}" (${s.source}, ${s.date}). https://news.mukoko.com/article/${s.id}`),
            ].join('\n'),
            authority: 'Mukoko News',
            url: 'https://news.mukoko.com',
          },
        ],
        notes: [],
      };
    };
  },
};
