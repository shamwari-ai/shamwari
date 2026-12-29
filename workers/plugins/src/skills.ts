/**
 * The skills that come with a built-in plugin, and which one fits a question.
 *
 * Only Mzizi has skills today. Their text is copied into this Worker at a pinned version (scripts/sync-mzizi-skills.mjs,
 * src/mzizi-skills.json) and is never fetched while a question is being answered: chat puts a skill in front of a
 * model as guidance, so what it says changes only in a pull request that a person reads.
 *
 * Nobody picks one. The gateway sends the last question, and the one before it, and gets back at most one skill.
 * Nothing about the person comes with it, and the gateway sends nothing at all for a personal question.
 */
import bundle from './mzizi-skills.json';

export interface PluginSkill {
  plugin: string;
  name: string;
  /** The name people read. */
  label: string;
  description: string;
  instructions: string;
}

/** One at most: the largest is 62 KB, and it travels with the question. */
export const GUIDANCE_MAX_SKILLS = 1;
/** A longer text is pasted work, not a question about one of these. */
export const GUIDANCE_MAX_QUESTION = 2_000;

/**
 * Words that say a question is for a skill, in the order the skills are tried: the narrow ones first, Mzizi design last
 * because it answers anything else about Mzizi. The same form as a Shamwari skill's `metadata.when`: phrases parted by
 * commas, whole words, `*` at an end for any ending or beginning.
 */
const FITS: readonly { name: string; label: string; when: string }[] = [
  { name: 'mzizi-language', label: 'Mzizi language', when: 'mzizi language, mzizi lang, .mz file*, mz check, mz fix, mz build, mz run, mz contract' },
  {
    name: 'mzizi-roots',
    label: 'Mzizi Roots components',
    when: 'mzizi roots, mzizi-roots, mzizi component*, mzizi-ui, @bundu/ui, bundu ui, dashboard standard, discover standard, mz add',
  },
  { name: 'mzizi-architecture', label: 'Mzizi architecture', when: 'mzizi architecture, mzizi helix, dna helix, appshell, app shell, discovershell, discover shell, mzizi app, mzizi site, mzizi page*' },
  { name: 'mzizi-backend', label: 'Mzizi backend', when: 'mzizi backend, mzizi worker*, mzizi api, mzizi mcp, mzizi service*, api.mzizi.dev, mcp.mzizi.dev' },
  { name: 'mukoko-design', label: 'Mukoko brand files', when: 'mukoko logo*, mukoko mark, mukoko brand*, mukoko icon*, mukoko favicon*, mukoko lockup, mukoko wordmark, mukoko design, seed of life' },
  { name: 'discoverability', label: 'Discoverability', when: 'discoverability, open graph, opengraph, og image*, link preview*, mzizi seo' },
  { name: 'mzizi-design', label: 'Mzizi design', when: 'mzizi, bundu floor, african minerals, design token*, nyuchi design, nyuchi brand*, bundu design, mukoko colour*, mukoko color*, mukoko palette' },
];

const BY_NAME = new Map(bundle.skills.map((s) => [s.name, s]));

export const PLUGIN_SKILLS_VERSION: string = bundle.version;

export const PLUGIN_SKILLS: readonly (PluginSkill & { when: string })[] = FITS.map((f) => {
  const s = BY_NAME.get(f.name);
  if (!s) throw new Error(`skill not bundled: ${f.name}`);
  return { plugin: bundle.plugin, name: s.name, label: f.label, description: s.description, instructions: s.instructions, when: f.when };
});

const LETTER = '[\\p{L}\\p{N}]';
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The same rule as the app's own skills (site/src/chat/skill-fit.ts). */
export function fits(question: string, when: string): boolean {
  const text = question.normalize('NFKC');
  return when
    .split(',')
    .map((w) => w.trim())
    .filter((w) => /[\p{L}\p{N}]/u.test(w))
    .some((w) => {
      const word = escape(w.replace(/^\*|\*$/g, '')).replace(/\s+/g, '\\s+');
      const before = w.startsWith('*') ? '' : `(?:^|[^\\p{L}\\p{N}])`;
      const after = w.endsWith('*') ? '' : `(?!${LETTER})`;
      return new RegExp(before + word + after, 'iu').test(text);
    });
}

/** A short follow-up ("and on a phone?") belongs to the question before it. */
const FOLLOW_UP_WORDS = 6;
const isFollowUp = (q: string) => q.trim().split(/\s+/).length <= FOLLOW_UP_WORDS;

export function guidanceFor(question: string, previous?: string): PluginSkill[] {
  const pick = (q: string) =>
    PLUGIN_SKILLS.filter((s) => fits(q, s.when))
      .slice(0, GUIDANCE_MAX_SKILLS)
      .map(({ when: _when, ...skill }) => skill);
  const now = pick(question);
  if (now.length || !previous || !isFollowUp(question)) return now;
  return pick(previous);
}

/** The gateway's parsed body: `{ question, previous? }`. Null when it is not that. */
export function parseAsk(ask: unknown): { question: string; previous?: string } | null {
  if (!ask || typeof ask !== 'object') return null;
  const { question, previous } = ask as Record<string, unknown>;
  if (typeof question !== 'string' || !question.trim() || question.length > GUIDANCE_MAX_QUESTION) return null;
  if (previous !== undefined && typeof previous !== 'string') return null;
  return previous && previous.length <= GUIDANCE_MAX_QUESTION ? { question, previous } : { question };
}
