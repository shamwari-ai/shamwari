import { describe, expect, it } from 'vitest';
import { boundMessages } from '../src/limits';
import { chatAffinity, DEVICE_CHARS, LONG_WINDOW, longPrompt, remembersWholeChat } from '../src/memory';
import type { Message } from '../src/types';

const u = (content: string): Message => ({ role: 'user', content });
const a = (content: string): Message => ({ role: 'assistant', content });

describe('the memory of a long chat', () => {
  it('is for Plus and Pro, and not for a plan that is not known', () => {
    expect((['free', 'plus', 'pro', null] as const).map(remembersWholeChat)).toEqual([false, true, true, false]);
  });

  it('is at most 400,000 tokens, with the device told to stop short of it', () => {
    expect(LONG_WINDOW.chars / 3).toBe(400_000);
    expect(DEVICE_CHARS).toBeLessThan(LONG_WINDOW.chars);
  });

  it('drops the oldest turns past that, and keeps the question', () => {
    const big = 'x'.repeat(500_000);
    const r = boundMessages([u('first'), a(big), u('second'), a(big), u('third'), a(big), u('now')], LONG_WINDOW);
    expect(r.ok && r.messages.map((m) => m.content.slice(0, 6))).toEqual(['second', 'xxxxxx', 'third', 'xxxxxx', 'now']);
  });

  it('puts what changes last, so the start of the prompt is the same next time', () => {
    const next = longPrompt('Be Shamwari.', [u('one'), a('A1'), u('two')], 'SOURCES 2');
    expect(next.map((m) => m.content)).toEqual(['Be Shamwari.', 'one', 'A1', 'SOURCES 2', 'two']);
    expect(longPrompt('Be Shamwari.', [u('one')], '')).toHaveLength(2);
  });

  it('keeps one chat together without naming anyone', async () => {
    const id = await chatAffinity('person_a', [u('one')]);
    expect(await chatAffinity('person_a', [u('one'), a('A1'), u('two')])).toBe(id);
    expect(await chatAffinity('person_b', [u('one')])).not.toBe(id);
    expect(id).not.toContain('person');
  });
});
