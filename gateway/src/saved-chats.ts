import { personSessionToken } from './auth';
import type { AuthResult } from './auth';
import type { Env } from './types';

/**
 * The front door of a signed-in person's saved chats (#179). The chats are the `shamwari-chats` Worker's
 * (workers/chats/): this checks who is asking and whether it is on for them, and passes the request on with their own
 * sign-in. When that Worker is slow or down, saving answers 503 and everything else goes on.
 */
export const SAVED_CHATS_PATH = '/v1/conversations';
/** A little longer than that Worker waits itself, so its own answer comes first. */
const TIMEOUT_MS = 12_000;

const answer = (error: string, status: number, headers: Record<string, string> = {}) =>
  Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export const isSavedChatsPath = (path: string): boolean =>
  path === SAVED_CHATS_PATH || path.startsWith(`${SAVED_CHATS_PATH}/`);

/** Off unless `SAVED_CHATS` says otherwise: "on", or a list of `sha256:` of the person ids it is on for. */
export async function savedChatsOn(env: Pick<Env, 'SAVED_CHATS'>, person: string): Promise<boolean> {
  const setting = env.SAVED_CHATS?.trim() ?? '';
  if (setting === 'on') return true;
  if (!setting.includes('sha256:')) return false;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(person));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return setting.split(',').some((s) => s.trim() === `sha256:${hex}`);
}

export async function savedChats(
  req: Request,
  env: Env,
  authed: Extract<AuthResult, { ok: true }>,
): Promise<Response> {
  const signIn = personSessionToken(req, authed.auth);
  // An API key is not a person, and to anyone it is not on for, it is not there. The app tells this 404 from the account's
  // own: this one says nothing about a chat, so a deletion that is waiting goes on waiting.
  if (!signIn || !(await savedChatsOn(env, authed.auth.ownerEntityId))) return answer('saved_chats_off', 404);
  const down = () => answer('saving_unavailable', 503, { 'Retry-After': '30' });
  if (!env.CHATS) return down();
  const { pathname, search } = new URL(req.url);
  // The sign-in and the body, and nothing else the browser sent.
  const headers: Record<string, string> = { Authorization: `Bearer ${signIn}` };
  const length = req.headers.get('Content-Length');
  if (length) headers['Content-Length'] = length;
  try {
    return await env.CHATS.fetch(`https://chats.internal${pathname}${search}`, {
      method: req.method,
      headers,
      ...(req.body ? { body: req.body, duplex: 'half' } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    } as RequestInit);
  } catch (e) {
    console.warn('saved chats not reached', e instanceof Error ? e.name : 'error');
    return down();
  }
}
