import { readFileSync, readdirSync } from 'node:fs';
import { expect, test } from 'vitest';

// A coloured or grey line down one side of a card, a note or a quote is not Mzizi's look: a part is soft with no edge,
// or has a thin edge all round (mzizi-dev/mzizi-registry#973). Lines between rows (`border-block-*`) are fine.
const SIDE = /border-(?:left|inline-start)(?:-width)?\s*:\s*(?!0|none)[^;]+/g;
const DIR = new URL('../../src/chat/', import.meta.url);

test('no part of the chat draws a line down its starting side', () => {
  const found = readdirSync(DIR)
    .filter((name) => name.endsWith('.css'))
    .flatMap((name) => (readFileSync(new URL(name, DIR), 'utf8').match(SIDE) ?? []).map((rule) => `${name}: ${rule}`));
  expect(found).toEqual([]);
});
