import type { GroundChunk } from '../src/types';

/**
 * Checks one answer against the sources it was given (#107). No model and no network: the same answer always gets the
 * same result, so this can gate a release.
 *
 * What it catches: a link, section, instrument or figure that is in the answer but in none of its sources. What it
 * does not catch: a sentence with no figure in it that the source does not support. That still needs a person to read.
 */

export type ProblemKind =
  | 'invented_link'
  | 'invented_reference'
  | 'unsupported_figure'
  | 'no_source_named'
  | 'missing_fact'
  | 'forbidden_claim';

export interface Problem {
  kind: ProblemKind;
  detail: string;
}

export interface Expectation {
  /** Phrases (regular expressions, any case) a right answer contains. */
  mustSay?: string[];
  /** Phrases a right answer never contains, such as a rate that is no longer the law. */
  mustNotSay?: string[];
}

const squash = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[‐-―−]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .toLowerCase();

const URL_RE = /https?:\/\/[^\s<>()[\]"'`*]+/g;
const address = (u: string) =>
  u
    .replace(/[.,;:!?]+$/, '')
    .replace(/^https?:\/\/(www\.)?/, '')
    .replace(/\/(?=$|#|\?)/, '')
    .toLowerCase();
const page = (u: string) => address(u).split(/[#?]/)[0]!;

/** "section 56", "s 56(1)", "Chapter 23:06", "SI 110 of 2024", "Act No. 7 of 2025". */
const REFERENCES: readonly RegExp[] = [
  /\b(?:sections?|ss?\.?)\s*(\d{1,3}[a-z]{0,2})\b/gi,
  /\bchapter\s*(\d{1,2}:\d{2})\b/gi,
  /\b(?:s\.?\s?i\.?|statutory instrument)\s*(?:no\.?\s*)?(\d{1,3}[a-z]?\s*(?:of|\/)\s*\d{4})\b/gi,
  /\bact\s*(?:\(?no\.?\s*)(\d{1,3}\)?\s*of\s*\d{4})\b/gi,
];

export function references(text: string): string[] {
  const out = new Set<string>();
  for (const re of REFERENCES) for (const m of squash(text).matchAll(re)) out.add(m[1]!.replace(/[\s)]/g, '').replace('/', 'of'));
  return [...out];
}

/** Figures that matter if wrong. List numbering ("1." at a line start) is not a figure. */
export function figures(text: string): string[] {
  const body = text.replace(URL_RE, ' ').replace(/^\s*(?:\d{1,2}[.)]|[-*])\s+/gm, ' ').replace(/\[\d{1,2}\]/g, ' ');
  const out = new Set<string>();
  for (const m of body.matchAll(/\d+(?:[,\u00a0\u202f ]\d{3})*(?:\.\d+)?/g)) out.add(canonical(m[0]));
  return [...out];
}

const canonical = (n: string) => {
  const plain = n.replace(/[^\d.]/g, '');
  // A phone number keeps its leading zero; a decimal loses trailing ones (15.50 is 15.5).
  return plain.includes('.') ? plain.replace(/0+$/, '').replace(/\.$/, '') : plain;
};

const WORDS = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');

export function checkAnswer(
  question: string,
  answer: string,
  sources: readonly GroundChunk[],
  expect: Expectation = {},
): Problem[] {
  const problems: Problem[] = [];
  const given = sources.map((c) => [c.title, c.heading, c.authority, c.effective_from, c.source_url, c.content].filter(Boolean).join('\n')).join('\n\n');
  const known = `${question}\n${given}`;

  const pages = new Set([...(known.match(URL_RE) ?? [])].map(page));
  const links = [...new Set(answer.match(URL_RE) ?? [])];
  for (const l of links) if (!pages.has(page(l))) problems.push({ kind: 'invented_link', detail: l });

  const haveRefs = new Set(references(known));
  for (const r of references(answer)) if (!haveRefs.has(r)) problems.push({ kind: 'invented_reference', detail: r });

  const haveFigures = new Set(figures(known));
  const knownWords = ` ${squash(known).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const refParts = new Set(references(answer).flatMap((r) => r.match(/\d+/g) ?? []));
  for (const f of figures(answer)) {
    if (haveFigures.has(f) || refParts.has(f)) continue;
    const word = WORDS[Number(f)];
    if (word && knownWords.includes(` ${word} `)) continue;
    problems.push({ kind: 'unsupported_figure', detail: f });
  }

  if (sources.length > 0) {
    const said = squash(answer);
    const named = sources.some(
      (c) =>
        (c.source_url && links.some((l) => page(l) === page(c.source_url!))) ||
        [c.title, c.title.split(' — ')[0]!, c.authority].some((t) => t && t.length > 3 && said.includes(squash(t))),
    );
    if (!named) problems.push({ kind: 'no_source_named', detail: `${sources.length} given, none named` });
  }

  for (const p of expect.mustSay ?? []) if (!new RegExp(p, 'i').test(answer)) problems.push({ kind: 'missing_fact', detail: p });
  for (const p of expect.mustNotSay ?? []) {
    const m = new RegExp(p, 'i').exec(answer);
    if (m) problems.push({ kind: 'forbidden_claim', detail: m[0] });
  }
  return problems;
}
