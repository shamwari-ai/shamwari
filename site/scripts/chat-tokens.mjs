// The chat's design tokens: the few Mzizi custom properties Shamwari Chat uses, taken from @bundu/ui at build time.
//
// The chat used to import all of @bundu/ui's tokens.css, color-scheme.css and density.css (every mineral, heritage tone,
// status, tier and chart colour, about 13 KB gzipped) and then Tailwind on top, for a page that uses about thirty values.
// This reads the same files and writes only the properties the chat names (and the ones those refer to), with their
// values unchanged, for light, dark (following the device, or data-theme), the brand overlay and the Bundu floor.
//
//   node scripts/chat-tokens.mjs           write src/chat/tokens.css
//   node scripts/chat-tokens.mjs --check   fail if src/chat/tokens.css is not what @bundu/ui says (CI, test/app/tokens.test.ts)
//
// Change a value in @bundu/ui (the registry), not in the output.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '../src/chat/tokens.css');
const PALETTE_OUT = join(here, '../src/chat/project-palette.css');

/** What the chat's CSS names. Anything these refer to with var() comes along. */
export const WANTED = [
  '--background',
  '--foreground',
  '--card',
  '--muted',
  '--muted-foreground',
  '--border',
  '--border-control',
  '--input',
  '--primary',
  '--primary-foreground',
  '--ring',
  '--scrim',
  '--destructive',
  '--destructive-text',
  '--status-success-text',
  '--status-warning-text',
  '--info',
  '--color-sodalite',
  '--color-sodalite-container',
  '--color-sodalite-on-container',
  // All seven minerals are needed by the shared MineralStrip, in both themes.
  '--color-cobalt',
  '--color-tanzanite',
  '--color-malachite',
  '--color-gold',
  '--color-terracotta',
  '--color-copper',
  '--popover-foreground',
  '--radius-sm',
  '--radius-md',
  '--radius-lg',
  '--radius-xl',
  '--radius-full',
  // The surface ladder: page (--background, the base step), panel, container, overlay, raised.
  '--surface',
  '--container',
  '--overlay',
  '--raised',
  '--popover',
  '--surface-muted',
  // The shared profile card and settings groups (@bundu/ui styles/pattern/mzizi-profile.css, loaded with Settings).
  '--font-family-serif',
  '--radius-unit',
  '--mineral-cobalt-light',
  '--mineral-tanzanite-light',
  '--mineral-malachite-light',
  '--mineral-gold-light',
  '--mineral-terracotta-light',
  '--mineral-sodalite-light',
  '--mineral-copper-light',
];
/** The Bundu floor (density.css): sizes, never colours. */
export const FLOOR = [
  '--fs-h1',
  '--fs-h2',
  '--fs-h3',
  '--fs-h4',
  '--fs-body-lg',
  '--fs-body',
  '--fs-small',
  '--fs-caption',
  '--lh-body',
  '--target-floor',
  '--inset-floor',
  '--gap-floor',
  '--leading-floor',
  '--control-floor',
  '--size-control-sm',
  '--space-page-x',
  '--space-page-x-wide',
  '--space-pill-x-dense',
  '--space-card-dense',
  '--space-control-gap',
];

