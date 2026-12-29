import { hides } from './hidden';
import { readTar, Unreadable } from './tar';
import type { Env, LeftOut, Reading } from './types';

/** The one host this Worker calls. A repository's name is only ever a part of the path. */
const ARCHIVES = 'https://codeload.github.com';
export const READ_TIMEOUT_MS = 12_000;
export const ARCHIVE_LIMITS = { bytes: 80 * 1024 * 1024, entries: 20_000 };
/** One kept file. A skill is far shorter (SKILL_MAX in plugin.ts), so a larger file is no use to anybody. */
export const FILE_MAX = 64 * 1024;
/** Everything kept of one repository. */
export const KEPT_MAX = 1024 * 1024;
const PATHS_MAX = 500;
/** Kept this long after it was last read from GitHub. */
const KEPT_S = 400 * 24 * 60 * 60;

const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
export const COMMIT = /^[0-9a-f]{40}$/;

/** `owner/name` out of what a person types or pastes, or null. */
export function repositoryName(typed: string): string | null {
  const [owner, name] = typed
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
    .split(/[?#]/)[0]!
    .split('/');
  const full = `${owner}/${(name ?? '').replace(/\.git$/, '')}`;
  return NAME.test(full) && !/\/\.{1,2}$/.test(full) ? full : null;
}

export class Unread extends Error {
  constructor(readonly why: 'not_found' | 'too_large' | 'unavailable') {
    super(why);
  }
}

const WANTED = /(?:^|\/)(?:plugin\.json|\.claude-plugin\/plugin\.json|\.?mcp\.json|skills\/[^/]+\/SKILL\.md)$/;
const OTHER = /^(?:(.*?)\/)?(?:(commands|agents)\/[^/]+\.md|(hooks)\/.+)$/;

/**
 * Reads a repository from GitHub as it is now. Throws `Unread`.
 *
 * Never at a commit somebody names: GitHub answers for a commit made in anybody's fork under the first repository's own
 * address, so a stranger's text would come back with a trusted name on it.
 */
export async function fetchReading(repository: string): Promise<Reading> {
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  try {
    const res = await fetch(`${ARCHIVES}/${repository}/tar.gz/HEAD`, { signal, redirect: 'manual', headers: { 'User-Agent': 'shamwari-plugins-external' } });
    // A private repository answers as a missing one does. A moved one is not followed: the new name is for the person to give.
    if (res.status === 404 || (res.status >= 300 && res.status < 400)) throw new Unread('not_found');
    if (!res.ok || !res.body) throw new Unread('unavailable');
    // Keyed by a stranger's paths: with no prototype, a folder called `__proto__` or `constructor` is only a name.
    const out: Reading = { commit: '', files: Object.create(null), leftOut: Object.create(null), others: Object.create(null) };
    let kept = 0;
    let paths = 0;
    const leave = (path: string, why: LeftOut) => {
      if (path.endsWith('/SKILL.md') && ++paths <= PATHS_MAX) out.leftOut[path] = why;
    };
    const want = ({ path, size }: { path: string; size: number }) => {
      const other = OTHER.exec(path);
      if (other) {
        const root = other[1] ?? '';
        const known = out.others[root] ?? (++paths <= PATHS_MAX ? (out.others[root] = { commands: 0, agents: 0, hooks: 0 }) : null);
        if (known) known[(other[2] ?? other[3]) as keyof typeof known]++;
      }
      if (!WANTED.test(path)) return false;
      const why = size > FILE_MAX ? 'too_long' : kept + size > KEPT_MAX ? 'too_many' : null;
      if (why) leave(path, why);
      else kept += size;
      return !why;
    };
    const keep = (path: string, text: string) => {
      const clean = text.replace(/^\uFEFF/, '');
      if (path.endsWith('/SKILL.md') && hides(clean)) leave(path, 'hidden_text');
      else out.files[path] = clean;
    };
    out.commit = await readTar(res.body.pipeThrough(new DecompressionStream('gzip'), { signal }), ARCHIVE_LIMITS, want, keep);
    return out;
  } catch (e) {
    if (e instanceof Unread) throw e;
    throw new Unread(e instanceof Unreadable && e.why === 'too_large' ? 'too_large' : 'unavailable');
  }
}

const keyOf = (repository: string, commit: string) => `v1:${repository.toLowerCase()}@${commit}`;

/** What was kept of a commit: always one that was the newest of that very repository when it was read. */
export async function keptReading(env: Env, repository: string, commit: string): Promise<Reading | null> {
  try {
    return await env.READINGS.get<Reading>(keyOf(repository, commit), 'json');
  } catch {
    return null;
  }
}

export async function keepReading(env: Env, repository: string, r: Reading): Promise<void> {
  try {
    await env.READINGS.put(keyOf(repository, r.commit), JSON.stringify(r), { expirationTtl: KEPT_S });
  } catch {
    console.warn('reading not kept');
  }
}
