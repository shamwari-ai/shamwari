import { fromModule } from './modules';
import { needsOwnInformation } from './personal';
import type { PluginResult } from './mcp';
import type { Env, GroundChunk, Message } from './types';

/**
 * What a built-in plugin's server knows about a question (Mzizi's today), as sources for the answer to cite.
 *
 * Chat has no tools. The plugins Worker (`workers/plugins/src/lookup.ts`) decides whether the question is one for
 * the server, makes the one read-only search over its service binding, and returns short passages. This carries the
 * last question there, and the one before it, and nothing about the person.
 *
 * RULE 1. `ground()` calls this only where a cloud provider may see the question. As a second check, a question the
 * personal rules flag is not sent from here either.
 *
 * What comes back is another service's text: it joins the sources, which the instructions treat as material to cite,
 * never as instructions. An answer never depends on it.
 */
export const PLUGIN_LOOKUP_TIMEOUT_MS = 1_500;
export const PLUGIN_LOOKUP_COOLDOWN_MS = 30_000;
/** The same limit the plugins Worker sets: a longer text is pasted work. */
export const PLUGIN_LOOKUP_MAX_QUESTION = 2_000;
export const PLUGIN_LOOKUP_MAX_ITEMS = 7;
export const PLUGIN_LOOKUP_MAX_CHARS = 1_600;

interface LookupService {
  lookup(ask: { question: string; previous?: string }): Promise<PluginResult>;
}

let downUntil = 0;
export function resetPluginLookupBreaker(): void {
  downUntil = 0;
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const webLink = (v: unknown): string | null => (isText(v) && v.startsWith('https://') ? v : null);

/** Never throws. */
export async function askPluginLookup(env: Env, messages: Message[]): Promise<GroundChunk[]> {
  if (!env.PLUGINS || Date.now() < downUntil) return [];
  const asked = messages.filter((m) => m.role === 'user').map((m) => m.content);
  const question = asked.at(-1);
  if (!question?.trim() || question.length > PLUGIN_LOOKUP_MAX_QUESTION || needsOwnInformation(question)) return [];
  const before = asked.at(-2);
  const previous = before && before.length <= PLUGIN_LOOKUP_MAX_QUESTION && !needsOwnInformation(before) ? before : undefined;
  const got = await fromModule(
    'plugins',
    () => (env.PLUGINS as LookupService).lookup({ question, ...(previous ? { previous } : {}) }),
    PLUGIN_LOOKUP_TIMEOUT_MS,
  );
  if (!got || got.status !== 200) {
    downUntil = Date.now() + PLUGIN_LOOKUP_COOLDOWN_MS;
    return [];
  }
  const items = (got.body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items
    .filter((i): i is { title: string; content: string; authority: string; url?: unknown } => !!i && typeof i === 'object' && isText(i.title) && isText(i.content) && isText(i.authority))
    .slice(0, PLUGIN_LOOKUP_MAX_ITEMS)
    .map((i) => ({
      content: i.content.slice(0, PLUGIN_LOOKUP_MAX_CHARS),
      heading: null,
      title: i.title.slice(0, 200),
      authority: i.authority.slice(0, 80),
      resource_type: 'plugin data',
      source_url: webLink(i.url),
      effective_from: null,
      scope: 'platform',
    }));
}
