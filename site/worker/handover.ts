/**
 * Telling the Mukoko account site who is signed in here, so that somebody who opens Security from the chat does not sign in
 * a second time. The other half is `handover.rs` in mukoko-dev/nyuchi-identity; Events, News and Weather answer the same way.
 *
 * 1. The account site sends the browser to `/auth/account` with a `state` and a PKCE `code_challenge`.
 * 2. If somebody is signed in, the browser goes back with a code: their current access token, sealed with this Worker's own
 *    key, for one minute and for that challenge.
 * 3. The account site posts the code back here itself, with the verifier only it has, and gets the token.
 *
 * So no address holds a token anybody can read, and a stolen code is no use without the verifier. The refresh token never
 * leaves this Worker. session.ts has the route.
 */

/** This app's address, exactly as the account site's own list has it. */
const APP_URL = 'https://shamwari.ai';
/** The account site, live and preview. A browser is sent back nowhere else. */
const SITES = ['https://identity.mukoko.com', 'https://id-worker.mukoko.com'];
const CALLBACK = '/auth/callback/app';
const CODE_SECONDS = 60;
const IV_BYTES = 12;
/** 32 bytes as base64url, which is what a SHA-256 challenge is. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{16,128}$/;
const VERIFIER = /^[A-Za-z0-9_-]{43,128}$/;

export interface Ask {
  site: string;
  state: string;
  challenge: string;
}

/** What the account site gets: the shape of WorkOS's own answer, without a refresh token. */
export interface Answer {
  access_token: string;
  user: { id: string; email: string; first_name: string | null; last_name: string | null };
}

interface Sealed {
  challenge: string;
  /** Seconds since 1970. */
  exp: number;
  answer: Answer;
}

/** What the account site asks, or null for anything it would not send. */
export function readAsk(params: URLSearchParams): Ask | null {
  const site = params.get('site') ?? '';
  const state = params.get('state') ?? '';
  const challenge = params.get('code_challenge') ?? '';
  return SITES.includes(site) && STATE.test(state) && CHALLENGE.test(challenge) ? { site, state, challenge } : null;
}

/** Back to the account site, saying which app answers: with a code, or without one when nobody is signed in. */
export function backTo(ask: Ask, code: string | null): string {
  const url = new URL(CALLBACK, ask.site);
  url.searchParams.set('state', ask.state);
  url.searchParams.set('iss', APP_URL);
  if (code) url.searchParams.set('code', code);
  return url.href;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

function toB64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

/** A key of its own, made from the cookie key, so that neither opens what the other sealed. */
async function keyFrom(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error('the cookie key is not set');
  const base = await crypto.subtle.importKey('raw', utf8(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: utf8('shamwari account handover v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function sealCode(secret: string, challenge: string, answer: Answer, now: number): Promise<string> {
  const sealed: Sealed = { challenge, exp: Math.floor(now / 1000) + CODE_SECONDS, answer };
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const text = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFrom(secret), utf8(JSON.stringify(sealed))));
  const all = new Uint8Array(iv.length + text.length);
  all.set(iv);
  all.set(text, iv.length);
  return toB64url(all);
}

/** What a code holds, for whoever has its verifier while it lasts; otherwise null. */
export async function openCode(secret: string, code: unknown, verifier: unknown, now: number): Promise<Answer | null> {
  const key = await keyFrom(secret);
  if (typeof code !== 'string' || typeof verifier !== 'string' || !VERIFIER.test(verifier)) return null;
  let sealed: Sealed;
  try {
    const raw = fromB64url(code);
    const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, IV_BYTES) }, key, raw.subarray(IV_BYTES));
    sealed = JSON.parse(new TextDecoder().decode(text)) as Sealed;
  } catch {
    return null;
  }
  // Both are hashes of the verifier, so comparing them tells nobody anything about it.
  const given = toB64url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(verifier))));
  return given === sealed.challenge && sealed.exp * 1000 > now ? sealed.answer : null;
}
