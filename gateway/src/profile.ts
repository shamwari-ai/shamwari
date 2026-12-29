import type { Env } from './types';

/** The host is ignored by a service binding. `.internal` resolves nowhere. */
const MISSING_URL = 'https://servers-api.internal/v1/identity/person/me/profile/missing';
const TIMEOUT_MS = 5_000;
/** A field's name, never a value. */
const FIELD = /^[a-z][a-z_]{0,39}$/;
const MOST_FIELDS = 20;

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * `GET /v1/profile/missing`: which details a signed-in person has still to give Mukoko, for the "Complete your profile" row
 * (site/src/chat/profile-card.ts). `{"missing": ["family_name", "username"]}`, and an empty list when there are none.
 *
 * The Servers API decides who may have an answer and answers for the person whose sign-in this is, and for nobody else. No key goes
 * with it: the binding's `props` name this gateway (wrangler.jsonc). Only names of fields come back, and only those are passed on.
 * A 404 means there is nothing to show this person. Nothing is kept or logged but the status.
 */
export async function missingFromProfile(env: Env, signIn: string | undefined): Promise<Response> {
  if (!env.SERVERS_API || !signIn) return json({ error: 'not_available' }, 404);
  try {
    const res = await env.SERVERS_API.fetch(MISSING_URL, {
      headers: { Authorization: `Bearer ${signIn}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const missing = ((await res.json()) as { missing?: unknown } | null)?.missing;
      if (Array.isArray(missing) && missing.length <= MOST_FIELDS && missing.every((f) => typeof f === 'string' && FIELD.test(f))) return json({ missing }, 200);
      console.warn('profile not read', 'unknown answer');
    } else {
      await res.body?.cancel();
      if (res.status === 404) return json({ error: 'not_available' }, 404);
      console.warn('profile not read', res.status);
    }
  } catch (e) {
    console.warn('profile not read', e instanceof Error ? e.name : 'error');
  }
  return json({ error: 'profile_unavailable' }, 503);
}
