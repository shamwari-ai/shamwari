/** Text other people wrote (a listing, a place name), cut to one short line so it can't pass for instructions. */
export const line = (v: unknown, max = 100) => (typeof v === 'string' ? v.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, max) : '');
