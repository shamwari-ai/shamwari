import { describe, expect, it } from 'vitest';
import { installOffer, isAppleTouch } from '../../src/chat/install-card';

describe('when the install card is offered', () => {
  it('waits for the second visit', () => {
    expect(installOffer(null)).toEqual({ show: false, next: 'visited' });
    expect(installOffer('visited')).toEqual({ show: true, next: 'visited' });
  });
  it('never comes back once it was answered', () => {
    expect(installOffer('answered')).toEqual({ show: false, next: 'answered' });
  });
});

describe('who is shown the taps', () => {
  it('iPhones and iPads, including an iPad that calls itself a Mac', () => {
    expect(isAppleTouch('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5)).toBe(true);
    expect(isAppleTouch('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true);
    expect(isAppleTouch('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false);
    expect(isAppleTouch('Mozilla/5.0 (Linux; Android 15)', 5)).toBe(false);
  });
});
