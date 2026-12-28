/**
 * Shamwari mobile theme: Mzizi React Native roles, with sodalite as the brand.
 *
 * Surfaces, text and status colours come from `MziziRoles`. Spacing, radius and
 * type sizes come from the same Mzizi scale the web chat uses. The one brand
 * overlay is sodalite (`#283593` light / `#3D5AFE` dark), matching
 * `site/src/styles/brand-shamwari.css` and `site/src/chat/tokens.css`.
 *
 * Intentional Shamwari deltas:
 * - `brand` / `onBrand` are sodalite, not Mzizi's default hematite primary
 *   (`#546E7A` / `#C9D2D7`). Dark on-brand stays `#FFFFFF` so labels on
 *   `#3D5AFE` keep contrast; the web chat uses a dark on-primary in dark mode.
 * - Assistant bubbles use sodalite-container / sodalite-on-container from
 *   tokens.json (`#E8EAF6`/`#141A5C`, `#0D1442`/`#C5CAE9`). The RN roles file
 *   names the dark on-container `#C7CCEA` under assuranceDocumentedOnContainer.
 * - Named Mzizi fonts (Noto Sans, JetBrains Mono) are recorded on `MziziFonts`
 *   but not bundled yet, so the UI keeps the platform sans and `monospace`.
 * - Chat headings use h4 / body-large / body (21 / 18 / 17), not page-level
 *   h1–h3, so a heading still fits in a bubble.
 */
import {
  MziziColors,
  MziziFonts,
  MziziRadius,
  MziziRoles,
  MziziSpacing,
} from './mzizi-tokens';

export { MziziColors, MziziFonts, MziziRadius, MziziRoles, MziziSpacing };

/** tokens.json sodalite-container / sodalite-on-container (AI surface). */
const sodaliteContainer = { light: '#E8EAF6', dark: '#0D1442' } as const;
const onSodaliteContainer = { light: '#141A5C', dark: '#C5CAE9' } as const;

export const light = {
  base: MziziRoles.light.base,
  surface: MziziRoles.light.surface,
  container: MziziRoles.light.container,
  brand: MziziColors.sodaliteLight,
  onBrand: MziziRoles.light.heroText,
  text: MziziRoles.light.textPrimary,
  muted: MziziRoles.light.mutedForeground,
  sodaliteContainer: sodaliteContainer.light,
  onSodaliteContainer: onSodaliteContainer.light,
  warn: MziziRoles.light.statusWarning,
} as const;

export const dark = {
  base: MziziRoles.dark.base,
  surface: MziziRoles.dark.surface,
  container: MziziRoles.dark.container,
  brand: MziziColors.sodaliteDark,
  onBrand: MziziRoles.dark.heroText,
  text: MziziRoles.dark.textPrimary,
  muted: MziziRoles.dark.mutedForeground,
  sodaliteContainer: sodaliteContainer.dark,
  onSodaliteContainer: onSodaliteContainer.dark,
  warn: MziziRoles.dark.statusWarning,
} as const;

export type Theme = typeof light | typeof dark;

/** Touch layout: Mzizi space, radius, hit area, and type (phone sizes). */
export const layout = {
  xs: MziziSpacing.xs,
  sm: MziziSpacing.sm,
  md: MziziSpacing.md,
  base: MziziSpacing.base,
  lg: MziziSpacing.lg,
  xl: MziziSpacing.xl,
  gap: MziziRoles.size.spacingGapFloor,
  inset: MziziRoles.size.spacingInsetFloor,
  pageX: MziziRoles.size.spacingPageX,
  controlX: MziziRoles.size.spacingControlX,
  chipX: MziziRoles.size.spacingChipX,
  touch: MziziRoles.size.spacingTouch,
  field: MziziRoles.size.spacingField,
  radiusXs: MziziRadius.xs,
  radiusSm: MziziRadius.sm,
  radiusMd: MziziRadius.md,
  radiusLg: MziziRadius.lg,
  radiusXl: MziziRadius.xl,
  radiusFull: MziziRadius.full,
  radiusCard: MziziRoles.radius.radiusCard,
  body: 17,
  bodyLine: 27,
  title: 18,
  heading: 21,
  small: 14,
  smallLine: 21,
} as const;
