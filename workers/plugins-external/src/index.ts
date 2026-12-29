import { WorkerEntrypoint } from 'cloudflare:workers';
import { choose, isFolder, pluginAt } from './plugin';
import { COMMIT, fetchReading, keepReading, keptReading, repositoryName, Unread } from './read';
import type { Env, Reading, Result } from './types';

/** The one Worker allowed to call this one. It says so in the `props` of its service binding. */
export const ALLOWED_CALLER = 'shamwari-gateway';
const WINDOW_S = 60;

const refuse = (status: number, error: string, more: object = {}): Result => ({ status, body: { error, ...more } });
const LIMITED: Result = { ...refuse(429, 'rate_limited'), retryAfter: WINDOW_S };

interface Asked {
  repository: string;
  commit?: string;
  path?: string;
}

function parse(raw: unknown): Asked | null {
  const { repository, commit, path } = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const name = typeof repository === 'string' && repository.length <= 300 ? repositoryName(repository) : null;
  if (!name) return null;
  if (commit !== undefined && !(typeof commit === 'string' && COMMIT.test(commit))) return null;
  if (path !== undefined && !(typeof path === 'string' && isFolder(path))) return null;
  return { repository: name, ...(commit !== undefined && { commit: commit as string }), ...(path !== undefined && { path: path as string }) };
}

/** Somebody who has used their own reads up takes none of everybody's. A counter that is broken reads nothing. */
async function maySpend(env: Env, reader: string): Promise<boolean> {
  try {
    return (await env.READER_LIMITER.limit({ key: reader })).success && (await env.TOTAL_LIMITER.limit({ key: 'all' })).success;
  } catch {
    console.error('limiter failed');
    return false;
  }
}

/**
 * Reads plugins that other people wrote, from public GitHub repositories. It has no public address, no key and no sign-in, and
 * is never told whose question it is. `reader` is only something to count by.
 */
export default class PluginsExternal extends WorkerEntrypoint<Env> {
  private allowed(): boolean {
    return (this.ctx.props as { caller?: unknown } | undefined)?.caller === ALLOWED_CALLER;
  }

  private async reading(reader: string, a: Asked): Promise<Reading | Result> {
    // Only what was kept: see fetchReading for why a named commit is never fetched.
    if (a.commit) return (await keptReading(this.env, a.repository, a.commit)) ?? refuse(404, 'commit_not_kept');
    if (!(await maySpend(this.env, reader))) return LIMITED;
    try {
      const r = await fetchReading(a.repository);
      this.ctx.waitUntil(keepReading(this.env, a.repository, r));
      return r;
    } catch (e) {
      const why = e instanceof Unread ? e.why : 'unavailable';
      if (why === 'not_found') return refuse(404, 'repository_not_found');
      if (why === 'too_large') return refuse(413, 'repository_too_large');
      // The kind of fault only: which repository somebody reads is theirs.
      console.warn('github unavailable');
      return { ...refuse(503, 'unavailable'), retryAfter: 5 };
    }
  }

  /**
   * One plugin: `{ repository, commit?, path? }`. Without a commit it is read as it is now, and the answer says which commit that
   * was, for the person's device to keep; with one, it answers from what was kept then. 409 with `choices` when the repository holds several and none was named.
   */
  async read(reader: string, ask: unknown): Promise<Result> {
    if (!this.allowed()) return refuse(403, 'caller_not_allowed');
    const a = parse(ask);
    if (!a || typeof reader !== 'string' || !/^.{1,128}$/.test(reader)) return refuse(400, 'invalid_request');
    const r = await this.reading(reader, a);
    if ('status' in r) return r;
    const chosen = choose(r, a.path);
    if ('path' in chosen) return { status: 200, body: { plugin: pluginAt(a.repository, r, chosen.path) } };
    return chosen.choices.length ? refuse(409, 'choose_plugin', { commit: r.commit, choices: chosen.choices }) : refuse(422, 'not_a_plugin');
  }

  /** Nothing is answered over HTTP. Cloudflare refuses to deploy a Worker with no handler at all (code 10068). */
  override async fetch(): Promise<Response> {
    return new Response(null, { status: 404 });
  }
}
