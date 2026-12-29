import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(new URL(`../../src/chat/${name}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const chat = read('chat.css');
const declared = (css: string) => new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
/** Every `property: value` in the chat's stylesheet whose property matches. */
const values = (property: RegExp) =>
  [...chat.matchAll(/(?<=[{;]\s*)([\w-]+)\s*:\s*([^;{}]+)/g)].filter((m) => property.test(m[1]!)).map((m) => `${m[1]}: ${m[2]!.trim()}`);

describe('the chat stylesheet uses names, not typed values', () => {
  it('imports the names after the tokens they are made from', () => {
    expect(chat.indexOf("@import './names.css';")).toBeGreaterThan(chat.indexOf("@import './tokens.css';"));
  });

  it('reads the declarations it checks', () => {
    expect(values(/^font-size$/).length).toBeGreaterThan(20);
    expect(values(/^border/).length).toBeGreaterThan(20);
  });

  it('types no colour', () => {
    expect(chat.match(/#[0-9a-f]{3,8}\b(?=[^{}]*[;}])|\b(?:rgba?|hsla?|oklch|oklab|color-mix)\([^;]*/gi) ?? []).toEqual([]);
  });

  it('types no text size', () => {
    expect(values(/^font(-size)?$/).filter((v) => !/var\(--|inherit/.test(v))).toEqual([]);
  });

  it('types no shadow, and no line in a colour of its own', () => {
    expect(values(/^box-shadow$/).filter((v) => !/^box-shadow: (none|var\(--shadow-[\w-]+\)|inset .*var\(--foreground\))$/.test(v))).toEqual([]);
    const lines = values(/^(border|outline)(-(block|inline|top|right|bottom|left)(-(start|end))?)?$/);
    expect(lines.filter((v) => !/: (0|none|var\(--[\w-]+\)|.*(transparent|currentColor|Highlight))$/.test(v))).toEqual([]);
  });

  it('uses only names that exist', () => {
    const known = new Set([...declared(chat), ...declared(read('names.css')), ...declared(read('tokens.css'))]);
    const used = [...chat.matchAll(/var\((--[\w-]+)\s*(,)?/g)].filter((m) => !m[2]).map((m) => m[1]!);
    expect([...new Set(used)].filter((n) => !known.has(n))).toEqual([]);
  });
});
