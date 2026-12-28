import type limits from '../usage-limits.json';
import type { AuthContext, Env } from './types';

export type PlanName = keyof typeof limits.plans;

/** The host is ignored by a service binding. `.internal` resolves nowhere. */
const PLAN_URL = 'https://servers-api.internal/v1/events/me/plan';
/** The wait is before the answer, so it is short. */
const TIMEOUT_MS = 1_500;
const KEEP_MS = 10 * 60_000;
/** A plan that could not be read is asked for again after this long, not on every question. */
const RETRY_MS = 60_000;
/** Someone at a limit may have just moved to a bigger plan, so theirs is read again once it is this old. */
export const RECHECK_MS = 15_000;
const MOST_KEPT = 5_000;

interface Held {
  plan: PlanName | null;
  /** When it was read. */
  at: number;
}
const held = new Map<string, Held>();

/** For tests: forget every plan. */
export function resetPlans(): void {
  held.clear();
}

const known = (plan: unknown): plan is PlanName => plan === 'free' || plan === 'plus' || plan === 'pro';

/**
 * The person's global Mukoko plan, or null when it is not known.
 *
 * The Servers API holds it, and answers for the person whose sign-in this is and for nobody else. No key goes
 * with it: the binding's `props` name this gateway (wrangler.jsonc).
 *
 * Null is not Free. A limit stops someone only when their plan is known, so that a paying member is never held
 * to the Free amounts (docs/usage-limits.md). A Custom plan is null too: its amounts are agreed one by one, and
 * none are written down here. Never throws.
 *
 * Kept in memory for ten minutes, under the person's id; the sign-in itself is never kept. `atMost` asks for an
 * answer no older than that.
 */
export async function planOf(
  env: Env,
  auth: AuthContext,
  signIn: string | undefined,
  atMost = KEEP_MS,
): Promise<PlanName | null> {
  if (!env.SERVERS_API || !signIn) return null;
  const now = Date.now();
  const last = held.get(auth.ownerEntityId);
  if (last && now - last.at < Math.min(atMost, last.plan === null ? RETRY_MS : KEEP_MS)) return last.plan;

  let plan: PlanName | null = null;
  try {
    const res = await env.SERVERS_API.fetch(PLAN_URL, {
      headers: { Authorization: `Bearer ${signIn}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const name = ((await res.json()) as { plan?: unknown } | null)?.plan;
      if (known(name)) plan = name;
    } else {
      await res.body?.cancel();
      // The status only: the body could say who was asked about.
      console.warn('plan not read', res.status);
    }
  } catch (e) {
    console.warn('plan not read', e instanceof Error ? e.name : 'error');
  }
  held.delete(auth.ownerEntityId);
  held.set(auth.ownerEntityId, { plan, at: now });
  if (held.size > MOST_KEPT) held.delete(held.keys().next().value!);
  return plan;
}
