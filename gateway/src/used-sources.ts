import type { GroundChunk } from './types';

/**
 * The sources an answer used, out of those the model was given.
 *
 * People were shown everything that was searched up. "What is the VAT rate?" listed a border-costs page that never
 * mentions VAT, under an answer that rightly ignored it. The instructions (`BASE` in ground.ts) tell the model to cite
 * each source it uses by name or link, so the answer itself says which ones count.
 *
 * Checked on 40 saved answers from eval/live.ts (2026-12-29). In 9 every page listed was unrelated, and all are dropped.
 * The other 31 name at least one: 30 by title or link, one only by its site. A related page the answer does not name is
 * dropped too.
 */
const flat = (s: string) => ` ${s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const page = (url: string) => url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').split(/[#?]/)[0]!.replace(/(\.md)?[.,;:!]*\/*$/, '');

export function usedSources(answer: string, chunks: GroundChunk[]): GroundChunk[] {
  const said = flat(answer);
  const links = new Set((answer.match(/(?:https?:\/\/|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\/)[^\s<>()[\]"'`*]+/g) ?? []).map(page));
  const says = (name: string | null) => !!name && flat(name).trim().length > 3 && said.includes(flat(name));
  const named = chunks.filter((c) => (c.source_url && links.has(page(c.source_url))) || says(c.title));
  // A live fact (the weather in a town) was fetched for this question and is the answer to it, named or not.
  const live = chunks.filter((c) => c.resource_type === 'live data');
  if (named.length) return chunks.filter((c) => named.includes(c) || live.includes(c));
  // Named only by whose it is ("according to Zimbabwe Travel Information").
  const byOwner = chunks.filter((c) => says(c.authority));
  if (byOwner.length) return chunks.filter((c) => byOwner.includes(c) || live.includes(c));
  // Nothing named. A web page came only because it resembled the question, so it goes. The others were asked for (a
  // project's repository, a plugin's subject) or are vetted law: showing one too many beats hiding where it came from.
  return chunks.filter((c) => c.resource_type !== 'web page');
}
