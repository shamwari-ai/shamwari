import { needsOwnInformation } from './personal';
import type { Message } from './types';

/**
 * What to search our sources for.
 *
 * A short follow-up says little on its own. Searched alone, "And on a desktop?" after a Mzizi question found the page
 * "Claude Desktop" (0.596, just over the limit) and showed it as a source, and "How much is it?" after a visa question
 * found nothing. Searched with the question before it, the first finds Mzizi's touch sizes (0.647) and the second the
 * visa page (0.805). Measured on our sites, 2026-12-29.
 *
 * Any other question is searched as it is: joined to the one before, it would bring back that one's pages.
 */
const FOLLOW_UP_WORDS = 8;
/** Pasted work is not a question to search with. */
const MAX_PREVIOUS = 500;
/** "And how much is it?" "And from Kenya?" "And in June?": how far back the subject may be. */
const MAX_BACK = 2;

// Starts like a follow-up, or has a word that points back. Shona and Ndebele openings still need a native speaker's
// check (#113). Unlike the plugins Worker's rule, "ok", "yes" and "no" are not follow-ups: they ask for no source.
const OPENS = /^(and|or|but|so|also|then|why|how come|what about|how about|same|ko|uye|asi|saka|nanga|njalo|kodwa|kanti)\b/iu;
const POINTS_BACK = /\b(it|its|that|these|those|them|they)\b/iu;
// "Will it rain?", "What time is it?": this "it" points at nothing. And thanks are not a question.
const STANDS_ALONE =
  /\b(rain(s|ing|y)?|hot|cold|warm|sunny|windy|weather|time|date|day|thanks|thank|thankyou|great|cool|nice|perfect|tatenda|ndatenda|maita|ngiyabonga|siyabonga)\b/iu;

export function isFollowUp(question: string): boolean {
  const q = question.trim();
  return q.split(/\s+/).length <= FOLLOW_UP_WORDS && !STANDS_ALONE.test(q) && (OPENS.test(q) || POINTS_BACK.test(q));
}

/**
 * The last question, with the ones it leans on before it. RULE 1: a question that needs the person's own information
 * is never carried into a later search, and the caller asks only where a provider may see the question.
 */
export function searchText(messages: readonly Message[]): string {
  const asked = messages.filter((m) => m.role === 'user').map((m) => m.content);
  let at = asked.length - 1;
  const parts = [asked[at] ?? ''];
  while (at > 0 && parts.length <= MAX_BACK && isFollowUp(asked[at]!)) {
    const before = asked[--at]!;
    if (!before.trim() || before.length > MAX_PREVIOUS || needsOwnInformation(before)) break;
    parts.unshift(before);
  }
  return parts.join('\n');
}
