import { AUTH_LOGIN, clearSessionCookies, readCookies, SESSION_COOKIE, type CheckResult } from './session';

/**
 * The gate in front of the light chat.
 *
 * Nothing under /chat/ (and none of the app's scripts) is served to someone with no session. An
 * unauthenticated request for the page goes straight to the AuthKit hosted sign-in
 * (/auth/login); it never sees a shell with a login button on it.
 *
 * PUBLIC is the whole list of what is served without a session, and nothing else is. Each entry
 * holds no app content and no messages:
 *  - the privacy statement (it has to be readable before someone agrees to sign in),
 *  - the web app manifest, the four install icons and the service worker (installability),
 *  - the two icons the pages link to, and the stylesheets the privacy page is drawn with.
 * The app's HTML shell and its scripts are NOT here. test/worker/gate.test.ts fails if this list
 * changes without that test changing with it.
 *
 * What this does NOT cover, on purpose: a device that has signed in has the service worker, and the service
 * worker answers /chat/ from its cache so the chat opens with no network (offline mode). On that device the
 * shell is shown without asking this Worker; the page then asks /auth/token and a 401 means the session
 * is over. Sending that case to sign-in (instead of showing the in-page sign-in) is a client change that comes
 * after the drawer and sign-in changes in #188. The service worker's own install and update also need a
 * session, because they fetch the gated shell: while signed out an update fails and the old worker stays.
 */
export const PUBLIC_EXACT: readonly string[] = [
  '/chat/disclaimer',
  '/chat/disclaimer/',
  '/chat/manifest.webmanifest',
  '/chat/sw.js',
  '/chat/icons/icon-192.png',
  '/chat/icons/icon-512.png',
  '/chat/icons/maskable-512.png',
  '/chat/icons/apple-touch-icon.png',
];
/** Build output stylesheets: /chat/_astro/<name>.<hash>.css and nothing else under /chat/_astro/ (scripts there are gated). */
const PUBLIC_STYLESHEET = /^\/chat\/_astro\/[A-Za-z0-9._-]+\.css$/;

export const isPublic = (pathname: string): boolean => PUBLIC_EXACT.includes(pathname) || PUBLIC_STYLESHEET.test(pathname);

/**
 * Everything this Worker gates: the chat and the build output its page loads, all under /chat/. The sign-in routes
 * are NOT under /chat/ (they are at the root: session.ts AUTH_ROUTES), and the session cookie is Path=/, so it reaches
 * every gated path. The old /lite/ address is not gated: it only redirects to /chat/ (worker/index.ts).
 */
export const GATED_PREFIXES: readonly string[] = ['/chat/'];
export const isGated = (pathname: string): boolean => GATED_PREFIXES.some((p) => pathname.startsWith(p));

/** Build output, named by content hash: /chat/_astro/<name>.<hash>.<ext>. */
const HASHED = /^\/chat\/_astro\/[A-Za-z0-9._-]+\.[A-Za-z0-9_-]{6,}\.(js|css|woff2)$/;

/** Where GitHub sends a person back to (src/chat/github-return.ts). It is the app itself, which takes the code out of the address. */
export const GITHUB_RETURN = '/chat/github/';
const SHELL = new Set(['/chat/', '/chat/index.html', GITHUB_RETURN]);

export interface GateDeps {
  /** Unseal the session cookie and say whether it is a session. */
  check(sealed: string): Promise<CheckResult>;
  /** The static asset for this request (the Workers `ASSETS` binding). */
  asset(req: Request): Promise<Response>;
}

const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
/** The failure page is not served by the static assets, so it carries its own policy: it loads and runs nothing but its own icons (img-src 'self'). */
const pageOnly = { 'Content-Security-Policy': "default-src 'none'; img-src 'self'; base-uri 'none'; form-action 'none'", 'Content-Language': 'en' };


