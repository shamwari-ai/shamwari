import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { CheckResult } from '../../worker/session';
import { AUTH_ACCOUNT, SESSION_COOKIE, handle } from '../../worker/session';
import { openCode } from '../../worker/handover';
import { NOW, deps, fakePort, jwt, req, setCookies } from './helpers';

const KEY = 'k'.repeat(32);
const VERIFIER = 'v'.repeat(43);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const STATE = 'state-from-the-account-site';
const SITE = 'https://identity.mukoko.com';
const secs = NOW / 1000;
const token = (left: number) => jwt({ exp: secs + left, sid: 's1', person_id: 'p1' });
const valid = (accessToken: string): CheckResult => ({ status: 'valid', accessToken, sid: 's1' });

const askPath = (over: Record<string, string> = {}) =>
  `${AUTH_ACCOUNT}?${new URLSearchParams({ site: SITE, state: STATE, code_challenge: CHALLENGE, ...over })}`;
const cookie = `${SESSION_COOKIE}=SEALED`;
// The browser arrives from the account site, which is another site.
const site = 'cross-site';
const post = (body: unknown) => req(AUTH_ACCOUNT, { method: 'POST', body: JSON.stringify(body) });
const codeIn = (res: Response) => new URL(res.headers.get('Location')!).searchParams.get('code');

function signedIn(accessToken = token(3000)) {
  const port = fakePort();
  port.checkResult = valid(accessToken);
  return port;
}

describe('/auth/account, where the Mukoko account site asks who is signed in here', () => {
  it('sends the browser back with a code, and gives the account site the person for it', async () => {
    const res = await handle(req(askPath(), { cookie, site }), deps(signedIn()));
    expect(res.status).toBe(302);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const to = new URL(res.headers.get('Location')!);
    expect(to.origin + to.pathname).toBe(`${SITE}/auth/callback/app`);
    expect(to.searchParams.get('state')).toBe(STATE);
    expect(to.searchParams.getAll('iss')).toEqual(['https://shamwari.ai']); // as the account site lists this app
    expect(to.href).not.toContain(token(3000).split('.')[1]!); // no token anybody can read in the address
    const answer = await handle(post({ code: codeIn(res), code_verifier: VERIFIER }), deps(fakePort()));
    expect(answer.status).toBe(200);
    expect(answer.headers.get('Cache-Control')).toBe('no-store');
    expect(await answer.json()).toEqual({
      access_token: token(3000),
      user: { id: 'user_1', email: 'tendai@example.com', first_name: 'Tendai', last_name: 'Moyo' },
    });
  });

  it('answers the preview of the account site, and nobody else', async () => {
    const preview = await handle(req(askPath({ site: 'https://id-worker.mukoko.com' }), { cookie, site }), deps(signedIn()));
    expect(preview.headers.get('Location')).toMatch(/^https:\/\/id-worker\.mukoko\.com\/auth\/callback\/app\?/);
    const others: Record<string, string>[] = [
      { site: 'https://evil.example' },
      { site: 'https://identity.mukoko.com.evil.example' },
      { site: 'http://identity.mukoko.com' },
      { state: 'short' },
      { code_challenge: 'short' },
    ];
    for (const bad of others) {
      const port = signedIn();
      const res = await handle(req(askPath(bad), { cookie, site }), deps(port));
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.headers.get('Location')).toBeNull();
      expect(port.calls).toEqual([]);
    }
  });

  it('sends the browser back without a code when nobody is signed in, or it cannot tell, and ends no session', async () => {
    const out = fakePort();
    const cannotTell = fakePort();
    cannotTell.checkResult = { status: 'unavailable' };
    const noPerson = signedIn();
    noPerson.accountResult = null;
    for (const [port, sent] of [[out, undefined], [out, cookie], [cannotTell, cookie], [noPerson, cookie]] as const) {
      const res = await handle(req(askPath(), { cookie: sent, site }), deps(port));
      expect(res.status).toBe(302);
      const back = new URL(res.headers.get('Location')!).searchParams;
      expect(back.get('state')).toBe(STATE);
      expect(back.getAll('iss')).toEqual(['https://shamwari.ai']);
      expect(codeIn(res)).toBeNull();
      expect(setCookies(res)).toEqual([]);
    }
  });

  it('renews a token near its end first, and keeps the new session even when it goes back without a code', async () => {
    const renewed = token(3000);
    const refresh = async () => ({ status: 'ok' as const, sealed: 'SEALED-2', accessToken: renewed });
    const port = signedIn(token(200));
    const res = await handle(req(askPath(), { cookie, site }), deps(port, refresh));
    expect((await openCode(KEY, codeIn(res), VERIFIER, NOW))?.access_token).toBe(renewed);
    expect(port.calls).toContain('account:SEALED-2');
    expect(setCookies(res)[0]).toContain(`${SESSION_COOKIE}=SEALED-2`);

    port.accountResult = null;
    const without = await handle(req(askPath(), { cookie, site }), deps(port, refresh));
    expect(codeIn(without)).toBeNull();
    expect(setCookies(without)[0]).toContain(`${SESSION_COOKIE}=SEALED-2`);
  });

  it('gives nothing for a code that is late, changed, or asked for with another verifier', async () => {
    const code = codeIn(await handle(req(askPath(), { cookie, site }), deps(signedIn())))!;
    const first = code[20] === 'A' ? 'B' : 'A';
    for (const body of [
      { code, code_verifier: 'w'.repeat(43) },
      { code: code.slice(0, 20) + first + code.slice(21), code_verifier: VERIFIER },
      { code: 'made-up', code_verifier: VERIFIER },
      { code: '%%', code_verifier: VERIFIER },
      { code },
      null,
    ]) {
      const res = await handle(post(body), deps(signedIn()));
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_grant' });
    }
    expect(await openCode(KEY, code, VERIFIER, NOW + 59_000)).not.toBeNull();
    expect(await openCode(KEY, code, VERIFIER, NOW + 61_000)).toBeNull();
    expect(await openCode('x'.repeat(32), code, VERIFIER, NOW)).toBeNull();
  });

  it('refuses any other method, and never seals with a missing key', async () => {
    expect((await handle(req(askPath(), { method: 'DELETE' }), deps(fakePort()))).status).toBe(405);
    const noKey = { ...deps(signedIn()), cookieKey: async () => '' };
    expect(codeIn(await handle(req(askPath(), { cookie, site }), noKey))).toBeNull();
    await expect(handle(post({ code: 'x', code_verifier: VERIFIER }), noKey)).rejects.toThrow('cookie key');
  });
});
