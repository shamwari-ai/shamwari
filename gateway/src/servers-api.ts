import type { Env } from './types';

/**
 * The Nyuchi Servers API over its service binding, so a call never leaves Cloudflare.
 *
 * It wants two things on every call: the internal key, and a token that carries the same scope.
 * The token lasts an hour, so it cannot be a stored secret: the gateway trades the key for one
 * at the Nyuchi API and keeps it in memory until shortly before it expires.
 */
const SCOPE = 'servers:shamwari';
const TOKEN_TIMEOUT_MS = 5000;
/** Replace a token this long before it expires, so none expires on the way. */
const RENEW_EARLY_MS = 60_000;
/** The host is ignored by a service binding. `.internal` resolves nowhere. */
const ORIGIN = 'https://servers-api.internal';

let held: { key: string; token: string; until: number } | null = null;

/** For tests: forget the token. */
export function resetServersToken(): void {
  held = null;
}

/** True once the owner has set the key. Until then callers keep using Core. */
export function serversApiReady(env: Env): boolean {
  return Boolean(env.SERVERS_API && env.SERVERS_API_INTERNAL_KEY && env.NYUCHI_API_URL);
}

async function token(env: Env, key: string): Promise<string> {
  if (held && held.key === key && Date.now() < held.until) return held.token;
  const dot = key.indexOf('.');
  const res = await fetch(`${env.NYUCHI_API_URL!.replace(/\/$/, '')}/v1/auth/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: key.slice(0, dot),
      client_secret: key.slice(dot + 1),
      scope: SCOPE,
    }),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  // The status only: the body could echo what was sent.
  if (!res.ok) throw new Error(`servers api token ${res.status}`);
  const r = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof r.access_token !== 'string' || typeof r.expires_in !== 'number') {
    throw new Error('servers api token malformed');
  }
  held = { key, token: r.access_token, until: Date.now() + r.expires_in * 1000 - RENEW_EARLY_MS };
  return held.token;
}

/** One JSON POST. Throws when no token can be had or nothing answers. */
export async function serversPost(
  env: Env,
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<Response> {
  const key = env.SERVERS_API_INTERNAL_KEY!.trim();
  const res = await env.SERVERS_API!.fetch(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await token(env, key)}`,
      'x-nyuchi-internal-key': key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  // Refused: the next call, not this one, asks for a new token.
  if (res.status === 401) held = null;
  return res;
}
