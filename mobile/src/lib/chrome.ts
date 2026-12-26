/**
 * Bottom chrome: the four tabs and the composer actions. Drawing lives in
 * App.tsx; this file is what the tests drive.
 *
 * Spacing, touch and pill radius come from `theme.layout`, which maps the
 * Mzizi React Native tokens in `mzizi-tokens.ts` (#446).
 */
import { layout } from './theme';

export const TABS = ['chat', 'projects', 'code', 'artifacts'] as const;
export type TabId = (typeof TABS)[number];

export const chromeLayout = {
  touch: layout.touch,
  field: layout.field,
  md: layout.md,
  sm: layout.sm,
  xs: layout.xs,
  pill: layout.radiusFull,
  radiusCard: layout.radiusCard,
  body: layout.body,
  small: layout.small,
} as const;

export function isTab(v: unknown): v is TabId {
  return typeof v === 'string' && (TABS as readonly string[]).includes(v);
}

export type ComposerAction = 'plus' | 'mic' | 'voice' | 'send' | 'stop';

/** What the right-hand circular button does: stop while busy, send when there is text, otherwise voice. */
export function composerPrimary(opts: { busy: boolean; draft: string }): ComposerAction {
  if (opts.busy) return 'stop';
  if (opts.draft.trim()) return 'send';
  return 'voice';
}

export function tabLabel(tab: TabId): string {
  switch (tab) {
    case 'chat': return 'Chat';
    case 'projects': return 'Projects';
    case 'code': return 'Code';
    case 'artifacts': return 'Artifacts';
  }
}
