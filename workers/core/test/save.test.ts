// Saving records. What these fail on: a record that breaks a rule reaching the database, one bad record
// costing the good ones, an outage losing anything, and a person's words in a log.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refusal } from '../src/rules';
import { save } from '../src/save';
import type { Env, SinkMessage } from '../src/types';

type Doc = Record<string, unknown>;
const chat = (requestId: string, extra: Doc = {}): SinkMessage => ({
  database: 'shamwari',
  collection: 'conversations',
  doc: { requestId, response: 'PRIVATE TEXT', licenseClass: 'open_weight', scope: 'platform', trainingEligible: false, ...extra },
});
const usage = (requestId: string): SinkMessage => ({ database: 'platform', collection: 'usageEvents', doc: { requestId } });

function run(bodies: SinkMessage[], answer: (docs: string[], database: string) => number | Error = () => 200) {
  const acked: string[] = [];
  const handedBack: string[] = [];
  const stored: string[] = [];
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const sent = JSON.parse(String(init.body)) as { database: string; collections: Record<string, Doc[]> };
    const ids = Object.values(sent.collections).flat().map((d) => String(d.requestId));
    const status = answer(ids, sent.database);
    if (status instanceof Error) throw status;
    if (status === 200) stored.push(...ids);
    return new Response('PRIVATE TEXT', { status });
  });
  const messages = bodies.map((body) => ({
    body,
    ack: () => void acked.push(String(body.doc?.requestId)),
    retry: () => void handedBack.push(String(body.doc?.requestId)),
  }));
  const done = save({ messages } as unknown as MessageBatch<SinkMessage>, { SERVERS_API: { fetch } } as unknown as Env);
  return { acked, handedBack, stored, fetch, done };
}

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  log.mockRestore();
});

describe('the rules', () => {
  const trainable = { trainingEligible: true, trainingConsent: true };
  it('lets through what is stamped and allowed', () => {
    for (const m of [chat('a'), chat('a', trainable), chat('a', { scope: 'personal' }), chat('a', { licenseClass: 'restricted' }), usage('a')]) {
      expect(refusal(m)).toBeNull();
    }
    expect(refusal({ database: 'platform', collection: 'serviceHealth', doc: {} })).toBeNull();
  });

  it.each([
    ['personal information as training', { ...trainable, scope: 'personal' }, 'personal_cannot_train'],
    ['a closed model as training', { ...trainable, licenseClass: 'restricted' }, 'closed_model_cannot_train'],
    ['training with no recorded yes', { trainingEligible: true }, 'no_consent_to_train'],
    ['a yes that is only a word', { trainingEligible: true, trainingConsent: 'true' }, 'no_consent_to_train'],
    ['no licence', { licenseClass: undefined }, 'no_licence'],
    ['a licence nobody knows', { licenseClass: 'open' }, 'no_licence'],
    ['no scope', { scope: undefined }, 'no_scope'],
    ['a training flag that is only a word', { trainingEligible: 'false' }, 'no_training_flag'],
  ])('refuses %s', (_what, extra, why) => {
    expect(refusal(chat('a', extra))).toBe(why);
    expect(refusal({ ...chat('a', extra), collection: 'messages' })).toBe(why);
  });

  it('refuses the audit log, and any other place', () => {
    for (const [database, collection] of [['platform', 'auditLog'], ['platform', 'apiKeys'], ['identity', 'persons'], ['constructor', 'name']] as const) {
      expect(refusal({ database, collection, doc: {} })).toBe('not_writable');
    }
  });
});

describe('saving', () => {
  it('sends over the binding with no key, and acknowledges what was saved', async () => {
    const r = run([chat('a'), usage('b')]);
    await r.done;
    expect(r.acked.sort()).toEqual(['a', 'b']);
    for (const [url, init] of r.fetch.mock.calls) {
      expect(new URL(url).pathname).toBe('/v1/shamwari/sink');
      expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    }
  });

  it('never sends a record that breaks a rule, and saves the rest', async () => {
    const r = run([chat('good'), chat('bad', { scope: 'personal', trainingEligible: true, trainingConsent: true })]);
    await r.done;
    expect(r.stored).toEqual(['good']);
    expect([r.acked, r.handedBack]).toEqual([['good'], ['bad']]);
  });

  it.each([400, 409, 413, 422])('finds the one record the Servers API refuses with %i', async (status) => {
    const r = run(['a', 'b', 'bad', 'c', 'd'].map((id) => chat(id)), (ids) => (ids.includes('bad') ? status : 200));
    await r.done;
    expect(r.stored.sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(r.acked.sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(r.handedBack).toEqual(['bad']);
  });

  it('keeps every refused record, one alone or a whole kind of them, and saves the others', async () => {
    const alone = run([usage('a')], () => 400);
    await alone.done;
    expect([alone.acked, alone.handedBack]).toEqual([[], ['a']]);
    // The database's rule for one kind of record moved on.
    const kind = run([usage('a'), usage('b'), chat('c')], (_ids, database) => (database === 'platform' ? 400 : 200));
    await kind.done;
    expect([kind.acked, kind.handedBack.sort()]).toEqual([['c'], ['a', 'b']]);
  });

  it.each([401, 403, 404, 429, 500, 503, new TypeError('down')])('leaves the batch for another try on %s', async (fault) => {
    const r = run([chat('a'), chat('b')], () => fault);
    await expect(r.done).rejects.toThrow();
    expect([r.acked, r.handedBack]).toEqual([[], []]);
  });

  it('saves one database while the other is down', async () => {
    const r = run([chat('a'), usage('b')], (_ids, database) => (database === 'shamwari' ? 503 : 200));
    await expect(r.done).rejects.toThrow('servers api 503');
    expect(r.acked).toEqual(['b']);
  });

  it('never logs or throws what a person wrote, or an id that is not plain', async () => {
    await run([chat('a'), chat('PRIVATE TEXT', { scope: undefined })]).done;
    const failed = await run([chat('a')], () => 500).done.catch((e: unknown) => String(e));
    expect(JSON.stringify(log.mock.calls) + failed).not.toContain('PRIVATE');
    expect(JSON.stringify(log.mock.calls)).toContain('no_scope');
  });
});
