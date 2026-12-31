import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import worker, { OLD_SW, SESSION_PATHS, liteRedirect } from '../../worker/index';
import { GATED_PREFIXES } from '../../worker/gate';
import { AUTH_ROUTES, LEGACY_ROUTES, SESSION_COOKIE, STATE_COOKIE } from '../../worker/session';
import { CHAT, rootResponse } from '../../worker/root';

const get = (headers: Record<string, string> = {}) => new Request('https://shamwari.ai/', { headers });

describe('the root answer', () => {
  it('is a 302 to the chat at /chat/ that is never cached, whatever the connection', () => {
    expect(CHAT).toBe('/chat/');
    const variants: Record<string, string>[] = [{}, { ECT: '2g', 'Save-Data': 'on' }, { ECT: '4g', Downlink: '10', RTT: '20' }];
    for (const headers of variants) {
      const res = rootResponse(get(headers));
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe(CHAT);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('Vary')).toBe('Cookie');
    }
  });
});

describe('the old /lite/ address, for one release', () => {
  const at = (path: string, method = 'GET') => new Request(`https://shamwari.ai${path}`, { method });

  it('/lite and every path under /lite/ answer 301 to the same path under /chat/, query kept, not cached', () => {
    for (const [from, to] of [
      ['/lite', '/chat/'],
      ['/lite/', '/chat/'],
      ['/lite/?signin=failed', '/chat/?signin=failed'],
      ['/lite/disclaimer/', '/chat/disclaimer/'],
      ['/lite/manifest.webmanifest', '/chat/manifest.webmanifest'],
      ['/lite/icons/icon-192.png', '/chat/icons/icon-192.png'],
      ['/lite/_astro/index.Abc123.js?v=2', '/chat/_astro/index.Abc123.js?v=2'],
      ['/lite/anything/deeper?a=1&b=2', '/chat/anything/deeper?a=1&b=2'],
      ['/lite?x=1', '/chat/?x=1'],
    ] as const) {
      const res = liteRedirect(at(from))!;
      expect(res, from).not.toBeNull();
      expect(res.status, from).toBe(301);
      expect(res.headers.get('Location'), from).toBe(to);
      expect(res.headers.get('Cache-Control'), from).toBe('no-store');
    }
  });

  it('a target is always under /chat/, never another host', () => {
    for (const from of ['/lite//evil.example/x', '/lite/%2F%2Fevil.example', '/lite/..%2F..%2Fx']) {
      const loc = liteRedirect(at(from))!.headers.get('Location')!;
      expect(loc.startsWith('/chat/'), from).toBe(true);
      expect(new URL(loc, 'https://shamwari.ai').origin, from).toBe('https://shamwari.ai');
    }
  });

  it('leaves the old sign-in routes and the retiring service worker alone, and everything that is not /lite', () => {
    for (const p of [...LEGACY_ROUTES, OLD_SW]) expect(liteRedirect(at(p)), p).toBeNull();
    for (const p of ['/', '/chat/', '/liteness', '/lite.html', '/auth/login', '/callback']) expect(liteRedirect(at(p)), p).toBeNull();
  });
});

