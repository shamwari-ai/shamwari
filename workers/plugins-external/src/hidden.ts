/**
 * Text a person cannot see but a model reads: zero-width, direction, tag, filler, private-use and control characters. The
 * two joiners and the emoji selector are let through, for emoji and Persian, unless they come in runs that mean nothing.
 */
const HIDDEN = /(?![\u200C\u200D\uFE0F\t\n\r])[\p{Default_Ignorable_Code_Point}\p{C}]|[\u200C\u200D\uFE0F]{3,}/u;
const ALL = new RegExp(HIDDEN, 'gu');

export const hides = (text: string): boolean => HIDDEN.test(text);

/** One line of a stranger's text, safe to show. */
export const line = (v: unknown, max: number): string =>
  typeof v === 'string'
    ? [...v.replace(/\s+/g, ' ').replace(ALL, '').trim()].slice(0, max).join('')
    : '';
