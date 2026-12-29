import {
  AUTH_CALLBACK,
  AUTH_LOGIN,
  AUTH_ROUTES,
  LEGACY_ROUTES,
  SESSION_COOKIE,
  clearSessionCookies,
  handle,
  legacyRedirect,
  findSession,
  readCookie,
  type Deps,
  type RefreshResult,
} from './session';
import { rootResponse } from './root';
import { gate, isGated, unavailable } from './gate';
import { SIGNALS_PATH, signals, type Dataset } from './signals';
import { makePort, secret, type Port, type WorkerEnv } from './workos-port';

export { SessionRefresh } from './refresh-do';

/**
 * Entry point of the `shamwari-app` Worker. It runs first for the root, for the sign-in routes at the root (/auth/*,
 * /callback), for everything under /chat/ including the build output in /chat/_astro/, and for the app's old address
 * /lite/ (`assets.run_worker_first`, app/wrangler.jsonc): the sign-in routes are answered here, /lite/ is redirected to
 * /chat/ (liteRedirect), and every other path is passed through the gate (gate.ts), which serves the static asset only
 * to someone with a session (or, for the short public list, to anyone). Signed-out visitors at the root go straight to
 * sign-in; signed-in ones are sent to the app.
 */
interface Ctx {
  waitUntil(p: Promise<unknown>): void;
}

/** The static assets binding (`assets.binding` in app/wrangler.jsonc). */
export interface AssetsBinding {
  fetch(req: Request): Promise<Response>;
}
export type Env = WorkerEnv & { ASSETS?: AssetsBinding; PRODUCT?: Dataset };

/** The sign-in paths: the root routes, and the old /lite/ ones kept for a release (redirected or answered in place).
 *  Besides these and the root, only /chat and /lite (and everything under them) reach this Worker on purpose:
 *  `assets.run_worker_first`. test/worker/root.test.ts fails if this and app/wrangler.jsonc disagree. */
export const SESSION_PATHS = new Set([...AUTH_ROUTES, ...LEGACY_ROUTES]);

/** The app's path, and its address until 2026-11-18. */
export const APP_PREFIX = '/chat/';
export const OLD_PREFIX = '/lite/';
/** The old address of the service worker. It is served (the retiring worker, scripts/post-build.mjs), never redirected:
 *  a browser refuses a redirected service worker script, so the old worker would stay in charge for good. */
export const OLD_SW = '/lite/sw.js';

/**
 * The app moved from /lite/ to /chat/ (owner decision, 2026-11-18, docs/chat-app.md). For one release /lite and every path
 * under /lite/ answer 301 to the same path under /chat/, with the query kept, EXCEPT the old sign-in addresses (session.ts
 * keeps their own behaviour) and the old service worker (served as the retiring worker). Not cached (`no-store`), so a
 * rollback of this Worker is not undone by a redirect a browser kept. null: not an old /lite/ address to redirect.
 */
export function liteRedirect(req: Request): Response | null {
  const url = new URL(req.url);
  const p = url.pathname;
  if (p !== '/lite' && !p.startsWith(OLD_PREFIX)) return null;
  if (p === OLD_SW || SESSION_PATHS.has(p)) return null;
  // Built by concatenation onto /chat/, never resolved against a base, so the target is always under /chat/.
  const rest = p === '/lite' ? '' : p.slice(OLD_PREFIX.length);
  return new Response(null, {
    status: 301,
    headers: { Location: `${APP_PREFIX}${rest}${url.search}`, 'Cache-Control': 'no-store' },
  });
}

