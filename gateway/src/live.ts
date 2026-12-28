import type { Env, GroundChunk, Message } from './types';
import { withTimeout } from './timeout';

/**
 * Live facts from our own services (weather first), through the private Worker `shamwari-live` (workers/live).
 *
 * That Worker decides whether a question is for one of the services and asks it; this only carries the question
 * there and the answer back. It gets the last question and the one before it, and nothing else: no person's id,
 * sign-in, saved chat or earlier answers. `ground()` calls it only where a cloud provider may see the question,
 * so a personal question is never sent.
 *
 * An answer never depends on it: without the binding, or when it is slow or failing, chat goes on as before.
 */

/** The Worker's own limit per service is 1.5 s, so its "could not be checked" note still arrives in time. */
export const LIVE_TIMEOUT_MS = 1_800;
export const LIVE_COOLDOWN_MS = 30_000;
/** A longer text is pasted work, not a question for one of these services. It is not sent. */
export const LIVE_MAX_QUESTION = 300;
export const LIVE_MAX_ITEMS = 6;
export const LIVE_MAX_CHARS = 2_000;

export interface LiveFacts {
  chunks: GroundChunk[];
  /** What the model must know when a service was needed and had no answer, such as "ask which town". */
  notes: string[];
}

let downUntil = 0;
export function resetLiveBreaker(): void {
  downUntil = 0;
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const webLink = (v: unknown): string | null => (isText(v) && v.startsWith('https://') ? v : null);

/** Never throws. */
export async function askLive(env: Env, messages: Message[]): Promise<LiveFacts> {
  const none: LiveFacts = { chunks: [], notes: [] };
  if (!env.LIVE || Date.now() < downUntil) return none;
  const asked = messages.filter((m) => m.role === 'user').map((m) => m.content);
  const question = asked.at(-1);
  if (!question?.trim() || question.length > LIVE_MAX_QUESTION) return none;
  const previous = asked.at(-2);
  try {
    const read = async () => {
      const res = await env.LIVE!.fetch('https://shamwari-live/v1/live', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, ...(previous && previous.length <= LIVE_MAX_QUESTION ? { previous } : {}) }),
        signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`http_${res.status}`);
      return (await res.json()) as { items?: Record<string, unknown>[]; notes?: unknown[] };
    };
    const got = await withTimeout(read(), LIVE_TIMEOUT_MS, 'live');
    const items = Array.isArray(got.items) ? got.items : [];
    return {
      chunks: items
        .filter((i) => isText(i?.title) && isText(i.content) && isText(i.authority))
        .slice(0, LIVE_MAX_ITEMS)
        .map((i) => ({
          content: (i.content as string).slice(0, LIVE_MAX_CHARS),
          heading: null,
          title: i.title as string,
          authority: i.authority as string,
          resource_type: 'live data',
          source_url: webLink(i.url),
          effective_from: null,
          scope: 'platform',
        })),
      notes: (Array.isArray(got.notes) ? got.notes : []).filter(isText).slice(0, LIVE_MAX_ITEMS),
    };
  } catch (e) {
    downUntil = Date.now() + LIVE_COOLDOWN_MS;
    console.warn('live services unavailable', e instanceof Error ? e.message : 'error');
    return none;
  }
}
