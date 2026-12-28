import { describe, expect, it, vi } from 'vitest';
import { REASONS, createSignals, mondayOf } from '../../src/chat/signals';
import { REASONS as SERVER_REASONS, signalPoint } from '../../worker/signals';
import type { StoredMessage } from '../../src/chat/store';

const DAY = 86_400_000;
const MONDAY = Date.parse('2027-01-04T09:00:00Z');

function setup() {
  const kept = new Map<string, string>();
  const sent: Record<string, unknown>[] = [];
  const state = { t: MONDAY, allowed: true, ok: true, who: 'a'.repeat(24) as string | null };
  const signals = createSignals({
    allowed: () => state.allowed,
    who: () => state.who,
    now: () => state.t,
    storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) },
    fetch: vi.fn(async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return new Response(null, { status: state.ok ? 204 : 503 });
    }) as unknown as typeof fetch,
  });
  return { signals, sent, state, kept };
}

const reply = {
  id: 'message-id', role: 'assistant', text: 'ANSWER WORDS', at: 0,
  answer: { id: 'request-id', text: 'ANSWER WORDS', scope: 'platform', language: 'en', grounded: true, truncated: false, inferencePath: 'gateway', degraded: false, modelServed: 'm', citations: [] },
} as StoredMessage;

describe('visits', () => {
  it('counts a day once, and marks only the first day of each week', async () => {
    const { signals, sent, state } = setup();
    await signals.opened();
    await signals.opened();
    state.t += DAY;
    await signals.opened();
    state.t = MONDAY + 7 * DAY;
    await signals.opened();
    expect(sent).toEqual([
      { kind: 'open', cohort: '2027-01-04', newWeek: true },
      { kind: 'open', cohort: '2027-01-04', newWeek: false },
      { kind: 'open', cohort: '2027-01-04', newWeek: true },
    ]);
  });

  it('counts opening and getting an answer apart, with one first week', async () => {
    const { signals, sent, state } = setup();
    await signals.opened();
    state.t += 8 * DAY;
    await signals.answered();
    expect(sent[1]).toEqual({ kind: 'answered', cohort: '2027-01-04', newWeek: true });
  });

  it('sends nothing when it may not, and tries again when a count did not arrive', async () => {
    const { signals, sent, state } = setup();
    state.allowed = false;
    await signals.opened();
    expect(sent).toEqual([]);
    Object.assign(state, { allowed: true, ok: false });
    await signals.opened();
    state.ok = true;
    await signals.opened();
    await signals.opened();
    expect(sent).toHaveLength(2);
  });

  it('never sends who it is: the key only names the record on this device', async () => {
    const { signals, sent, state, kept } = setup();
    await signals.opened();
    expect(JSON.stringify(sent)).not.toContain(state.who);
    expect([...kept.keys()]).toEqual([`shamwari.seen.${state.who}`]);
  });

  it('starts the week on Monday, Sunday included', () => {
    expect(mondayOf(Date.parse('2027-01-10T23:59:00Z'))).toBe('2027-01-04');
    expect(mondayOf(Date.parse('2027-01-11T00:00:00Z'))).toBe('2027-01-11');
  });
});

describe('ratings and failures', () => {
  it('send counts the server accepts, with no words and no ids', () => {
    const { signals, sent } = setup();
    signals.rating(reply, 'down', false, 'nd');
    signals.reason(reply, 'source', true, 'nd');
    signals.failed('question-id', 'unavailable');
    signals.failed('question-id', 'unavailable'); // a retry of the same question
    expect(sent).toHaveLength(3);
    for (const s of sent) expect(signalPoint(s, MONDAY), JSON.stringify(s)).not.toBeNull();
    expect(JSON.stringify(sent)).not.toMatch(/ANSWER|message-id|request-id|question-id/);
  });

  it('offers exactly the reasons the server accepts', () => {
    expect([...REASONS]).toEqual(SERVER_REASONS);
  });
});
