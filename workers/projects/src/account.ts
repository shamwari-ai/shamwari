import type { Env } from './types';

/**
 * A person's own GitHub account (shamwari-github-mcp, `link.internal`). Who the person is comes from the gateway,
 * which has checked it, and goes on in `person`. The tokens stay in that Worker: none reaches this one.
 */
const HOST = 'https://link.internal/v1/link/';
const ACTIONS = ['start', 'finish', 'status', 'repositories', 'remove'] as const;
export type Action = (typeof ACTIONS)[number];

/** The refusals a page can act on. Any other failure is ours, and is said without details. */
const SAID: Record<string, number> = {
  invalid_request: 400,
  organisation_sign_in_required: 403,
  not_linked: 409,
  link_expired: 409,
  linking_off: 503,
};

export const actionOf = (path: string): Action | null => ACTIONS.find((a) => path === `/v1/github/${a}`) ?? null;

/** As the gateway names a person (PERSON_ID_PATTERN there): `person` is never taken from what a browser sent. */
export const personOf = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(v) ? v : null);

/** What keeps a call going after its answer is no longer waited for (`ctx.waitUntil`). */
export type Keep = (p: Promise<unknown>) => void;

/** Never cut off, by a signal or by an answer that went out first: stopped while GitHub renews a token, a person would have to link again. */
export function askLink(env: Env, keep: Keep, action: Action | 'read', body: object): Promise<Response> {
  const asked = env.GITHUB_LINK.fetch(HOST + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  keep(asked.catch(() => undefined));
  return asked;
}

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.length <= max ? v : undefined);

export async function account(env: Env, keep: Keep, action: Action, person: string, body: Record<string, unknown>): Promise<Response> {
  const sent = action === 'finish' ? { person, code: text(body.code, 256), state: text(body.state, 256) } : { person };
  if (action === 'finish' && !(sent as { code?: string; state?: string }).code) return refuse('invalid_request');
  if (action === 'finish' && !(sent as { state?: string }).state) return refuse('invalid_request');
  try {
    const res = await askLink(env, keep, action, sent);
    const got = (await res.json()) as Record<string, unknown>;
    if (res.ok) return Response.json(got, { headers: { 'Cache-Control': 'no-store' } });
    return refuse(String(got.error));
  } catch {
    return refuse('');
  }
}

function refuse(error: string): Response {
  const known = Object.hasOwn(SAID, error);
  if (!known) console.warn('github account unavailable');
  const status = known ? SAID[error]! : 503;
  return Response.json({ error: known ? error : 'unavailable' }, { status, headers: status === 503 ? { 'Retry-After': '5' } : {} });
}
