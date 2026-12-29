import { describe, expect, it } from 'vitest';
import { join, remember } from '../../src/chat/merge';
import type { StoredMessage, Thread } from '../../src/chat/store';

const ask = (id: string, at: number, more: Partial<StoredMessage> = {}): StoredMessage => ({ id, role: 'user', text: id, at, status: 'sent', ...more });
const reply = (id: string, at: number): StoredMessage => ({ id, role: 'assistant', text: id, at });
const chat = (...messages: StoredMessage[]): Thread => ({ id: 't', title: 'T', updatedAt: 1, messages });
const ids = (t: Thread) => t.messages.map((m) => m.id);
/** A tab's own copy of what is stored. */
const open = (stored: Thread): Thread => {
  const t = structuredClone(stored);
  remember(t)();
  return t;
};

describe('one chat, two tabs', () => {
  const start = chat(ask('q1', 1), reply('a1', 2));

  it('keeps what the other tab added, in the order it was asked, each answer after its question', () => {
    const mine = open(start);
    mine.messages.push(ask('mine', 5), reply('mine-a', 6));
    expect(join(mine, chat(...start.messages, ask('theirs', 3), reply('theirs-a', 7)))).toBe(true);
    expect(ids(mine)).toEqual(['q1', 'a1', 'theirs', 'theirs-a', 'mine', 'mine-a']);
  });

  it('does not bring back what this tab discarded', () => {
    const mine = open(chat(...start.messages, ask('gone', 3)));
    mine.messages.pop();
    expect(join(mine, chat(...start.messages, ask('gone', 3)))).toBe(false);
    expect(ids(mine)).toEqual(['q1', 'a1']);
  });

  it('takes the answer another tab was given, and the question stops waiting', () => {
    const mine = open(chat(ask('q1', 1)));
    const waiting = mine.messages[0]!;
    Object.assign(waiting, { status: 'queued', hint: 'offline', attempts: 1 });
    join(mine, start);
    expect(ids(mine)).toEqual(['q1', 'a1']);
    expect(mine.messages[0]).toBe(waiting); // the same object: a request may be under way for it
    expect(waiting).toEqual(ask('q1', 1));
  });

  it('keeps one answer when both tabs were given one', () => {
    const mine = open(chat(ask('q1', 1)));
    mine.messages.push(reply('a1-again', 3));
    expect(join(mine, start)).toBe(false);
    expect(ids(mine)).toEqual(['q1', 'a1-again']);
  });

  it('what this tab did not touch is as it is stored; what it changed stands', () => {
    const mine = open(start);
    mine.pinned = true;
    const stored = { ...structuredClone(start), title: 'Renamed', projectId: 'p' };
    stored.messages[1]!.rating = { vote: 'up' };
    join(mine, stored);
    expect(mine).toMatchObject({ title: 'Renamed', projectId: 'p', pinned: true });
    expect(mine.messages[1]!.rating).toEqual({ vote: 'up' });
  });

  it('a copy that never read the store loses nothing either way', () => {
    const mine = chat(ask('new', 9));
    join(mine, start);
    expect(ids(mine)).toEqual(['q1', 'a1', 'new']);
  });
});