const require = createRequire(import.meta.url);
const styles = dirname(require.resolve('@bundu/ui/styles/tokens.css'));
const read = (f) => readFileSync(join(styles, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const version = JSON.parse(readFileSync(join(styles, '../package.json'), 'utf8')).version;

/** The custom properties declared in the first block whose selector matches `selector`. */
function block(css, selector) {
  const at = css.indexOf(selector);
  if (at < 0) throw new Error(`chat-tokens: no ${selector} block`);
  const open = css.indexOf('{', at);
  let depth = 0;
  let end = open;
  for (; end < css.length; end++) {
    if (css[end] === '{') depth++;
    else if (css[end] === '}' && --depth === 0) break;
  }
  const props = new Map();
  for (const m of css.slice(open + 1, end).matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) props.set(m[1], m[2].trim().replace(/\s+/g, ' '));
  return props;
}

/** `names` and everything they refer to, in a stable order. */
function close(names, ...sources) {
  const out = new Map();
  const add = (n) => {
    if (out.has(n)) return;
    const v = sources.map((s) => s.get(n)).find((x) => x !== undefined);
    if (v === undefined) throw new Error(`chat-tokens: ${n} is not defined in @bundu/ui`);
    out.set(n, v);
    for (const [, dep] of v.matchAll(/var\(\s*(--[\w-]+)/g)) add(dep);
  };
  names.forEach(add);
  return out;
}

export function generate() {
  const tokens = read('tokens.css');
  const density = read('density.css');
  const brand = read('brand-shamwari.css');
  const lightAll = block(tokens, ':root');
  const darkAll = block(tokens, '[data-theme="dark"]');
  const brandLight = block(brand, ':root');
  // The overlay comes last, so it wins: --primary and --ring are sodalite.
  // A dark value can refer to a property the light ones do not (dark --card is var(--surface)): close over both until stable.
  let names = WANTED;
  let light;
  let dark;
  for (;;) {
    light = close(names, brandLight, lightAll);
    dark = new Map();
    for (const n of light.keys()) {
      const v = brandLight.get(n) ?? darkAll.get(n);
      // Mzizi's dark label is near black, chosen for its own light-blue primary. The overlay swaps in sodalite, where near
      // black is only 3.4:1, so the label stays white in the dark too (5.1:1).
      if (n === '--primary-foreground') continue;
      if (v !== undefined && v !== light.get(n)) dark.set(n, v);
    }
    const more = [...dark.values()].flatMap((v) => [...v.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1])).filter((n) => !light.has(n));
    if (!more.length) break;
    names = [...names, ...more];
  }
  const floor = close(FLOOR, block(density, ':root'));
  const desktopAt = density.indexOf('@media (min-width: 64rem) and (pointer: fine)');
  const desktopAll = block(density.slice(desktopAt), ':root');
  const desktop = new Map([...desktopAll].filter(([n]) => floor.has(n)));
  const decl = (m, pad = '  ') => [...m].map(([n, v]) => `${pad}${n}: ${v};`).join('\n');
  return `/* GENERATED by scripts/chat-tokens.mjs from @bundu/ui ${version}. Do not edit: change the registry, then run it again.
   Only what the chat uses, with Mzizi's own values: light, dark (the device's choice, or data-theme), the Shamwari brand
   overlay (--primary and --ring are sodalite) and the Bundu floor (17px body, 14px text, a 45px hit region, 14px inset,
   7px gaps, 1.5 leading; controls drawn at 33px only with a mouse from 64rem). */
:root {
  color-scheme: light dark;
${decl(light)}
${decl(floor)}
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
    color-scheme: dark;
${decl(dark, '    ')}
  }
}
:root[data-theme='dark'] {
  color-scheme: dark;
${decl(dark)}
}
:root[data-theme='light'] {
  color-scheme: light;
}
@media (min-width: 64rem) and (pointer: fine) and (hover: hover) and (not (any-pointer: coarse)) {
  :root {
${decl(desktop, '    ')}
  }
}
`;
}

// Project settings are lazy. Keep their full palette outside the initial chat stylesheet.
export function generateProjectPalette() {
  const tokens = read('tokens.css');
  const light = block(tokens, ':root');
  const dark = block(tokens, '[data-theme="dark"]');
  const { color } = JSON.parse(readFileSync(join(styles, '../tokens.json'), 'utf8'));
  const tones = Object.values(color).flatMap((palette) => Object.keys(palette));
  const properties = tones.map((tone) => `--color-${tone}`);
  const declarations = (theme) => properties.map((name) => `  --project-${name.slice(2)}: ${theme.get(name) ?? light.get(name)};`).join('\n');
  const selectors = tones.map((tone) => `[data-tone='${tone}'] { --project-accent: var(--project-color-${tone}); }`).join('\n');
  return `/* Generated by scripts/chat-tokens.mjs from @bundu/ui ${version}. */
:root {
${declarations(light)}
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme='light']) {
${declarations(dark)}
  }
}
:root[data-theme='dark'] {
${declarations(dark)}
}
${selectors}
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [path, css] of [[OUT, generate()], [PALETTE_OUT, generateProjectPalette()]]) {
    if (process.argv.includes('--check')) {
      if (readFileSync(path, 'utf8') !== css) {
        console.error(`${path} is not what @bundu/ui says: run node scripts/chat-tokens.mjs`);
        process.exit(1);
      }
    } else {
      writeFileSync(path, css);
      console.log(`wrote ${path} (${css.length} bytes)`);
    }
  }
}
