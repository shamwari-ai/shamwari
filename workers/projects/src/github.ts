import { askLink, type Keep } from './account';
import type { Chosen, Context, Env, Passage, Repository } from './types';

/** The host shamwari-github-mcp answers on for a service binding only. */
const ROUTE = 'https://repositories.internal/v1/public';
/** Someone is waiting on a page. */
export const DESCRIBE_TIMEOUT_MS = 4_000;
/** Chat waits for this next to its other sources, so a slow repository is left out. */
export const READ_TIMEOUT_MS = 3_500;
export const MAX_REPOSITORIES = 3;
const MAX_PASSAGES = 6;
const MAX_CHARS = 2_000;

const NAME = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;

/** `owner/name` from what a person types or pastes, or null: a name, or any address inside a repository. */
export function repositoryName(text: string): string | null {
  const [owner, name] = text
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
    .split(/[?#]/)[0]!
    .split('/');
  const full = `${owner}/${(name ?? '').replace(/\.git$/, '')}`;
  return NAME.test(full) && !/\/\.{1,2}$/.test(full) ? full : null;
}

export class Unread extends Error {
  constructor(readonly why: 'not_found' | 'unavailable' | 'not_linked') {
    super(why);
  }
}

/** With `own`, the person's own account does the reading and GitHub decides what it may open. */
async function ask(env: Env, body: object, ms: number, own?: { person: string; keep: Keep }): Promise<Record<string, unknown>> {
  const signal = AbortSignal.timeout(ms);
  const late = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Unread('unavailable')), { once: true }));
  const read = async () => {
    const res = own
      ? await askLink(env, own.keep, 'read', { ...body, person: own.person })
      : await env.GITHUB.fetch(ROUTE, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        });
    // An older release of that Worker answers this route 404 with other words: that is not "no such repository".
    if (!res.ok) {
      const { error } = (await res.json().catch(() => ({}))) as { error?: string };
      if (error === 'not_linked' || error === 'link_expired') throw new Unread('not_linked');
      throw new Unread(error === 'not_found' || error === 'invalid_repository' ? 'not_found' : 'unavailable');
    }
    return (await res.json()) as Record<string, unknown>;
  };
  try {
    return await Promise.race([read(), late]);
  } catch (e) {
    const why = e instanceof Unread ? e.why : 'unavailable';
    // The kind of fault only: which repository somebody reads is theirs.
    if (why === 'unavailable') console.warn('github unavailable');
    throw e instanceof Unread ? e : new Unread(why);
  }
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const githubLink = (v: unknown): v is string => isText(v) && v.startsWith('https://github.com/');

function repositoryOf(v: unknown): Repository {
  const r = v as Partial<Repository> | undefined;
  if (!r || !Number.isSafeInteger(r.id) || !isText(r.full_name) || !NAME.test(r.full_name) || !githubLink(r.url)) throw new Unread('unavailable');
  return {
    id: r.id!,
    full_name: r.full_name,
    description: isText(r.description) ? r.description : null,
    default_branch: isText(r.default_branch) ? r.default_branch : 'main',
    url: r.url,
  };
}

/** What a repository is, for the person choosing it. Throws `Unread`. */
export const describe = async (env: Env, repository: string): Promise<Repository> =>
  repositoryOf((await ask(env, { repository }, DESCRIBE_TIMEOUT_MS)).repository);

async function readOne(env: Env, { private: sensitive, account, ...chosen }: Chosen, question: string, keep: Keep, person: string | null): Promise<Passage[]> {
  const own = sensitive || account;
  if (own && !person) throw new Unread('not_linked');
  const got = await ask(env, { ...chosen, question }, READ_TIMEOUT_MS, own ? { person: person!, keep } : undefined);
  const { id, full_name } = repositoryOf(got.repository);
  if (id !== chosen.repository_id) throw new Unread('not_found');
  return (Array.isArray(got.passages) ? got.passages : [])
    .filter((p) => isText(p?.text) && githubLink(p.url))
    .slice(0, MAX_PASSAGES)
    .map((p) => ({
      repository: full_name,
      title: isText(p.path) ? `${full_name}: ${p.path}` : full_name,
      content: p.text.slice(0, MAX_CHARS),
      url: p.url,
    }));
}

/** The passages of each chosen repository that bear on a question. One that fails costs only its own. */
export async function context(env: Env, chosen: Chosen[], question: string, keep: Keep, person: string | null): Promise<Context> {
  const all = await Promise.allSettled(chosen.map((c) => readOne(env, c, question, keep, person)));
  const out: Context = { passages: [], unread: [] };
  all.forEach((r, i) => {
    if (r.status === 'fulfilled') out.passages.push(...r.value);
    else out.unread.push({ repository: chosen[i]!.repository, why: r.reason instanceof Unread ? r.reason.why : 'unavailable' });
  });
  return out;
}
