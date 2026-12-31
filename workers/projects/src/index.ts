import { account, actionOf, personOf } from './account';
import { context, describe, MAX_REPOSITORIES, repositoryName, Unread } from './github';
import type { Chosen, Env } from './types';

const MAX_BODY = 32_768;
const MAX_QUESTION = 4_000;

const refuse = (status: number, error: string, headers: Record<string, string> = {}) => Response.json({ error }, { status, headers });
const answer = (body: unknown) => Response.json(body, { headers: { 'Cache-Control': 'no-store' } });

/** The chosen repositories, each once, or null when any of them is not one. */
function chosenOf(v: unknown): Chosen[] | null {
  if (!Array.isArray(v) || !v.length || v.length > MAX_REPOSITORIES) return null;
  const out = new Map<number, Chosen>();
  for (const r of v as Partial<Chosen>[]) {
    const repository = typeof r?.repository === 'string' ? repositoryName(r.repository) : null;
    const id = r?.repository_id;
    if (!repository || !Number.isSafeInteger(id) || id! <= 0) return null;
    out.set(id!, { repository, repository_id: id!, ...(r.private === true && { private: true }), ...(r.account === true && { account: true }) });
  }
  return [...out.values()];
}

async function bodyOf(req: Request): Promise<Record<string, unknown> | null> {
  const text = await req.text();
  if (text.length > MAX_BODY) return null;
  try {
    const b = JSON.parse(text) as unknown;
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(req.url);
    const keep = (p: Promise<unknown>) => ctx.waitUntil(p);
    if (pathname === '/health') return answer({ ok: true });
    const action = actionOf(pathname);
    if (!action && pathname !== '/v1/repositories/describe' && pathname !== '/v1/repositories/context') return refuse(404, 'not_found');
    if (req.method !== 'POST') return refuse(405, 'method_not_allowed', { Allow: 'POST' });
    const body = await bodyOf(req);
    if (!body) return refuse(400, 'invalid_request');
    const person = personOf(body.person);
    if (action) return person ? account(env, keep, action, person, body) : refuse(400, 'invalid_request');

    if (pathname === '/v1/repositories/describe') {
      const repository = typeof body.repository === 'string' ? repositoryName(body.repository) : null;
      if (!repository) return refuse(400, 'invalid_repository');
      try {
        return answer({ repository: await describe(env, repository) });
      } catch (e) {
        return e instanceof Unread && e.why === 'not_found' ? refuse(404, 'repository_not_found') : refuse(503, 'unavailable', { 'Retry-After': '5' });
      }
    }

    const chosen = chosenOf(body.repositories);
    const question = typeof body.question === 'string' ? body.question.trim().slice(0, MAX_QUESTION) : '';
    if (!chosen || !question) return refuse(400, 'invalid_request');
    return answer(await context(env, chosen, question, keep, person));
  },
};
