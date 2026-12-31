/**
 * The session Worker's request handler: sign-in for Shamwari Chat.
 *
 * It holds what the page must never hold. The WorkOS refresh token lives only
 * inside a sealed, HttpOnly cookie (encrypted by the WorkOS SDK with a key only
 * this Worker has); the page receives the short-lived ACCESS token, the person's
 * own name and email when Settings asks for them, and nothing else. There is no custom PKCE, token-refresh or sealing code here: that is the
 * WorkOS SDK, behind the `AuthKitPort` below (workos-port.ts). This file is the
 * HTTP shape and the rules, and is tested against a fake port.
 *
 * Routes. They are at the ROOT of the origin, not under the app's path (/chat/, and /lite/ before 2026-11-18), so a
 * change of the app's path never moves sign-in, and there is one session cookie (Path=/). test/worker/session.test.ts and
 * root.test.ts fail if one moves under /lite/ or /chat/.
 *   GET  /auth/login    start sign-in; sets a one-time state cookie, 302 to AuthKit
 *   GET  /callback      AuthKit returns here; checks state, sets the session cookie, 302 /
 *   GET  /auth/token    {access_token, expires_at}, no-store; 401 = the session is over
 *   GET  /auth/me       {name, email} of the person signed in, for the profile card, no-store; 401 = no session
 *   GET  /auth/devices  {devices}: where this person is signed in (device.ts), no-store; 401 = no live session
 *   POST /auth/devices  {end: id} signs one of their own OTHER devices out, 204
 *   GET  /auth/account  the Mukoko account site asks who is signed in here: 302 back to it with a one-minute code, or without
 *   POST /auth/account  the account site itself trades that code, with its PKCE verifier, for {access_token, user} (handover.ts)
 *   POST /auth/logout   revokes the session, clears the cookies, 204
 * The old /lite/ sign-in addresses live on for a release so open tabs and installed PWAs keep working: /lite/auth/login,
 * /lite/callback and /lite/auth/logout redirect to the root routes (legacyRedirect), and /lite/auth/token is answered
 * as /auth/token.
 *
 * Rules, each with a test:
 *  - Nothing the request carries decides where a person lands: the redirect after
 *    sign-in is always / (no `return` parameter, so no open redirect); the root then picks the app.
 *  - The login state is a random one-time value, compared in constant time.
 *  - Only a terminal answer ends a session (401 + cookie cleared). A WorkOS outage
 *    is 503 + Retry-After and the cookie stays, so our outage is not their sign-out.
 *  - The token response is `no-store`, `Vary: Cookie`, and refused to cross-site callers.
 *  - Refreshes for one session are serialised (the refresh token is single-use).
 */

import { devicesOf, type SignedInSession } from './device';
import { backTo, openCode, readAsk, sealCode, type Answer } from './handover';

export type CheckResult =
  | { status: 'valid'; accessToken: string; sid: string }
  | { status: 'expired'; sid: string }
  | { status: 'invalid' }
  /** We could not tell (an unexpected fault). Never a sign-out: the cookie is left alone. */
  | { status: 'unavailable' };

export type RefreshResult =
  | { status: 'ok'; sealed: string; accessToken: string }
  | { status: 'denied' }
  | { status: 'retry'; retryAfter?: number };

/** What the shared profile card shows about the person signed in. Their own details, sent only to them. */
export interface Person {
  name: string | null;
  email: string | null;
}

export interface AuthKitPort {
  authorizationUrl(state: string): string;
  /** null: WorkOS refused the code, or could not be reached. */
  exchangeCode(code: string): Promise<{ sealed: string } | null>;
  /** Unseal the cookie and verify the access token inside it. */
  check(sealed: string): Promise<CheckResult>;
  /** The person the sealed cookie names. Read from the cookie: no WorkOS call. */
  person(sealed: string): Promise<Person | null>;
  /** The same person as the account site knows them (handover.ts). Read from the cookie: no WorkOS call. */
  account(sealed: string): Promise<Answer['user'] | null>;
  /** Every live session of this person. Throws when WorkOS cannot say. */
  sessions(userId: string): Promise<SignedInSession[]>;
  /** End one session, by its id. The caller has checked whose it is. */
  endSession(id: string): Promise<void>;
  /** Revoke the WorkOS session. Best effort. */
  revoke(sealed: string): Promise<void>;
}

