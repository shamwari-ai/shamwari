// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { around } from '../../src/chat/search';

describe('the words shown around a match', () => {
  it('is one line, cut at a word, with the match in it', () => {
    const text = `${'before '.repeat(20)}\n\nplant Maize in November ${'after '.repeat(20)}`;
    const line = around(text, 'maize');
    expect(line).toContain('plant Maize in November');
    expect(line).toMatch(/^…before .*…$/);
    expect(line.length).toBeLessThan(100);
  });

  it('is the whole of a short text, and nothing when the words are not there', () => {
    expect(around('Plant maize early.', 'maize')).toBe('Plant maize early.');
    expect(around('Plant maize early.', 'wheat')).toBe('');
    expect(around('Plant maize early.', '')).toBe('');
  });
});
