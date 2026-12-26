import { describe, expect, it } from 'vitest';
import {
  MziziColors, MziziFonts, MziziRadius, MziziRoles, MziziSpacing,
} from '../src/lib/mzizi-tokens';
import { dark, layout, light } from '../src/lib/theme';

describe('Mzizi RN tokens', () => {
  it('pins the sodalite pair Shamwari uses as its brand accent', () => {
    expect(MziziColors.sodaliteLight).toBe('#283593');
    expect(MziziColors.sodaliteDark).toBe('#3D5AFE');
  });

  it('pins the spacing and radius scales from the React Native module', () => {
    expect(MziziSpacing).toEqual({ xs: 5, sm: 9, md: 12, base: 17, lg: 24, xl: 35 });
    expect(MziziRadius).toEqual({ xs: 5, sm: 7, md: 12, lg: 14, xl: 17, full: 9999 });
    expect(MziziRoles.size.spacingTouch).toBe(45);
    expect(MziziRoles.size.spacingGapFloor).toBe(7);
    expect(MziziRoles.radius.radiusCard).toBe(14);
    expect(MziziFonts.sans).toBe('Noto Sans');
  });

  it('pins the shared surface ladder', () => {
    expect(MziziRoles.light.base).toBe('#F3F3F1');
    expect(MziziRoles.light.surface).toBe('#EEEEEC');
    expect(MziziRoles.light.container).toBe('#E5E4E1');
    expect(MziziRoles.dark.base).toBe('#0E0D0C');
    expect(MziziRoles.dark.surface).toBe('#131211');
    expect(MziziRoles.dark.container).toBe('#1E1D1A');
  });
});

describe('Shamwari theme overlay', () => {
  it('maps light and dark roles and keeps sodalite as brand', () => {
    expect(light.brand).toBe('#283593');
    expect(dark.brand).toBe('#3D5AFE');
    expect(light.base).toBe(MziziRoles.light.base);
    expect(dark.base).toBe(MziziRoles.dark.base);
    expect(light.text).toBe(MziziRoles.light.textPrimary);
    expect(dark.text).toBe(MziziRoles.dark.textPrimary);
    expect(light.muted).toBe(MziziRoles.light.mutedForeground);
    expect(dark.muted).toBe(MziziRoles.dark.mutedForeground);
    expect(light.warn).toBe(MziziRoles.light.statusWarning);
    expect(dark.warn).toBe(MziziRoles.dark.statusWarning);
  });

  it('keeps the tokens.json sodalite container pair for assistant surfaces', () => {
    expect(light.sodaliteContainer).toBe('#E8EAF6');
    expect(light.onSodaliteContainer).toBe('#141A5C');
    expect(dark.sodaliteContainer).toBe('#0D1442');
    expect(dark.onSodaliteContainer).toBe('#C5CAE9');
  });

  it('exposes Mzizi layout numbers instead of the old hand-copied 8 / 12 / 44', () => {
    expect(layout.sm).toBe(9);
    expect(layout.md).toBe(12);
    expect(layout.radiusSm).toBe(7);
    expect(layout.radiusMd).toBe(12);
    expect(layout.radiusCard).toBe(14);
    expect(layout.radiusFull).toBe(9999);
    expect(layout.touch).toBe(45);
    expect(layout.body).toBe(17);
    expect(layout.small).toBe(14);
  });
});