export interface Deps {
  port: AuthKitPort;
  /** The serialised refresh: one at a time per session id. */
  refresh(sid: string, sealed: string): Promise<RefreshResult>;
  now(): number;
  randomState(): string;
  /** The key that seals the cookie, which the account site's code is sealed from (handover.ts). */
  cookieKey(): Promise<string>;
  waitUntil?(p: Promise<unknown>): void;
}

/**
 * One session for the whole origin, so the cookie is Path=/ (the app moved from /lite/ to /chat/ without signing anyone
 * out). (`__Secure-` still requires HTTPS; a `__Host-` name would also be possible now that the Path is /, but it would
 * sign everyone out once and the two names would have to be told apart, so the name is kept.) It used to be Path=/lite/:
 * LEGACY_COOKIE_PATH is expired whenever the session cookie is set or cleared, so a device never holds two copies, one
 * of them spent.
 */
export const SESSION_COOKIE = '__Secure-shamwari_session';
export const STATE_COOKIE = '__Secure-shamwari_oauth';
export const COOKIE_PATH = '/';
export const LEGACY_COOKIE_PATH = '/lite/';
/** The one-time state cookie is only ever needed by the callback, so it is only sent there. */
export const STATE_COOKIE_PATH = '/callback';

/** The sign-in routes. None may live under /lite/ or /chat/ (a test walks them). */
export const AUTH_LOGIN = '/auth/login';
export const AUTH_CALLBACK = '/callback';
export const AUTH_TOKEN = '/auth/token';
export const AUTH_ME = '/auth/me';
export const AUTH_DEVICES = '/auth/devices';
export const AUTH_ACCOUNT = '/auth/account';
export const AUTH_LOGOUT = '/auth/logout';
export const AUTH_ROUTES: readonly string[] = [AUTH_LOGIN, AUTH_CALLBACK, AUTH_TOKEN, AUTH_ME, AUTH_DEVICES, AUTH_ACCOUNT, AUTH_LOGOUT];
/** Where a failed sign-in lands: the app, which says so and stays on its sign-in screen (the gate does not loop it). */
export const SIGNIN_FAILED = '/chat/?signin=failed';
/** The old addresses, kept for one release (see the header). */
export const LEGACY_LOGIN = '/lite/auth/login';
export const LEGACY_CALLBACK = '/lite/callback';
export const LEGACY_TOKEN = '/lite/auth/token';
export const LEGACY_LOGOUT = '/lite/auth/logout';
export const LEGACY_ROUTES: readonly string[] = [LEGACY_LOGIN, LEGACY_CALLBACK, LEGACY_TOKEN, LEGACY_LOGOUT];
/**
 * Browsers silently drop a cookie over about 4096 bytes (name and attributes included). A sealed
 * session that large is refused where we can SEE it (sign-in fails visibly; a renewal ends the
 * session honestly) instead of being dropped by the browser with no sign-in and no error.
 */
export const MAX_COOKIE_VALUE = 3800;
/** Renew when the token has less than this left, so the page never holds one about to lapse. */
export const RENEW_BELOW_SECONDS = 60;
/** The account site keeps what it is given until it lapses, so it gets a token with more of its life left. */
export const HANDOVER_BELOW_SECONDS = 240;
/**
 * Renew when the token is older than this, whatever `exp` says. The gateway refuses any token issued more than
 * an hour ago (WORKOS_MAX_TOKEN_AGE_SECONDS, 3600), and the Mukoko Account application's access tokens live for
 * hours, so a token handed out at minute 59 of a five-hour lifetime would be refused at once.
 */
