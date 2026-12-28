import type { Env } from './types';

/**
 * The Nyuchi Servers API over its service binding, so a call never leaves Cloudflare.
 *
 * No key and no token. The binding's `props` in wrangler.jsonc name this gateway, and Cloudflare
 * lets only somebody who can deploy to the account set them, so the Servers API can trust the
 * name. It opens one route to it, the sink (nyuchi-servers-api, docs/edge-front-door.md).
 *
 * A person's own sign-in token is not used here: the queue runs after the chat, when the token may
 * have expired, and a token never goes into a queue message. The records carry the person id that
 * was read from the checked token when they chatted.
 */

/** The host is ignored by a service binding. `.internal` resolves nowhere. */
const ORIGIN = 'https://servers-api.internal';

/** One JSON POST. Throws when nothing answers in time. */
export function serversPost(
  binding: NonNullable<Env['SERVERS_API']>,
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<Response> {
  return binding.fetch(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}
