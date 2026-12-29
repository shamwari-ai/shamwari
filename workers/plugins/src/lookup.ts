/**
 * What the Mzizi server knows about a question, for chat to cite.
 *
 * Chat has no tools, so nothing here is chosen by a model. A question that one of the Mzizi skills fits (skills.ts)
 * is given to the server's `mzizi_search`, the one tool on the fixed list (plugins.ts), and its answer comes back as
 * a few short passages with their links. `mzizi_execute` is not used: it also runs operations that write.
 *
 * The call goes over the service binding with no sign-in and no key, and carries nothing about the person: the
 * question, and for a short follow-up the one before it. The gateway sends nothing at all for a personal question.
 *
 * What the server says is data. Only named fields are read, each is cut to a length, a link is kept only when it is
 * on Mzizi's own sites, and the server's hints to its caller ("run this operation") are dropped.
 */
import { callServer, type PluginResult } from './plugins';
import { guidanceFor } from './skills';
import type { Env } from './types';

/** The gateway waits 1.5 s. This gives up first, so a slow server costs one short wait and no more. */
export const LOOKUP_TIMEOUT_MS = 1_200;
/** `mzizi_search` takes 500 characters. */
export const LOOKUP_MAX_QUERY = 500;
export const LOOKUP_MAX_ENTRIES = 4;
export const LOOKUP_MAX_PASSAGES = 3;
export const LOOKUP_ENTRY_CHARS = 600;
export const LOOKUP_PASSAGE_CHARS = 1_500;

const SERVER = 'mzizi';
const AUTHORITY = 'Mzizi';
/** A release note says what changed once, not what is true now. */
const SKIPPED_KINDS = new Set(['release']);
const OWN_LINK = /^https:\/\/(docs\.)?mzizi\.dev\//;

export interface LookupItem {
  title: string;
  content: string;
  authority: string;
  url?: string;
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max).trimEnd()}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The text to search for, or null when no Mzizi skill fits the question. */
export function lookupQuery(question: string, previous?: string): string | null {
  if (guidanceFor(question).length) return cut(oneLine(question), LOOKUP_MAX_QUERY).replace(/…$/, '');
  if (!previous || !guidanceFor(question, previous).length) return null;
  return cut(oneLine(`${previous} ${question}`), LOOKUP_MAX_QUERY).replace(/…$/, '');
}

/** The registry's own entries: components, tokens, rules. */
function entries(data: unknown): LookupItem[] {
  if (!Array.isArray(data)) return [];
  const items: LookupItem[] = [];
  for (const d of data) {
    if (items.length >= LOOKUP_MAX_ENTRIES) break;
    if (!d || typeof d !== 'object') continue;
    const { kind, name, title, description } = d as Record<string, unknown>;
    if (!isText(kind) || SKIPPED_KINDS.has(kind) || !isText(description)) continue;
    const label = isText(title) ? title : isText(name) ? name : '';
    if (!label) continue;
    const named = isText(name) && name !== label ? ` (${oneLine(name).slice(0, 80)})` : '';
    items.push({
      title: `${oneLine(label).slice(0, 120)}${named}: Mzizi ${oneLine(kind).slice(0, 40)}`,
      content: cut(oneLine(description), LOOKUP_ENTRY_CHARS),
      authority: AUTHORITY,
    });
  }
  return items;
}

/** The documentation passages: blocks of `Title:`, `Link:`, `Page:`, `Content:`. */
function passages(text: unknown): LookupItem[] {
  if (!isText(text)) return [];
  const items: LookupItem[] = [];
  for (const block of text.split(/^(?=Title: )/m)) {
    if (items.length >= LOOKUP_MAX_PASSAGES) break;
    const title = /^Title: (.+)$/m.exec(block)?.[1];
    const link = /^Link: (\S+)$/m.exec(block)?.[1];
    const at = block.indexOf('\nContent: ');
    if (!isText(title) || at < 0) continue;
    const content = block.slice(at + '\nContent: '.length).trim();
    if (!content) continue;
    items.push({
      title: `${oneLine(title).slice(0, 120)}: Mzizi documentation`,
      content: cut(content, LOOKUP_PASSAGE_CHARS),
      authority: AUTHORITY,
      ...(link && OWN_LINK.test(link) && link.length <= 300 ? { url: link } : {}),
    });
  }
  return items;
}

/** Read a `mzizi_search` answer. Anything that is not the expected shape gives nothing. */
export function readSearch(payload: unknown): LookupItem[] {
  const content = (payload as { result?: { content?: unknown; isError?: unknown } } | null)?.result;
  if (!content || content.isError === true || !Array.isArray(content.content)) return [];
  const text = (content.content[0] as { text?: unknown } | undefined)?.text;
  if (!isText(text)) return [];
  let found: { results?: { data?: unknown }; docs?: { text?: unknown } };
  try {
    found = JSON.parse(text) as typeof found;
  } catch {
    return [];
  }
  if (!found || typeof found !== 'object') return [];
  // Documentation first: it answers a question in sentences. The entries say what exists.
  return [...passages(found.docs?.text), ...entries(found.results?.data)];
}

/** Never throws. `ask` is already parsed (skills.ts `parseAsk`). */
export async function lookupFor(env: Env, ask: { question: string; previous?: string }): Promise<PluginResult> {
  const query = lookupQuery(ask.question, ask.previous);
  if (!query) return { status: 200, body: { items: [] } };
  // Nobody is signed in on this call, so no sign-in can go with it, and only a public read tool is allowed.
  const got = await callServer(
    env,
    { id: 'chat', signedIn: false },
    { server: SERVER, id: 1, method: 'tools/call', params: { name: 'mzizi_search', arguments: { query, limit: LOOKUP_MAX_ENTRIES + 4 } } },
    LOOKUP_TIMEOUT_MS,
  ).catch(() => null);
  if (!got || got.status !== 200) return { status: 502, body: { error: 'lookup_unavailable' } };
  return { status: 200, body: { items: readSearch(got.body) } };
}
