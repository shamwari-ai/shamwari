import sans from '@fontsource-variable/noto-sans/files/noto-sans-latin-wght-normal.woff2?url';
import serif from '@fontsource/noto-serif/files/noto-serif-latin-600-normal.woff2?url';

/**
 * Mzizi's typefaces, the ones Mukoko Events, News and Weather are set in: Noto Sans for everything read or pressed, Noto
 * Serif for page titles. About 62 KB together, from this origin, and never in the way: the page paints in the device's own
 * font first and changes over once both files are here (html[data-fonts='noto'], chat.css). They are immutable, so a
 * device fetches them once. Someone saving data, or on 2G, keeps the device's font and downloads nothing.
 */
interface NetworkHints {
  saveData?: boolean;
  effectiveType?: string;
}

export const wantsFonts = (net?: NetworkHints): boolean => !net?.saveData && !/2g$/.test(net?.effectiveType ?? '');

export async function startFonts(doc: Document = document, net = (navigator as Navigator & { connection?: NetworkHints }).connection): Promise<void> {
  const done = (which: 'noto' | 'device') => void (doc.documentElement.dataset.fonts = which);
  if (!wantsFonts(net) || typeof FontFace === 'undefined') return done('device');
  try {
    const faces = await Promise.all([
      new FontFace('Shamwari Sans', `url(${sans}) format('woff2')`, { weight: '100 900' }).load(),
      new FontFace('Shamwari Serif', `url(${serif}) format('woff2')`, { weight: '600' }).load(),
    ]);
    for (const face of faces) doc.fonts.add(face);
    done('noto');
  } catch {
    done('device'); // offline before the first download, or signed out: the device's font is complete on its own
  }
}
