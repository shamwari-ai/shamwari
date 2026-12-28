import type limits from '../usage-limits.json';
import type { AuthContext } from './types';

export type PlanName = keyof typeof limits.plans;

/**
 * The person's global Mukoko plan, or null when it is not known.
 *
 * Always null for now: the plan is held by the Servers API, which does not yet answer the gateway for a person's
 * sign-in alone. Null is not Free. A limit stops someone only when their plan is known, so that a paying member
 * is never held to the Free amounts (docs/usage-limits.md).
 */
export async function planOf(_auth: AuthContext): Promise<PlanName | null> {
  return null;
}
