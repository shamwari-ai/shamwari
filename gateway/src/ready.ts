import type { Env } from './types';

/** The Servers API's own readiness, asked over the service binding. It says yes only when its data store answers. */
const READY_URL = 'https://api.nyuchiservers.com/ready';
const TIMEOUT_MS = 5_000;
/** The route is public, so an answer is kept for a short time: calling it a lot cannot turn into a lot of calls behind it. */
const KEEP_MS = 10_000;

let last: { ready: boolean; at: number } | null = null;

/** For tests: forget the last answer. */
export function resetReady(): void {
  last = null;
}

/**
 * Can people's plans, chats and usage be reached from here? Only yes or no: the reason goes to the logs. Never throws.
 *
 * The production check (.github/workflows/smoke-production.yml) reads this and not the Servers API's public address, because
 * bot protection there gives GitHub's machines a challenge page. It also tests more: the private link this gateway really uses.
 */
export async function serversApiReady(env: Env): Promise<boolean> {
  if (!env.SERVERS_API) return false;
  const now = Date.now();
  if (last && now - last.at < KEEP_MS) return last.ready;
  let ready = false;
  try {
    // No Authorization header: the edge checks any it is given.
    const res = await env.SERVERS_API.fetch(READY_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.ok) ready = ((await res.json()) as { status?: unknown } | null)?.status === 'ready';
    else await res.body?.cancel();
    if (!ready) console.warn('servers api not ready', res.status);
  } catch (e) {
    console.warn('servers api not ready', e instanceof Error ? e.name : 'error');
  }
  last = { ready, at: now };
  return ready;
}
