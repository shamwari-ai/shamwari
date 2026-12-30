import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FLOOR, WANTED, generate, generateProjectPalette } from '../../scripts/chat-tokens.mjs';

// The chat's tokens are generated from @bundu/ui (scripts/chat-tokens.mjs). If the package changes a value, or someone edits the
// output by hand, this fails until the generator is run again.
describe('chat tokens', () => {
  const css = readFileSync(new URL('../../src/chat/tokens.css', import.meta.url), 'utf8');

  it('is exactly what @bundu/ui says', () => {
    expect(css).toBe(generate());
    expect(readFileSync(new URL('../../src/chat/project-palette.css', import.meta.url), 'utf8')).toBe(generateProjectPalette());
  });

  it('has every token the chat names, in light, and dark under the device scheme and data-theme', () => {
    for (const name of [...WANTED, ...FLOOR] as string[]) expect(css, name).toContain(`${name}:`);
    expect(css).toContain("@media (prefers-color-scheme: dark)");
    expect(css).toContain(":root:not([data-theme='light'])");
    expect(css).toContain(":root[data-theme='dark']");
  });

  it('keeps the Bundu floor and the Shamwari brand overlay', () => {
    expect(css).toMatch(/--target-floor: 2\.8125rem;/); // 45px on touch (Mzizi 0.17 lowered it from 49px)
    expect(css).toMatch(/--target-floor: 1\.5rem;/); // 24px with a mouse and nothing coarse, from 64rem
    expect(css).toMatch(/--inset-floor: 0\.875rem;/);
    expect(css).toMatch(/--gap-floor: 0\.4375rem;/);
    expect(css).toMatch(/--leading-floor: 1\.5;/);
    expect(css).toMatch(/--primary: var\(--color-sodalite\);/);
    expect(css).toMatch(/--ring: var\(--color-sodalite\);/);
  });

  it('keeps the label on a sodalite button readable in light and dark (WCAG AA, 4.5:1)', () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [light, ...dark] = css.split(/(?=@media \(prefers-color-scheme: dark\)|:root\[data-theme='dark'\])/);
    const read = (part: string, name: string) => new RegExp(`${name}: (#[0-9a-f]{6});`).exec(part)?.[1];
    const label = read(light, '--primary-foreground')!;
    for (const part of [light, ...dark]) {
      const button = luminance(read(part, '--color-sodalite')!);
      const text = luminance(read(part, '--primary-foreground') ?? label);
      expect((Math.max(button, text) + 0.05) / (Math.min(button, text) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
    expect(dark).toHaveLength(2);
  });

  it('is what the chat stylesheet imports, and the chat no longer pulls in Tailwind or all of @bundu/ui', () => {
    const chat = readFileSync(new URL('../../src/chat/chat.css', import.meta.url), 'utf8');
    expect(chat).toContain("@import './tokens.css';");
    expect(chat).toContain("@import '@bundu/ui/styles/pattern/mzizi-shell.css' layer(mzizi-shell);");
    expect(chat).not.toMatch(/@import ['"]tailwindcss/);
  });
});
