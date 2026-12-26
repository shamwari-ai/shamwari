import { describe, expect, it } from 'vitest';
import { chromeLayout, composerPrimary, isTab, TABS, tabLabel } from '../src/lib/chrome';
import { layout } from '../src/lib/theme';
import { MziziRadius, MziziRoles } from '../src/lib/mzizi-tokens';

describe('bottom chrome', () => {
  it('has the four owner tabs, in order', () => {
    expect(TABS).toEqual(['chat', 'projects', 'code', 'artifacts']);
    expect(TABS.map(tabLabel)).toEqual(['Chat', 'Projects', 'Code', 'Artifacts']);
    expect(isTab('chat')).toBe(true);
    expect(isTab('settings')).toBe(false);
  });

  it('uses Mzizi touch, pill and spacing numbers from the token module', () => {
    expect(chromeLayout.touch).toBe(MziziRoles.size.spacingTouch);
    expect(chromeLayout.pill).toBe(MziziRadius.full);
    expect(chromeLayout.md).toBe(layout.md);
    expect(chromeLayout.radiusCard).toBe(MziziRoles.radius.radiusCard);
  });

  it('the circular button stops, sends, or starts voice', () => {
    expect(composerPrimary({ busy: true, draft: 'hello' })).toBe('stop');
    expect(composerPrimary({ busy: false, draft: 'hello' })).toBe('send');
    expect(composerPrimary({ busy: false, draft: '   ' })).toBe('voice');
  });
});