export const RENEW_AFTER_AGE_SECONDS = 30 * 60;
/**
 * How long the browser keeps the cookie. The refresh token's own lifetime is
 * WorkOS's to enforce (a terminal refusal clears the cookie), so this is only
 * an upper bound for an installed app that is opened rarely.
 */
export const SESSION_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;
const STATE_MAX_AGE = 600;

const base = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function cookieHeader(name: string, value: string, maxAge: number, path: string = COOKIE_PATH): string {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}
/** The session cookie to set: the root one, and the old /lite/ one expired so only one copy ever exists. */
const sessionCookies = (sealed: string): string[] => [
  cookieHeader(SESSION_COOKIE, sealed, SESSION_COOKIE_MAX_AGE),
  cookieHeader(SESSION_COOKIE, '', 0, LEGACY_COOKIE_PATH),
];
/** Both places the session cookie may be (see LEGACY_COOKIE_PATH). */
export const clearSessionCookies = (): string[] => [
  cookieHeader(SESSION_COOKIE, '', 0),
  cookieHeader(SESSION_COOKIE, '', 0, LEGACY_COOKIE_PATH),
];
const clearStateCookies = (): string[] => [
  cookieHeader(STATE_COOKIE, '', 0, STATE_COOKIE_PATH),
  cookieHeader(STATE_COOKIE, '', 0, LEGACY_COOKIE_PATH),
];

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get('Cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}

/** Every value of the named cookie, in the order the browser sent them (a longer Path first). */
export function readCookies(req: Request, name: string): string[] {
  const out: string[] = [];
  for (const part of (req.headers.get('Cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      const v = part.slice(i + 1).trim();
      if (v) out.push(v);
    }
  }
  return out;
}

/**
 * The session the request really carries. While an old Path=/lite/ copy and a new Path=/ copy could both be on a device
 * (they are expired together, but a lost Set-Cookie would leave both), the browser sends the old one first on /lite/ paths;
 * the first copy that is not plainly invalid wins, so a spent old copy never signs out a good new one.
 * null: no cookie at all. `invalid` comes back only when every copy is invalid.
 */
export async function findSession(port: Pick<AuthKitPort, 'check'>, req: Request): Promise<{ sealed: string; checked: CheckResult } | null> {
  const copies = readCookies(req, SESSION_COOKIE);
  let last: { sealed: string; checked: CheckResult } | null = null;
  for (const sealed of copies) {
    const checked = await port.check(sealed);
    last = { sealed, checked };
    if (checked.status !== 'invalid') return last;
  }
  return last;
}

function eq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The payload of a JWT that something else has already verified, or null if it is not one. */
export function jwtClaims(token: string): Record<string, unknown> | null {
  try {
    const seg = token.split('.')[1] ?? '';
    const o = JSON.parse(
      atob(
        seg
          .replace(/-/g, '+')
          .replace(/_/g, '/')
          .padEnd(Math.ceil(seg.length / 4) * 4, '='),
      ),
    ) as unknown;
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** `exp` (epoch seconds) from a JWT that something else has already verified. */
export function jwtExp(token: string): number | null {
  const exp = jwtClaims(token)?.exp;
  return typeof exp === 'number' && Number.isFinite(exp) ? exp : null;
}

const json = (status: number, body: unknown, extra: Record<string, string | string[]> = {}) => {
  const h = new Headers({ ...base, 'Content-Type': 'application/json' });
  for (const [k, v] of Object.entries(extra)) for (const x of Array.isArray(v) ? v : [v]) h.append(k, x);
  return new Response(JSON.stringify(body), { status, headers: h });
};
const redirect = (to: string, cookies: string[]) => {
  const h = new Headers({ ...base, Location: to });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers: h });
};

/**
 * The old /lite/ sign-in addresses, answered without touching WorkOS. Login and the callback are redirected with their
 * query (a callback that was started before the move fails once: its state cookie was set for /lite/; signing in again
 * works). Logout is a 307, so a POST stays a POST. /lite/auth/token is not here: it is answered in place as /auth/token.
 */
export function legacyRedirect(req: Request): Response | null {
  const url = new URL(req.url);
  const to = (path: string, status: number) => {
    const h = new Headers({ ...base, Location: `${path}${url.search}` });
    return new Response(null, { status, headers: h });
  };
  // Login and callback are GET routes: any other method is refused here exactly as the new routes refuse it, not turned into a GET.
  const getOnly = (path: string): Response =>
    req.method === 'GET' || req.method === 'HEAD'
      ? to(path, 302)
      : json(405, { error: 'method_not_allowed' }, { Allow: 'GET' });
  if (url.pathname === LEGACY_LOGIN) return getOnly(AUTH_LOGIN);
  if (url.pathname === LEGACY_CALLBACK) return getOnly(AUTH_CALLBACK);
  if (url.pathname === LEGACY_LOGOUT) return to(AUTH_LOGOUT, 307);
  return null;
}

/** A request that browsers say came from another site must not read a token or end a session. */
const crossSite = (req: Request) => req.headers.get('Sec-Fetch-Site') === 'cross-site';

type CurrentToken =
  | { status: 'ok'; accessToken: string; exp: number; sealed: string; cookies: string[] }
  /** The session is over: its cookies are to be cleared. */
  | { status: 'over' }
  /** Not now. Never a sign-out. */
  | { status: 'later'; retryAfter: number; cookies?: string[] };

/**
 * The access token of the session the request carries, renewed when it has less than `minLeft` seconds left. Whatever the
 * outcome, `cookies` must be set on the response: once renewed, the refresh token inside the OLD cookie is spent.
 */
async function currentToken(req: Request, deps: Deps, minLeft: number): Promise<CurrentToken> {
  const found = await findSession(deps.port, req);
  if (!found) return { status: 'over' };
  const { sealed, checked } = found;
  if (checked.status === 'invalid') return { status: 'over' };
  if (checked.status === 'unavailable') return { status: 'later', retryAfter: 5 };

  if (checked.status === 'valid') {
    const exp = jwtExp(checked.accessToken);
    const claims = jwtClaims(checked.accessToken);
    const iat = claims?.iat;
    // Made before the person's account was: the gateway refuses it (not_provisioned), and only a new one can say who they are.
    const known = typeof claims?.person_id === 'string';
    const young = typeof iat !== 'number' || deps.now() / 1000 - iat < RENEW_AFTER_AGE_SECONDS;
    if (exp !== null && known && young && exp - deps.now() / 1000 > minLeft) {
      return { status: 'ok', accessToken: checked.accessToken, exp, sealed, cookies: [] };
    }
  }
  const r = await deps.refresh(checked.sid, sealed);
  if (r.status === 'denied') return { status: 'over' };
  if (r.status === 'retry') return { status: 'later', retryAfter: Math.max(1, Math.min(120, Math.ceil(r.retryAfter ?? 5))) };
  // The refresh token inside the OLD cookie is spent now: from here the NEW sealed session is the
  // only copy that works, so it is set on every outcome below that is not "we cannot keep it".
  if (r.sealed.length > MAX_COOKIE_VALUE) return { status: 'over' };
  const exp = jwtExp(r.accessToken);
  const cookies = sessionCookies(r.sealed);
  // A token with no readable expiry is not handed out, but the new cookie is kept.
  if (exp === null) return { status: 'later', retryAfter: 1, cookies };
  return { status: 'ok', accessToken: r.accessToken, exp, sealed: r.sealed, cookies };
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const url = new URL(req.url);
  // /lite/auth/token is the old address of /auth/token, answered in place (a redirect would cost every old tab a round trip).
  const path = url.pathname === LEGACY_TOKEN ? AUTH_TOKEN : url.pathname;

  if (path === AUTH_LOGIN) {
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' }, { Allow: 'GET' });
    const state = deps.randomState();
    return redirect(deps.port.authorizationUrl(state), [cookieHeader(STATE_COOKIE, state, STATE_MAX_AGE, STATE_COOKIE_PATH)]);
  }

  if (path === AUTH_CALLBACK) {
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' }, { Allow: 'GET' });
    const expected = readCookie(req, STATE_COOKIE);
    const got = url.searchParams.get('state');
    const code = url.searchParams.get('code');
    const failed = (reason: 'missing_state_cookie' | 'missing_state' | 'state_mismatch' | 'provider_error' |
      'missing_code' | 'exchange_failed' | 'session_too_large', cookies: string[] = []) => {
      // Fixed categories only: never the request, OAuth parameters, cookie, tokens or provider text.
      console.warn('auth.callback', reason);
      return redirect(SIGNIN_FAILED, cookies);
    };
    // An unrelated/older callback must not erase a newer pending login in the same browser.
    // No mismatch is accepted; only the matching transaction is consumed whatever happens next.
    if (!expected) return failed('missing_state_cookie');
    if (!got) return failed('missing_state');
    if (!eq(expected, got)) return failed('state_mismatch');
    const spent = clearStateCookies();
    if (url.searchParams.has('error')) return failed('provider_error', spent);
    if (!code) return failed('missing_code', spent);
    const session = await deps.port.exchangeCode(code);
    if (!session) return failed('exchange_failed', spent);
    if (session.sealed.length > MAX_COOKIE_VALUE) return failed('session_too_large', spent);
    console.info('auth.callback', 'success');
    return redirect('/', [...spent, ...sessionCookies(session.sealed)]);
  }

  if (path === AUTH_TOKEN) {
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' }, { Allow: 'GET' });
    if (crossSite(req)) return json(403, { error: 'cross_site' }, { Vary: 'Cookie' });
    if (!readCookie(req, SESSION_COOKIE)) return json(401, { error: 'signed_out' }, { Vary: 'Cookie' });

    const t = await currentToken(req, deps, RENEW_BELOW_SECONDS);
    const later = (seconds: number, cookies: string[] = []) =>
      json(503, { error: 'unavailable' }, { Vary: 'Cookie', 'Retry-After': String(seconds), 'Set-Cookie': cookies });
    if (t.status === 'over') return json(401, { error: 'signed_out' }, { Vary: 'Cookie', 'Set-Cookie': clearSessionCookies() });
    if (t.status === 'later') return later(t.retryAfter, t.cookies);
    return json(200, { access_token: t.accessToken, expires_at: t.exp }, { Vary: 'Cookie', 'Set-Cookie': t.cookies });
  }

  if (path === AUTH_ME) {
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' }, { Allow: 'GET' });
    if (crossSite(req)) return json(403, { error: 'cross_site' }, { Vary: 'Cookie' });
    // Reading a name never renews, ends or changes a session: /auth/token alone does that, so no cookie is set here.
    const found = await findSession(deps.port, req);
    if (!found || found.checked.status === 'invalid') return json(401, { error: 'signed_out' }, { Vary: 'Cookie' });
    const person = found.checked.status === 'unavailable' ? null : await deps.port.person(found.sealed);
    if (!person) return json(503, { error: 'unavailable' }, { Vary: 'Cookie', 'Retry-After': '5' });
    return json(200, { name: person.name, email: person.email }, { Vary: 'Cookie' });
  }

  if (path === AUTH_DEVICES) {
    const ending = req.method === 'POST';
    if (!ending && req.method !== 'GET') return json(405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
    if (crossSite(req)) return json(403, { error: 'cross_site' }, { Vary: 'Cookie' });
    // A form on another site cannot send JSON, so this is a second lock beside SameSite and Sec-Fetch-Site.
    if (ending && !/^application\/json\b/i.test(req.headers.get('Content-Type') ?? '')) return json(415, { error: 'json_only' }, { Vary: 'Cookie' });
    const over = () => json(401, { error: 'signed_out' }, { Vary: 'Cookie' });
    const later = () => json(503, { error: 'unavailable' }, { Vary: 'Cookie', 'Retry-After': '5' });
    const checked = (await findSession(deps.port, req))?.checked;
    if (checked?.status === 'unavailable') return later();
    // A lapsed token is not renewed here (only /auth/token does that): the page renews first and asks again.
    if (checked?.status !== 'valid') return over();
    // Whose devices: always the person in the verified token, never anything the request says.
    const userId = jwtClaims(checked.accessToken)?.sub;
    if (typeof userId !== 'string' || !userId) return over();
    try {
      const sessions = await deps.port.sessions(userId);
      // A device that was itself signed out still holds a token for a while. It may not look, and it may not sign others out.
      if (!sessions.some((s) => s.id === checked.sid)) return over();
      if (!ending) return json(200, { devices: devicesOf(sessions, checked.sid) }, { Vary: 'Cookie' });
      const body = (await req.json().catch(() => null)) as { end?: unknown } | null;
      // This device leaves through /auth/logout, which also clears its cookies.
      if (body?.end === checked.sid) return json(409, { error: 'this_device' }, { Vary: 'Cookie' });
      const target = sessions.find((s) => s.id === body?.end);
      if (!target) return json(404, { error: 'not_found' }, { Vary: 'Cookie' });
      await deps.port.endSession(target.id);
      return new Response(null, { status: 204, headers: { ...base, Vary: 'Cookie' } });
    } catch {
      return later();
    }
  }

  if (path === AUTH_ACCOUNT) {
    if (req.method === 'POST') {
      // Asked by the account site's own server, so there is no cookie to check: the code and its verifier are the proof.
      const body = (await req.json().catch(() => null)) as { code?: unknown; code_verifier?: unknown } | null;
      const answer = await openCode(await deps.cookieKey(), body?.code, body?.code_verifier, deps.now());
      return answer ? json(200, answer) : json(400, { error: 'invalid_grant' });
    }
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' }, { Allow: 'GET, POST' });
    const ask = readAsk(url.searchParams);
    if (!ask) return json(400, { error: 'bad_request' });
    // Whatever goes wrong here the person goes back without a code, and signs in on the account site instead.
    const t = await currentToken(req, deps, HANDOVER_BELOW_SECONDS);
    let code: string | null = null;
    if (t.status === 'ok') {
      try {
        const user = await deps.port.account(t.sealed);
        if (user) code = await sealCode(await deps.cookieKey(), ask.challenge, { access_token: t.accessToken, user }, deps.now());
      } catch (err) {
        console.error('account handover failed:', err instanceof Error ? err.message : 'unknown error');
      }
    }
    // The browser is on its way elsewhere, so an over session is left for the app itself to end and say so.
    return redirect(backTo(ask, code), t.status === 'over' ? [] : (t.cookies ?? []));
  }

  if (path === AUTH_LOGOUT) {
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' }, { Allow: 'POST' });
    if (crossSite(req)) return json(403, { error: 'cross_site' });
    const sealed = readCookie(req, SESSION_COOKIE);
    if (sealed) {
      // Revocation is best effort and must not hold up (or fail) the sign-out the person asked for.
      const p = deps.port.revoke(sealed).catch(() => undefined);
      deps.waitUntil ? deps.waitUntil(p) : void p;
    }
    const h = new Headers(base);
    for (const c of [...clearSessionCookies(), ...clearStateCookies()]) h.append('Set-Cookie', c);
    return new Response(null, { status: 204, headers: h });
  }

  return json(404, { error: 'not_found' });
}
