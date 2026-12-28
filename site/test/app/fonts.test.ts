import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { wantsFonts } from '../../src/chat/fonts';

describe('the typefaces (issue #488)', () => {
  it('are fetched on an ordinary connection, and when the browser says nothing about it', () => {
    expect(wantsFonts(undefined)).toBe(true);
    expect(wantsFonts({ effectiveType: '4g', saveData: false })).toBe(true);
    expect(wantsFonts({ effectiveType: '3g' })).toBe(true);
  });

  it('are never fetched for someone saving data or on 2G', () => {
    expect(wantsFonts({ effectiveType: '4g', saveData: true })).toBe(false);
    expect(wantsFonts({ effectiveType: '2g' })).toBe(false);
    expect(wantsFonts({ effectiveType: 'slow-2g' })).toBe(false);
  });

  it('keep monospace for code, keys and request ids', () => {
    const css = readFileSync(new URL('../../src/chat/chat.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const mono = [...css.matchAll(/([^{}]+)\{[^{}]*font-family: var\(--mono\)/g)].map((m) => m[1]!.trim().replace(/\s+/g, ' '));
    // .settings-section h3 goes with the Settings redesign.
    expect(mono).toEqual(['kbd, code, pre', '.why-id code', '.settings-section h3']);
  });
});