/** What a failed sign-in shows. It is not the app, and it does not redirect back into sign-in (that would loop). */
const FAILED_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign-in failed</title><link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48"><link rel="icon" type="image/png" href="/favicon.png" sizes="256x256"><link rel="apple-touch-icon" href="/apple-touch-icon.png"></head><body><main><h1>We could not sign you in</h1><p>Please try again.</p><p><a href="/auth/login">Try again</a></p></main></body></html>`;

export function failedPage(status = 401): Response {
  return new Response(FAILED_PAGE, {
    status,
    headers: { ...noStore, ...pageOnly, 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/** 503 for when the gate cannot decide (secrets not bound, WorkOS unreachable). It fails closed: the page is not served. */
export function unavailable(): Response {
  return new Response('Sign-in is unavailable. Please try again shortly.', {
    status: 503,
    headers: { ...noStore, 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30' },
  });
}

export async function gate(req: Request, deps: GateDeps): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { ...noStore, Allow: 'GET, HEAD' } });
  }
  const url = new URL(req.url);
  if (isPublic(url.pathname)) return deps.asset(req);

  const denied = (clear: boolean): Response => {
    const headers = new Headers(noStore);
    if (clear) for (const c of clearSessionCookies()) headers.append('Set-Cookie', c);
    // The page goes to sign-in. A script, or anything else, is simply refused: redirecting a
    // subresource to an HTML page would only be a confusing error. A page that arrives here with
    // the failure marker stops, rather than being sent round the same loop again.
    if (SHELL.has(url.pathname) && url.searchParams.get('signin') !== 'failed') {
      headers.set('Location', AUTH_LOGIN);
      return new Response(null, { status: 302, headers });
    }
    if (SHELL.has(url.pathname)) {
      const res = failedPage();
      if (clear) for (const c of clearSessionCookies()) res.headers.append('Set-Cookie', c);
      return res;
    }
    return new Response('Sign in to continue.', { status: 401, headers });
  };

  // More than one copy can be sent while an old Path=/lite/ cookie and the new Path=/ one coexist: the first that is not
  // plainly invalid decides, so a spent old copy never turns away a good new one.
  const copies = readCookies(req, SESSION_COOKIE);
  if (!copies.length) return denied(false);

  let checked: CheckResult = { status: 'invalid' };
  try {
    for (const sealed of copies) {
      checked = await deps.check(sealed);
      if (checked.status !== 'invalid') break;
    }
  } catch {
    return unavailable();
  }
  if (checked.status === 'invalid') return denied(true);
  if (checked.status === 'unavailable') return unavailable();

  // 'valid' or 'expired': there is a session. An expired access token is renewed by /auth/token
  // when the page asks for it, so it is not a reason to turn the page away.
  // The user may have finished a different login while this callback was pending. Its failure marker
  // must not linger on a verified session. Never do this for an unverified or absent cookie, and
  // do not touch the GitHub handover query.
  if ((url.pathname === '/chat/' || url.pathname === '/chat/index.html') && url.searchParams.get('signin') === 'failed') {
    return new Response(null, { status: 302, headers: { ...noStore, Location: '/chat/', Vary: 'Cookie' } });
  }
  // The shell under another name, asked for without the query, which is GitHub's code.
  const res = await deps.asset(url.pathname === GITHUB_RETURN ? new Request(new URL('/chat/', url), { method: req.method, headers: req.headers }) : req);
  const out = new Response(res.body, res);
  // Never kept by a shared cache. The page is revalidated every time; a build-output file has a content hash in
  // its name, so the browser may keep it for good (the policy _headers sets for /chat/_astro/, minus `public`).
  // The address GitHub sends people back to holds a one-time code, so nothing keeps that page at all.
  out.headers.set(
    'Cache-Control',
    url.pathname === GITHUB_RETURN ? 'no-store' : HASHED.test(url.pathname) ? 'private, max-age=31536000, immutable' : 'private, no-cache',
  );
  out.headers.append('Vary', 'Cookie');
  return out;
}
