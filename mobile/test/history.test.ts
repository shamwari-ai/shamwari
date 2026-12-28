import { describe, expect, it } from 'vitest';
import { boundContext, contextFor } from '../src/chat/history';
import type { Item } from '../src/chat/controller';
import { BUDGET } from '../src/lib/budget';
import type { Answer } from '../src/lib/types';

const answer = (text: string): Answer => ({
  id: 'r', text, scope: 'platform', language: null, grounded: true, truncated: false,
  inferencePath: 'gateway', degraded: false, modelServed: null, citations: [],
});
const q = (id: string, text: string, pending = false): Item => ({ kind: 'q', id, text, pending });
const a = (id: string, text: string): Item => ({ kind: 'a', id: id + ':a', answer: answer(text) });

describe('contextFor', () => {
  it('sends only the current question when nothing has been answered yet', () => {
    expect(contextFor([q('1', 'now', true)], '1', 'now')).toEqual([{ role: 'user', content: 'now' }]);
  });

  it('includes prior answered turns and skips notes and unanswered questions', () => {
    const items: Item[] = [
      q('1', 'one'), a('1', 'A1'),
      q('2', 'two'), { kind: 'note', id: '2:e', msg: 'bad_request' },
      q('3', 'three', true),
      q('4', 'later', true),
    ];
    expect(contextFor(items, '3', 'three')).toEqual([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'three' },
    ]);
  });

  it('uses the confirmed scope and excludes explicitly personal turns', () => {
    const items: Item[] = [
      q('1', 'one'), a('1', 'A1'),
      q('2', 'two'), { kind: 'a', id: '2:a', answer: { ...answer('A2'), scope: 'personal' } },
      { kind: 'q', id: '3', text: 'three', pending: false, ownInformation: true }, a('3', 'A3'),
      q('4', 'now', true),
    ];
    expect(contextFor(items, '4', 'now')).toEqual([
      { role: 'user', content: 'one' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'now' },
    ]);
  });

  it('keeps only the last N messages, including the current question', () => {
    const items: Item[] = [];
    for (let i = 1; i <= 5; i++) items.push(q(String(i), `q${i}`), a(String(i), `a${i}`));
    items.push(q('6', 'now', true));
    const msgs = contextFor(items, '6', 'now');
    expect(msgs).toHaveLength(BUDGET.maxContextMessages);
    expect(msgs.at(-1)).toEqual({ role: 'user', content: 'now' });
    expect(msgs[0]?.role).toBe('assistant'); // the window slid past the oldest question
  });
});

describe('a plan that remembers the whole chat', () => {
  const items = (chars: number): Item[] => [
    ...Array.from({ length: 10 }, (_, i): Item[] => [
      q(String(i), `q${i}`),
      { kind: 'a', id: `${i}:a`, answer: { ...answer(`a${i}`), memoryChars: chars } },
    ]).flat(),
    q('now', 'now', true),
  ];
  it('sends all of it, up to what fits, starting at a question', () => {
    expect(contextFor(items(1000), 'now', 'now')).toHaveLength(21);
    expect(contextFor(items(12), 'now', 'now').map((m) => m.content)).toEqual(['q8', 'a8', 'q9', 'a9', 'now']);
    expect(contextFor(items(0), 'now', 'now')).toHaveLength(BUDGET.maxContextMessages);
  });
  it('keeps the same start for many questions once it is full', () => {
    const all = items(200).slice(0, -1);
    const long = Array.from({ length: 40 }, (_, n) => all.map((it) => ({ ...it, id: `${n}-${it.id}` }) as Item)).flat();
    const starts = new Set<number>();
    for (let n = 100; n <= long.length; n += 2) {
      const asked = [...long.slice(0, n), q('now', 'now', true)];
      starts.add(n - contextFor(asked, 'now', 'now').length);
    }
    expect(starts.size).toBeLessThan(35); // one start for each question would be 351
  });
  it('never sends a question that needed the person\'s own information', () => {
    const own: Item[] = [q('1', 'one'), { kind: 'a', id: '1:a', answer: { ...answer('A1'), withoutOwnInformation: true } }, q('2', 'now', true)];
    expect(contextFor(own, '2', 'now')).toEqual([{ role: 'user', content: 'now' }]);
  });
});

describe('boundContext', () => {
  it('drops oldest turns until the byte budget fits, and always keeps the current question', () => {
    const fat = 'x'.repeat(BUDGET.maxAnswerBytes);
    const msgs = boundContext([
      { role: 'user', content: fat },
      { role: 'assistant', content: fat },
      { role: 'user', content: fat },
      { role: 'assistant', content: fat },
      { role: 'user', content: 'now' },
    ]);
    expect(msgs.at(-1)).toEqual({ role: 'user', content: 'now' });
    expect(msgs.reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(BUDGET.maxContextBytes);
    expect(msgs[0]?.role).not.toBe('assistant');
  });
});