function randomState(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** One session check per Worker environment, not one per file: a page load asks the gate for the page and every script. */
const ports = new WeakMap<object, Promise<Port>>();
function portFor(env: Env): Promise<Port> {
  let p = ports.get(env);
  if (!p) {
    p = makePort(env);
    ports.set(env, p);
    // A port that could not be built (a secret not bound yet) is not kept: the next request tries again.
    p.catch(() => ports.delete(env));
  }
  return p;
}

/**
 * The root. Someone with no session cookie goes straight to sign-in without any WorkOS call (so the root works with the
 * sign-in secrets unbound, up to the redirect); one with a cookie that is no longer a session is sent there too, with
 * the cookie cleared; anyone else is sent to the app by connection quality (root.ts). If the session cannot be checked
 * (a fault, secrets unbound) the visitor is still sent on to the app: the app's own gate decides, and it fails closed.
 */
async function root(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return rootResponse(req); // 405
  const toSignIn = (clearCookies: boolean): Response => {
    const h = new Headers({ Location: AUTH_LOGIN, 'Cache-Control': 'no-store', Vary: 'Cookie' });
    if (clearCookies) for (const c of clearSessionCookies()) h.append('Set-Cookie', c);
    return new Response(null, { status: 302, headers: h });
  };
  const sealed = readCookie(req, SESSION_COOKIE);
  if (!sealed) return toSignIn(false);
  try {
    if ((await findSession(await portFor(env), req))?.checked.status === 'invalid') return toSignIn(true);
  } catch (err) {
    // Could not tell (see above). Said in the logs, message only: never the request, cookies or tokens.
    console.error('root session check failed:', err instanceof Error ? err.message : 'unknown error');
  }
  return rootResponse(req);
}

export default {
  async fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    const pathname = new URL(req.url).pathname;
    if (pathname === '/') return root(req, env);
    // The old /lite/ sign-in addresses are redirects: no secrets, no WorkOS.
    const legacy = legacyRedirect(req);
    if (legacy) return legacy;
    // The rest of the old /lite/ address goes to /chat/ (the old token route is answered below, as /auth/token).
    const moved = liteRedirect(req);
    if (moved) return moved;
    // The retiring service worker for the old address: public, like the app's own sw.js, and never gated.
    if (pathname === OLD_SW) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' } });
      return env.ASSETS ? env.ASSETS.fetch(req) : unavailable();
    }
    // `/chat` (no slash) goes to `/chat/`, with its query.
    if (pathname === '/chat') {
      return new Response(null, { status: 301, headers: { Location: `${APP_PREFIX}${new URL(req.url).search}`, 'Cache-Control': 'no-store' } });
    }
    // The one thing the page may POST under /chat/: a count, with no person in it (signals.ts).
    if (pathname === SIGNALS_PATH) {
      return signals(req, {
        dataset: env.PRODUCT,
        now: Date.now,
        signedIn: async () => {
          const status = (await findSession(await portFor(env), req))?.checked.status;
          if (status === 'unavailable') throw new Error('session check unavailable');
          return status === 'valid' || status === 'expired';
        },
      });
    }
    // Under /chat/ and not a sign-in route: the gate decides. Anything else that reached here is a
    // path with no asset and no route: a plain 404, decided before sign-in is touched, so a missing page is
    // never answered with a 503 "unavailable" when the sign-in secrets are unbound.
    const session = SESSION_PATHS.has(pathname);
    const gated = isGated(pathname) && !session;
    if (!gated && !session) {
      return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
    }
    if (gated) {
      const assets = env.ASSETS;
      if (!assets) return unavailable(); // no way to serve the page: fail closed, never open
      // The session check is built only when a path needs it: the public pages (privacy, manifest, icons, the
      // service worker, the stylesheets) must not go down with the sign-in secrets. If building it fails the gate
      // answers 503 for the gated page (fail closed); it never serves one.
      return gate(req, {
        check: async (sealed) => (await portFor(env)).check(sealed),
        asset: (r) => assets.fetch(r),
      });
    }
    try {
      const port = await makePort(env);
      const deps: Deps = {
        port,
        now: Date.now,
        randomState,
        cookieKey: async () => (await secret(env.COOKIE_PASSWORD)) ?? '',
        waitUntil: (p) => ctx.waitUntil(p),
        async refresh(sid, sealed): Promise<RefreshResult> {
          const ns = env.SESSION_REFRESH;
          if (!ns) return port.refresh(sealed); // local development without the Durable Object
          const res = await ns.get(ns.idFromName(sid)).fetch(
            new Request('https://session/refresh', {
              method: 'POST',
              body: JSON.stringify({ sealed }),
            }),
          );
          if (!res.ok) return { status: 'retry' };
          return (await res.json()) as RefreshResult;
        },
      };
      return await handle(req, deps);
    } catch (err) {
      // Misconfiguration (a secret not bound yet) or an unexpected fault. Say so in the logs, with
      // the message only (never the request, cookies or tokens), and do not touch the cookie.
      console.error('session worker failed:', err instanceof Error ? err.message : 'unknown error');
      // Sign-in itself does NOT redirect back to the app on failure from here: the gate would send it straight
      // back to sign-in, a loop. It answers 503 with a Retry-After, like the two JSON routes.
      if (req.method === 'GET' && (pathname === AUTH_LOGIN || pathname === AUTH_CALLBACK)) {
        return unavailable();
      }
      return new Response(JSON.stringify({ error: 'unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Retry-After': '30' },
      });
    }
  },
};
