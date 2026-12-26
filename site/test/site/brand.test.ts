import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// The marketing site takes Shamwari's sodalite overlay from the pinned
// @bundu/ui package, not a local copy of that file.
describe('Shamwari brand overlay', () => {
  it('imports the published overlay after globals.css and keeps no local copy', () => {
    const css = readFileSync(new URL('../../src/styles/global.css', import.meta.url), 'utf8');
    const globals = css.indexOf("@import '@bundu/ui/styles/globals.css';");
    const brand = css.indexOf("@import '@bundu/ui/styles/brand-shamwari.css';");
    expect(globals).toBeGreaterThanOrEqual(0);
    expect(brand).toBeGreaterThan(globals);
    expect(css).not.toContain("./brand-shamwari.css");
    expect(existsSync(new URL('../../src/styles/brand-shamwari.css', import.meta.url))).toBe(false);
  });

  it('keeps sodalite as --primary and --ring in the pinned package overlay', () => {
    const require = createRequire(import.meta.url);
    const overlay = readFileSync(require.resolve('@bundu/ui/styles/brand-shamwari.css'), 'utf8');
    expect(overlay).toMatch(/--primary:\s*var\(--color-sodalite\);/);
    expect(overlay).toMatch(/--ring:\s*var\(--color-sodalite\);/);
    expect(require('@bundu/ui/package.json').version).toBe('0.17.0');
  });
});
