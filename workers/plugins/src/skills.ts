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

/** One at most, and only the parts of it that fit: it travels with the question, and the person's usage pays for it. */
export const GUIDANCE_MAX_SKILLS = 1;
/**
 * The most of one skill that goes with a question. The largest is 62 KB, about 17,000 tokens: sent whole, one Mzizi
 * question cost what ten others do (seen live, 2026-12-29). A skill that is larger than this is cut to the parts that
 * share words with the question (`partsFor`).
 */
export const GUIDANCE_MAX_CHARS = 10_000;
/** A larger part is split at blank lines, so that one long section does not take the whole allowance. */
const PART_MAX_CHARS = 2_000;
/** How much of a skill's opening, before its first heading, always goes: it says what the skill is. */
const OPENING_MAX_CHARS = 1_500;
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

const STOP = new Set(
  'the and for with that this what which when where how why who are was were does did can could should would has have had not you your our from into about than then them they its use using mzizi there here any all one two get make made need want like just also more most some such very will shall may might'.split(' '),
);

/** The words of a question worth looking for: three letters or more, not the common ones. */
function wordsOf(question: string): string[] {
  const found = question.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]{2,}/gu) ?? [];
  return [...new Set(found.filter((w) => !STOP.has(w)))].slice(0, 40);
}

interface Part {
  heading: string;
  text: string;
}

/** Blocks of text parted by blank lines, a code block kept in one piece. `isHeading` is false inside a code block. */
function blocksOf(text: string): { text: string; isHeading: boolean }[] {
  const blocks: { text: string; isHeading: boolean }[] = [];
  let lines: string[] = [];
  let fenced = false;
  const push = () => {
    if (lines.some((l) => l.trim())) blocks.push({ text: lines.join('\n').trim(), isHeading: /^#{2,3} /.test(lines[0] ?? '') });
    lines = [];
  };
  for (const line of text.split('\n')) {
    if (!fenced && (!line.trim() || /^#{2,3} /.test(line))) push();
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (line.trim() || fenced) lines.push(line);
  }
  push();
  return blocks;
}

/** A skill as its opening and its sections, a long section in pieces. A `##` line inside a code block is not a heading. */
function partsOf(instructions: string): { opening: string; parts: Part[] } {
  let opening = '';
  let open = true;
  const parts: Part[] = [];
  let heading = '';
  let piece = '';
  const push = () => {
    if (piece) parts.push({ heading, text: piece.startsWith(heading) ? piece : `${heading} (continued)\n\n${piece}` });
    piece = '';
  };
  for (const block of blocksOf(instructions)) {
    if (block.isHeading) {
      push();
      open = false;
      heading = block.text.split('\n', 1)[0]!.trim();
    }
    if (open) {
      // Whole blocks only, so the opening never stops inside a code block or a sentence.
      if (opening.length + block.text.length <= OPENING_MAX_CHARS) opening += (opening ? '\n\n' : '') + block.text;
      else open = false;
      if (open) continue;
      heading = '';
    }
    if (piece && piece.length + block.text.length > PART_MAX_CHARS) push();
    piece += (piece ? '\n\n' : '') + block.text;
  }
  push();
  return { opening, parts };
}

/**
 * The parts of a skill that fit a question, in the skill's own order, within `max` characters. A skill that fits whole
 * is returned whole. Otherwise: its opening, then the parts that share the most words with the question (a word in a
 * heading counts three times), then, if room is left, the parts that follow from the top.
 */
export function partsFor(instructions: string, question: string, max = GUIDANCE_MAX_CHARS): string {
  if (instructions.length <= max) return instructions;
  const { opening, parts } = partsOf(instructions);
  const words = wordsOf(question);
  const scored = parts.map((p, at) => {
    const heading = p.heading.toLowerCase();
    const text = p.text.toLowerCase();
    return { at, p, score: words.reduce((n, w) => n + (heading.includes(w) ? 3 : text.includes(w) ? 1 : 0), 0) };
  });
  const head = opening;
  let left = max - head.length;
  const kept = new Set<number>();
  for (const s of [...scored].sort((a, b) => b.score - a.score || a.at - b.at)) {
    const cost = s.p.text.length + 2;
    if (cost > left) continue;
    kept.add(s.at);
    left -= cost;
  }
  return [head, ...scored.filter((s) => kept.has(s.at)).map((s) => s.p.text)].filter(Boolean).join('\n\n');
}

/** A short follow-up ("and on a phone?") belongs to the question before it. */
const FOLLOW_UP_WORDS = 6;
/**
 * How a question that leans on the one before it starts ("and on a desktop?"), or a word in it that points back
 * ("why is it 45px?"). A short question with neither stands alone: "What is the capital of Zambia?" asked after a
 * Mzizi question is not about Mzizi (seen live, 2026-12-29: it was given the skill again).
 */
const LEANS = /^\s*(and|or|but|so|also|then|why|how come|what about|how about|same|ok|okay|yes|no)\b|\b(it|its|that|this|these|those|them|they|there|one|ones|instead|too|else)\b/iu;
const isFollowUp = (q: string) => q.trim().split(/\s+/).length <= FOLLOW_UP_WORDS && LEANS.test(q);

export function guidanceFor(question: string, previous?: string): PluginSkill[] {
  const pick = (q: string, about: string) =>
    PLUGIN_SKILLS.filter((s) => fits(q, s.when))
      .slice(0, GUIDANCE_MAX_SKILLS)
      .map(({ when: _when, ...skill }) => ({ ...skill, instructions: partsFor(skill.instructions, about) }));
  const now = pick(question, question);
  if (now.length || !previous || !isFollowUp(question)) return now;
  return pick(previous, `${previous} ${question}`);
}

/** The gateway's parsed body: `{ question, previous? }`. Null when it is not that. */
export function parseAsk(ask: unknown): { question: string; previous?: string } | null {
  if (!ask || typeof ask !== 'object') return null;
  const { question, previous } = ask as Record<string, unknown>;
  if (typeof question !== 'string' || !question.trim() || question.length > GUIDANCE_MAX_QUESTION) return null;
  if (previous !== undefined && typeof previous !== 'string') return null;
  return previous && previous.length <= GUIDANCE_MAX_QUESTION ? { question, previous } : { question };
}