describe('the Worker', () => {
  const ctx = { waitUntil: () => {} };
  /** A visitor who carries a session cookie. With no secrets bound the Worker cannot check it and sends them on to the app (whose own gate decides). */
  const withCookie = (headers: Record<string, string> = {}) => get({ ...headers, Cookie: `${SESSION_COOKIE}=sealed` });

  it('real Worker starts a new login, rejects unrelated callbacks, and never caches the failure or exposes app assets', async () => {
    const env = {
      WORKOS_CLIENT_ID: 'client_01M68PCT0T5ECHKDYH45ECT0GV',
      WORKOS_REDIRECT_URI: 'https://shamwari.ai/callback',
      WORKOS_API_KEY: 'sk_test_fixture',
      COOKIE_PASSWORD: 'p'.repeat(40),
      ASSETS: { fetch: async () => { throw new Error('unauthorized asset'); } },
    };
    const first = await worker.fetch(new Request('https://shamwari.ai/auth/login'), env, ctx);
    const second = await worker.fetch(new Request('https://shamwari.ai/auth/login'), env, ctx);
    expect(first.status).toBe(302);
    expect(second.status).toBe(302);
    const earlier = new URL(first.headers.get('Location')!).searchParams.get('state');
    const current = new URL(second.headers.get('Location')!).searchParams.get('state');
    expect(earlier).toBeTruthy();
    expect(current).toBeTruthy();
    expect(current).not.toBe(earlier);
    expect(second.headers.getSetCookie()[0]).toContain(`${STATE_COOKIE}=${current}`);
    const mismatch = await worker.fetch(new Request(`https://shamwari.ai/callback?state=${earlier}&code=fixture`, {
      headers: { Cookie: `${STATE_COOKIE}=${current}` },
    }), env, ctx);
    expect(mismatch.status).toBe(302);
    expect(mismatch.headers.getSetCookie()).toEqual([]);
    expect(mismatch.headers.get('Location')).toBe('/chat/?signin=failed');
    const page = await worker.fetch(new Request('https://shamwari.ai/chat/?signin=failed'), env, ctx);
    expect(page.status).toBe(401);
    expect(page.headers.get('Cache-Control')).toBe('no-store');
    expect(await page.text()).toContain('href="/auth/login"');
    const retry = await worker.fetch(new Request('https://shamwari.ai/auth/login'), env, ctx);
    expect(retry.status).toBe(302);
    expect(new URL(retry.headers.get('Location')!).searchParams.get('state')).not.toBe(current);
  });

  it('sends a visitor with no session cookie straight to sign-in, before any secret or WorkOS is touched', async () => {
    const res = await worker.fetch(get(), {}, ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/auth/login');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // Sign-in with nothing configured is a 503, not the root's business (and not a redirect to the app: the gate would loop).
    const login = await worker.fetch(new Request('https://shamwari.ai/auth/login'), {}, ctx);
    expect(login.status).toBe(503);
    expect(login.headers.get('Location')).toBeNull();
  });

  it('sends a visitor with a session cookie to the app; if the session cannot be checked it still goes on (the app gate fails closed)', async () => {
    const res = await worker.fetch(withCookie(), {}, ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(CHAT);
  });

  it('redirects the old /lite/ address through the Worker, before sign-in is touched (no secrets bound here)', async () => {
    for (const [path, to] of [['/lite', '/chat/'], ['/lite/', '/chat/'], ['/lite/disclaimer/?x=1', '/chat/disclaimer/?x=1']] as const) {
      const res = await worker.fetch(new Request(`https://shamwari.ai${path}`), {}, ctx);
      expect([res.status, res.headers.get('Location')], path).toEqual([301, to]);
    }
  });

  it('answers a path with no asset and no route with a plain 404, never a 503 from sign-in', async () => {
    for (const path of ['/nope', '/liteness', '/chatter', '/astro/x.js', '/auth/other', '/callbacks']) {
      for (const method of ['GET', 'HEAD', 'POST']) {
        const res = await worker.fetch(new Request(`https://shamwari.ai${path}`, { method }), {}, ctx);
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(res.headers.get('Retry-After'), `${method} ${path}`).toBeNull();
        expect(res.headers.get('Cache-Control'), `${method} ${path}`).toBe('no-store');
      }
    }
    const body = await (await worker.fetch(new Request('https://shamwari.ai/nope'), {}, ctx)).text();
    expect(body).toBe('Not found');
  });

  it('still hands each sign-in route to sign-in, not the 404', async () => {
    // With nothing configured, sign-in cannot work and every route says "unavailable" (503) with a Retry-After. None
    // is the 404, and none redirects back to the app: the gate would send that straight back to sign-in (a loop).
    for (const path of AUTH_ROUTES) {
      const res = await worker.fetch(new Request(`https://shamwari.ai${path}`), {}, ctx);
      expect(res.status, path).toBe(503);
    }
  });

  it('keeps the old /lite/ sign-in addresses working for a release: login, callback and logout redirect, token is answered', async () => {
    const login = await worker.fetch(new Request('https://shamwari.ai/lite/auth/login'), {}, ctx);
    expect([login.status, login.headers.get('Location')]).toEqual([302, '/auth/login']);
    const cb = await worker.fetch(new Request('https://shamwari.ai/lite/callback?code=c&state=s'), {}, ctx);
    expect([cb.status, cb.headers.get('Location')]).toEqual([302, '/callback?code=c&state=s']);
    const out = await worker.fetch(new Request('https://shamwari.ai/lite/auth/logout', { method: 'POST' }), {}, ctx);
    expect([out.status, out.headers.get('Location')]).toEqual([307, '/auth/logout']);
    const token = await worker.fetch(new Request('https://shamwari.ai/lite/auth/token'), {}, ctx);
    expect(token.status).toBe(503); // handled as /auth/token (unavailable with nothing configured), not redirected, not a 404
    expect(token.headers.get('Location')).toBeNull();
  });

  it('keeps its list of Worker-only paths in step with app/wrangler.jsonc, and no sign-in route lives under /lite/ or /chat/', () => {
    // The same comment-line and trailing-comma stripping check.mjs uses: the file is JSONC.
    const text = readFileSync(new URL('../../app/wrangler.jsonc', import.meta.url), 'utf8')
      .split('\n')
      .filter((l) => !/^\s*\/\//.test(l))
      .join('\n')
      .replace(/,(\s*[}\]])/g, '$1');
    const config = JSON.parse(text);
    const assets = config.assets;
    // The Worker is the gate: it runs first for the root, the sign-in routes at the root, the whole of /chat/ (the app and
    // its build output) and the old /lite/ address (its redirect, the old sign-in addresses and the retiring sw.js), and
    // reads the static files through the ASSETS binding.
    expect(assets.run_worker_first).toEqual(['/', '/auth/*', '/callback', '/chat', '/chat/*', '/lite', '/lite/*']);
    expect(assets.binding).toBe('ASSETS');
    // Every path the Worker answers as sign-in is one the platform sends to it.
    const matches = (pattern: string, path: string) => (pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : path === pattern);
    for (const p of SESSION_PATHS) expect(assets.run_worker_first.some((g: string) => matches(g, p)), p).toBe(true);
    // Every gated prefix is one the platform sends to the Worker first; otherwise its files would be served ungated.
    for (const prefix of GATED_PREFIXES) expect(assets.run_worker_first.some((g: string) => matches(g, `${prefix}x`)), prefix).toBe(true);
    // The new sign-in is at the root: a route moved under /lite/ or /chat/ fails here.
    for (const r of AUTH_ROUTES) expect(r.startsWith('/lite/') || r.startsWith('/chat/'), r).toBe(false);
    expect(GATED_PREFIXES).toEqual(['/chat/']);
    // The root switch for a second chat is gone with that chat.
    expect(config.vars.CHAT_LIVE).toBeUndefined();
    for (const r of LEGACY_ROUTES) expect(r.startsWith('/lite/'), r).toBe(true);
    // The redirect URI WorkOS sends people back to is the root callback.
    expect(config.vars.WORKOS_REDIRECT_URI).toBe('https://shamwari.ai/callback');
  });

  it('answers HEAD like GET, and refuses other methods without reaching sign-in', async () => {
    const head = await worker.fetch(new Request('https://shamwari.ai/', { method: 'HEAD', headers: { Cookie: `${SESSION_COOKIE}=sealed` } }), {}, ctx);
    expect(head.status).toBe(302);
    expect(head.headers.get('Location')).toBe(CHAT);
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const res = await worker.fetch(new Request('https://shamwari.ai/', { method }), {}, ctx);
      expect(res.status, method).toBe(405);
      expect(res.headers.get('Allow'), method).toBe('GET, HEAD');
    }
  });
});
