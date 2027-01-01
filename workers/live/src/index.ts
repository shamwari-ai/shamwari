import type { Env, LiveAnswer, LiveQuestion, LiveService } from './types';
import { events } from './events';
import { kweli } from './kweli';
import { news, refresh } from './news';
import { weather } from './weather';
import { weatherForEvents } from './weather-for-events';

/** Each one is asked only when the question is for it. Add the next service here. */
export const SERVICES: readonly LiveService[] = [weather, events, weatherForEvents, kweli, news];

/** The gateway caps a question well above this; past it a question is not one of ours. */
const MAX_BODY = 16_384;
const NOTHING: LiveAnswer = { items: [], notes: [] };

/** One service under its own limit. It never throws and never holds up another. */
async function ask(service: LiveService, q: LiveQuestion, env: Env): Promise<LiveAnswer> {
  const run = service.plan(q);
  if (!run) return NOTHING;
  const signal = AbortSignal.timeout(service.timeoutMs);
  const late = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true }));
  try {
    return await Promise.race([run(env, signal), late]);
  } catch (e) {
    // The service's name and the kind of fault only: never the question or the place.
    console.warn('live service unavailable', service.name, e instanceof Error ? e.message : 'error');
    return { items: [], notes: service.unavailable ? [service.unavailable] : [] };
  }
}

export async function answer(q: LiveQuestion, env: Env, services = SERVICES): Promise<LiveAnswer> {
  const all = await Promise.all(services.map((s) => ask(s, q, env)));
  const found = new Set(services.filter((_, i) => all[i]!.items.length > 0).map((s) => s.name));
  const kept = all.filter((_, i) => !services[i]!.onlyWith || found.has(services[i]!.onlyWith!));
  return { items: kept.flatMap((a) => a.items), notes: kept.flatMap((a) => a.notes) };
}

function parse(text: string): LiveQuestion | null {
  try {
    const b = JSON.parse(text) as Partial<LiveQuestion> | null;
    if (!b || typeof b.question !== 'string' || !b.question.trim()) return null;
    if (b.previous !== undefined && typeof b.previous !== 'string') return null;
    return { question: b.question, ...(b.previous ? { previous: b.previous } : {}) };
  } catch {
    return null;
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname === '/health') return Response.json({ ok: true, services: SERVICES.map((s) => s.name) });
    if (pathname !== '/v1/live') return Response.json({ error: 'not_found' }, { status: 404 });
    if (req.method !== 'POST') return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { Allow: 'POST' } });
    const text = await req.text();
    const q = text.length <= MAX_BODY ? parse(text) : null;
    if (!q) return Response.json({ error: 'invalid_request' }, { status: 400 });
    return Response.json(await answer(q, env), { headers: { 'Cache-Control': 'no-store' } });
  },

  /** Collects the headlines ahead of time. A failure shows as a failed run and is tried again at the next one. */
  async scheduled(_: ScheduledController, env: Env): Promise<void> {
    await refresh(env);
  },
};
