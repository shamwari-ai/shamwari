import { describe, expect, it } from 'vitest';
import { KEEP_TURNS, shorten } from '../../src/chat/memory';
import { contextFor, memoryChars, type StoredMessage, type Thread } from '../../src/chat/store';
import type { Answer, ChatRequest, Result } from '../../src/chat/types';

const answer = (text: string, over: Partial<Answer> = {}): Answer => ({
  id: 'r', text, scope: 'platform', language: null, grounded: true, truncated: false,
  inferencePath: 'gateway', degraded: false, modelServed: null, citations: [], ...over,
});
const q = (id: string): StoredMessage => ({ id, role: 'user', text: `q${id}`, at: 1 });
const a = (id: string, over?: Partial<Answer>): StoredMessage => ({ id: `${id}a`, role: 'assistant', text: `a${id}`, at: 1, answer: answer(`a${id}`, over) });
const chat = (turns: number, over?: Partial<Answer>): StoredMessage[] =>
  Array.from({ length: turns }, (_, i) => [q(String(i)), a(String(i), over)]).flat();
const now = q('now');
const thread = (messages: StoredMessage[]): Thread => ({ id: 't', title: 't', updatedAt: 1, messages });

describe('what a question takes with it', () => {
  it('is the last few messages until an answer says the plan remembers more', () => {
    const messages = [...chat(10), now];
    expect(memoryChars(messages)).toBe(0);
    expect(contextFor(messages, now, 6, { chars: 0 })).toHaveLength(6);
  });

  it('is the whole chat after that, and the last few again if the plan ends', () => {
    const messages = [...chat(10, { memoryChars: 1000 }), now];
    expect(contextFor(messages, now, 6, { chars: memoryChars(messages) })).toHaveLength(21);
    expect(memoryChars([...messages.slice(0, -1), q('x'), a('x', { memoryChars: 0 })])).toBe(0);
  });

  it('leaves out the oldest turns, never the question, when it does not fit', () => {
    const messages = [...chat(10), now];
    expect(contextFor(messages, now, 6, { chars: 12 }).map((m) => m.content)).toEqual(['q9', 'a9', 'qnow']);
    expect(contextFor(messages, now, 6, { chars: 1 }).map((m) => m.content)).toEqual(['qnow']);
  });

  it('keeps the same start for many questions once it is full, so the model has already seen it', () => {
    const starts = new Set<string>();
    for (let n = 100; n < 200; n++) starts.add(contextFor([...chat(n), now], now, 6, { chars: 300 })[0]!.content);
    expect(starts.size).toBeLessThan(8); // one start for each question would be 100
  });

  it('never includes a question that needed the person\'s own information', () => {
    const messages = [q('1'), a('1', { withoutOwnInformation: true }), q('2'), a('2'), now];
    for (const chars of [0, 1000]) {
      expect(contextFor(messages, now, 6, { chars }).map((m) => m.content)).toEqual(['q2', 'a2', 'qnow']);
    }
  });

  it('has the summary in place of what it covers, unless that part of the chat is gone', () => {
    const messages = [...chat(4), now];
    const got = contextFor(messages, now, 6, { chars: 1000, summary: { text: 'So far.', through: '2' } });
    expect(got.map((m) => m.content).slice(1)).toEqual(['So far.', 'q3', 'a3', 'qnow']);
    // Too long again before the next summary: the summary stays, and the oldest exchange after it goes.
    const tight = contextFor([...chat(5), now], now, 6, { chars: 57, summary: { text: 'So far.', through: '1' } });
    expect(tight.map((m) => m.content).slice(1)).toEqual(['So far.', 'q4', 'a4', 'qnow']);
    expect(contextFor(messages, now, 6, { chars: 1000, summary: { text: 'So far.', through: 'gone' } })).toHaveLength(9);
  });
});

describe('shortening a chat that has outgrown the model', () => {
  it('summarises the older part once it is too long, and keeps every message', async () => {
    const asked: ChatRequest[] = [];
    const ask = async (req: ChatRequest): Promise<Result<Answer>> => (asked.push(req), { ok: true, value: answer('So far.') });
    expect(await shorten(thread(chat(20, { memoryChars: 1000 })), ask)).toBe(false);
    expect(asked).toHaveLength(0);

    const th = thread(chat(20, { memoryChars: 99 }));
    expect(await shorten(th, ask)).toBe(true);
    expect(asked[0]).toMatchObject({ summarise: true });
    expect(asked[0]!.messages).toHaveLength((20 - KEEP_TURNS) * 2);
    expect(th.summary).toEqual({ text: 'So far.', through: '9' });
    expect(th.messages).toHaveLength(40);
  });

  it.each([
    ['cut off', { ok: true, value: answer('So', { truncated: true }) }],
    ['a cited passage', { ok: true, value: answer('A law.', { inferencePath: 'extractive' }) }],
    ['refused', { ok: false, error: { kind: 'forbidden_scope', status: 403, retryAfterSec: null, upgradeUrl: null } }],
  ] as [string, Result<Answer>][])('does not use a summary that was %s', async (_, r) => {
    const th = thread(chat(20, { memoryChars: 99 }));
    expect(await shorten(th, async () => r)).toBe(false);
    expect(th.summary).toBeUndefined();
  });

  it('asks once each time the chat fills up, not after every answer, when it fails', async () => {
    const asked: ChatRequest[] = [];
    const fail = async (req: ChatRequest): Promise<Result<Answer>> => (asked.push(req), { ok: true, value: answer('So', { truncated: true }) });
    for (let n = 1; n <= 99; n++) await shorten(thread(chat(n, { memoryChars: 300 })), fail);
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.length).toBeLessThan(5);
    // Only what was still being sent, never the whole chat again.
    for (const r of asked) expect(r.messages.reduce((n, m) => n + m.content.length, 0)).toBeLessThanOrEqual(300);
  });
});
