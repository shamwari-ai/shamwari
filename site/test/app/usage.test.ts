import { describe, expect, it } from 'vitest';
import { answersLeft, modelName, parseUsage, percentUsed } from '../../src/chat/usage';

const REPORT = {
  plan: 'free',
  windows: [
    { window: 'seven_hours', used: 0, limit: 60_000, resets_at: null },
    { window: 'week', used: 90_000, limit: 240_000, resets_at: '2027-01-03T22:00:00.000Z' },
  ],
  models: [{ model: '@cf/zai-org/glm-5.3', answers: 22, tokens: 90_000 }],
};

describe('the usage page', () => {
  it('reads the gateway report', () => {
    expect(parseUsage(REPORT)).toEqual(REPORT);
    expect(parseUsage({ ...REPORT, models: [] })).not.toBeNull();
    expect(parseUsage({ ...REPORT, plan: null })?.plan).toBeNull();
    expect(parseUsage({ ...REPORT, plan: undefined })).toBeNull();
  });

  it('refuses anything that is not a whole report, rather than showing a wrong limit', () => {
    const w = REPORT.windows[1];
    for (const bad of [
      null,
      'x',
      {},
      { ...REPORT, windows: [] },
      { ...REPORT, windows: [null] },
      { ...REPORT, windows: [{ ...w, window: 'day' }] },
      { ...REPORT, windows: [{ ...w, limit: 0 }] },
      { ...REPORT, windows: [{ ...w, used: '9' }] },
      { ...REPORT, windows: [{ ...w, resets_at: 'soon' }] },
      { ...REPORT, models: [{ model: 'x' }] },
    ])
      expect(parseUsage(bad), JSON.stringify(bad)).toBeNull();
  });

  it('says 100% only when nothing is left, and never more', () => {
    expect(percentUsed({ used: 59_999, limit: 60_000 })).toBe(99);
    expect(percentUsed({ used: 60_000, limit: 60_000 })).toBe(100);
    expect(percentUsed({ used: 63_500, limit: 60_000 })).toBe(100);
  });

  it('turns what is left into full answers, rounded down', () => {
    expect(answersLeft({ used: 0, limit: 60_000 })).toBe(15);
    expect(answersLeft({ used: 58_000, limit: 60_000 })).toBe(0);
    expect(answersLeft({ used: 61_000, limit: 60_000 })).toBe(0);
  });

  it('shows the name of a model, not its address', () => {
    expect(modelName('@cf/zai-org/glm-5.3')).toBe('glm-5.3');
    expect(modelName('glm-5.3')).toBe('glm-5.3');
  });
});
