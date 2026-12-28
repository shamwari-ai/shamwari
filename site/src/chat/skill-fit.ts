/**
 * Does a question fit a skill? Decided on this device, from the words in the skill's own `metadata.when` (SKILL.md), so the
 * person never has to pick a skill first and no question goes anywhere to be sorted (owner, 2026-12-28).
 *
 * `when` is a list of words or phrases parted by commas. Each one matches whole words, whatever their case. A `*` at the end
 * matches any ending (translat* is translate, translated, translation). A `*` in front matches any beginning, which Shona and
 * Ndebele need: *mutemo is mutemo, pamutemo and nemutemo.
 */
const LETTER = '[\\p{L}\\p{N}]';
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function fits(question: string, when: string | undefined): boolean {
  const text = question.normalize('NFKC');
  return (when ?? '')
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

/** The words of a short follow-up ("and for 2025?"), which belongs to the question before it. */
const FOLLOW_UP_WORDS = 6;
export const isFollowUp = (question: string): boolean => question.trim().split(/\s+/).length <= FOLLOW_UP_WORDS;
