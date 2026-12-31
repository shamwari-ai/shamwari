/**
 * CORS for browser callers of the gateway, so the Shamwari Chat web app on
 * shamwari.ai can call api.shamwari.ai. Without it every browser request dies at
 * the preflight, which looks like "offline" to the person using it.
 *
 * Deliberately narrow:
 *  - An exact-match allowlist of origins (`CORS_ORIGINS`, comma separated). Never
 *    `*`, never `null`, and an origin is never reflected unless it is on the list.
 *    Unset means the Shamwari sites; set but empty means NO origins, so CORS can
 *    be switched off by configuration.
 *  - Only the chat endpoints (`/v1/chat/completions` and `/v1/responses`, which
 *    runs the same chat path), `/v1/projects/repositories` and
 *    `/v1/projects/github/*`, which the project page calls, `/v1/usage`, which the usage page reads,
 *    `/v1/profile/missing`, for the "Complete your profile" row, `/v1/models`, which the model picker reads, and `/v1/conversations`, where the app saves chats, are touched:
 *    they alone answer a preflight and carry
 *    CORS headers on their responses. The ground, SMS and USSD endpoints and
 *    /health are exactly as before, so a page cannot read their responses.
 *  - No credentials: callers send a Bearer key in a header, not a cookie, so
 *    `Access-Control-Allow-Credentials` is never set.
 *  - This widens who may READ a response in a browser. It does not authenticate
 *    anyone and does not touch the scope gate: a personal-scope request is still
 *    refused with 409 exactly as before (CLAUDE.md rule 1).
 */
import { GITHUB_PATHS } from './repositories';
import { isSavedChatsPath } from './saved-chats';
import type { Env } from './types';

// The app origin only. The marketing site (www) makes no API calls, so it is not listed.
export const DEFAULT_CORS_ORIGINS = ['https://shamwari.ai'];

/**
 * Request headers a browser may send. `x-shamwari-channel` marks traffic that is
 * never kept as training material (gateway/src/index.ts). A page that sets it can
 * only withhold its own traffic from training, never add to it, so allowing it is
 * the conservative direction.
 */
const ALLOW_HEADERS = 'authorization, content-type, idempotency-key, x-shamwari-channel, x-shamwari-audio-scope, x-shamwari-audio-consent';

/**
 * Response headers the page may read. Without `Retry-After` a browser hides it,
 * so the app cannot say how long to wait (the gateway sends it on 503, on the
 * in-progress 409 and on a signed-in person's 429). `Idempotent-Replayed` tells a caller that
 * a retry was answered from the stored first answer rather than run again.
 */
const EXPOSE_HEADERS = 'Retry-After, Idempotent-Replayed';

/** The chat endpoint, Open Responses (the same chat path in another wire shape), and what the project page asks about repositories. */
const POST_PATHS = new Set(['/v1/transcribe', '/v1/chat/completions', '/v1/responses', '/v1/projects/repositories', '/v1/plugins/read', ...GITHUB_PATHS]);
/** What the signed-in person has used (the usage page), the models they may choose (the picker), what their profile lacks, and the plugins we checked. */
const GET_PATHS = new Set(['/v1/usage', '/v1/models', '/v1/profile/missing', '/v1/plugins/checked']);
export const CORS_PATHS = new Set([...POST_PATHS, ...GET_PATHS]);

const normalise = (o: string): string => {
  // Strip trailing slashes with a linear scan; a /\/+$/ regex backtracks quadratically on a
  // long run of slashes (CodeQL js/polynomial-redos).
  const t = o.trim();
  let end = t.length;
  while (end > 0 && t.charCodeAt(end - 1) === 47) end--;
  return t.slice(0, end);
};

export function allowedOrigins(env: Pick<Env, 'CORS_ORIGINS'>): string[] {
  if (env.CORS_ORIGINS === undefined) return DEFAULT_CORS_ORIGINS;
  return env.CORS_ORIGINS.split(',').map(normalise).filter((o) => o && o !== '*' && o !== 'null');
}

/** The origin to echo, or null. Exact match only. */
export function corsOrigin(req: Request, env: Pick<Env, 'CORS_ORIGINS'>): string | null {
  const origin = req.headers.get('Origin');
  if (!origin || origin === '*' || origin === 'null') return null;
  return allowedOrigins(env).includes(origin) ? origin : null;
}

const pathOf = (req: Request): string => new URL(req.url).pathname;
const onChatPath = (req: Request): boolean => CORS_PATHS.has(pathOf(req)) || isSavedChatsPath(pathOf(req));

function methodsFor(path: string): string {
  if (isSavedChatsPath(path)) return 'GET, POST, PATCH, DELETE, OPTIONS';
  return GET_PATHS.has(path) ? 'GET, OPTIONS' : 'POST, OPTIONS';
}

/** Answer a browser preflight for the chat endpoint; null means "not a preflight we handle". */
export function preflight(req: Request, env: Pick<Env, 'CORS_ORIGINS'>): Response | null {
  if (req.method !== 'OPTIONS' || !onChatPath(req)) return null;
  // A real preflight names its origin and the method it wants. Anything else is
  // not CORS traffic and is left to the router, as before.
  if (!req.headers.has('Origin') || !req.headers.has('Access-Control-Request-Method')) return null;
  const origin = corsOrigin(req, env);
  // A disallowed origin gets a bare 204 with no allow headers: the browser then
  // blocks the real request, which is the intended outcome.
  if (!origin) return new Response(null, { status: 204, headers: { Vary: 'Origin' } });
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': methodsFor(pathOf(req)),
      'Access-Control-Allow-Headers': ALLOW_HEADERS,
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    },
  });
}

/**
 * Add the response headers a browser needs, for the chat endpoint and an allowed
 * origin only. `Vary: Origin` goes on every chat response so a shared cache can
 * never hand one origin's variant to another.
 */
export function withCors(req: Request, env: Pick<Env, 'CORS_ORIGINS'>, res: Response): Response {
  if (!onChatPath(req)) return res;
  const origin = corsOrigin(req, env);
  // A Response from fetch() has immutable headers, so build a new one.
  const out = new Response(res.body, res);
  out.headers.append('Vary', 'Origin');
  if (origin) {
    out.headers.set('Access-Control-Allow-Origin', origin);
    out.headers.set('Access-Control-Expose-Headers', EXPOSE_HEADERS);
  }
  return out;
}
