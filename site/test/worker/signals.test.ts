import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import worker, { type Env } from '../../worker/index';
import { signalPoint, signals, weeksSince, type SignalDeps } from '../../worker/signals';

// The rule these hold: a point is a count. There is no field through which words, a name or an id could reach the dataset.
const NOW = Date.parse('2027-01-20T10:00:00Z'); // a Wednesday
const URL_ = 'https://shamwari.ai/chat/signals';
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(URL_, {
    method: 'POST',
    headers: { Origin: 'https://shamwari.ai', 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const rating = { kind: 'rating', detail: 'down', undo: false, language: 'sn', scope: 'platform', path: 'gateway', grounded: true };

function deps(over: Partial<SignalDeps> = {}) {
  const writeDataPoint = vi.fn();
  return { writeDataPoint, d: { dataset: { writeDataPoint }, signedIn: async () => true, now: () => NOW, ...over } };
}

describe('signalPoint', () => {
  it('turns a visit into its cohort week, how many weeks later it is, and whether it is the first this week', () => {
    expect(signalPoint({ kind: 'open', cohort: '2027-01-04', newWeek: true }, NOW)).toEqual({
      indexes: ['open'],
      blobs: ['open', 'none', '2027-01-04', 'none', 'none', 'none'],
      doubles: [1, 2, 1, 0],
    });
  });

  it('counts a rating, and a rating taken back as minus one', () => {
    expect(signalPoint(rating, NOW)?.doubles).toEqual([1, 0, 0, 1]);
    expect(signalPoint({ ...rating, undo: true }, NOW)?.doubles).toEqual([-1, 0, 0, 1]);
  });

  it('accepts only a real Monday that has happened as a cohort', () => {
    expect(weeksSince('2027-01-18', NOW)).toBe(0);
    for (const bad of ['2027-01-19', '2027-01-25', '2027-02-30', '1990-01-01', 'Tendai', 20270118, undefined]) expect(weeksSince(bad, NOW), String(bad)).toBeNull();
  });

  it('refuses anything that is not on a list, in every field', () => {
    const words = 'My landlord in Gweru owes me 200 dollars';
    for (const field of ['kind', 'detail', 'language', 'scope', 'path', 'grounded', 'undo']) expect(signalPoint({ ...rating, [field]: words }, NOW), field).toBeNull();
    expect(signalPoint({ kind: 'failed', detail: words }, NOW)).toBeNull();
    expect(signalPoint({ kind: 'open', cohort: words, newWeek: true }, NOW)).toBeNull();
    for (const junk of [null, 'x', 3, []]) expect(signalPoint(junk, NOW)).toBeNull();
  });

  it('drops a field it does not know, so extra text has nowhere to go', () => {
    const point = signalPoint({ ...rating, comment: 'secret words', user: 'user_123' }, NOW);
    expect(JSON.stringify(point)).not.toMatch(/secret|user_123/);
  });
});

describe('POST /chat/signals', () => {
  it('writes one point and answers 204', async () => {
    const { d, writeDataPoint } = deps();
    expect((await signals(post(rating), d)).status).toBe(204);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
  });

  it('writes nothing for another method, another site, a stranger, bad JSON or an oversized body', async () => {
    const { d, writeDataPoint } = deps();
    expect((await signals(new Request(URL_), d)).status).toBe(405);
    expect((await signals(post(rating, { Origin: 'https://evil.example' }), d)).status).toBe(403);
    expect((await signals(post(rating, { 'Content-Type': 'text/plain' }), d)).status).toBe(415);
    expect((await signals(post(rating), { ...d, signedIn: async () => false })).status).toBe(401);
    expect((await signals(post('{'), d)).status).toBe(400);
    expect((await signals(post({ ...rating, comment: 'x'.repeat(600) }), d)).status).toBe(413);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it('a session that cannot be checked is 503, and a failed write never reaches the person', async () => {
    const { d } = deps();
    expect((await signals(post(rating), { ...d, signedIn: async () => { throw new Error('x'); } })).status).toBe(503);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { writeDataPoint: () => { throw new Error('down'); } };
    expect((await signals(post(rating), { ...d, dataset: broken })).status).toBe(204);
    quiet.mockRestore();
  });

  it('is reached through the Worker, and refuses someone with no session', async () => {
    const writeDataPoint = vi.fn();
    const env = { PRODUCT: { writeDataPoint }, WORKOS_CLIENT_ID: 'client_x', WORKOS_REDIRECT_URI: 'https://shamwari.ai/callback', WORKOS_API_KEY: 'sk_test_x', COOKIE_PASSWORD: 'p'.repeat(32) } as Env;
    const res = await worker.fetch(post(rating), env, { waitUntil: () => undefined });
    expect(res.status).toBe(401);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it('has its dataset bound in the app Worker config', () => {
    const config = readFileSync(new URL('../../app/wrangler.jsonc', import.meta.url), 'utf8');
    expect(config).toContain('{ "binding": "PRODUCT", "dataset": "shamwari_product" }');
  });
});
