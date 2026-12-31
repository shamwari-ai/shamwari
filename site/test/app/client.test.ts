import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createMock } from '../../chat-mock/server.mjs';
import { createClient, parseAnswer, parseCitations, parseReasons, safeUrl, takeSseEvents } from '../../src/chat/client';

let server: Server;
let base = '';
beforeAll(async () => {
  server = createMock();
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const withKey = (key: string | null) => createClient({ baseUrl: base, getKey: () => key });
const q = (content: string, scope?: 'personal') => ({
  messages: [{ role: 'user' as const, content }],
  ...(scope ? { scope } : {}),
});

describe('ask()', () => {
  it('returns the answer with its citations', async () => {
    const r = await withKey('sk_shamwari_mock_ok').ask(q('Is everyone equal under the law?'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.citations[0].heading).toMatch(/Section 56/);
    expect(r.value.citations[0].effective_from).toBe('2013-05-22');
    expect(r.value.grounded).toBe(true);
  });

  it('marks its traffic as a channel so it is never kept as training material', async () => {
    let seen: Headers | undefined;
    const c = createClient({
      baseUrl: base,
      getKey: () => 'sk_shamwari_x',
      fetch: (async (_u: string, init: RequestInit) => {
        seen = new Headers(init.headers);
        return new Response('{}', { status: 400 });
      }) as typeof fetch,
    });
    await c.ask(q('hi'));
    expect(seen?.get('x-shamwari-channel')).toBe('pwa');
  });

  it('maps the personal-scope 409 to its own kind, not a generic error', async () => {
    const r = await withKey('sk_shamwari_mock_ok').ask(q('what is my salary', 'personal'));
    expect(r).toMatchObject({ ok: false, error: { kind: 'scope_requires_local_inference', status: 409 } });
  });

  it.each([
    ['sk_shamwari_mock_402', 'payment_required', 402],
    ['sk_shamwari_mock_403', 'forbidden_scope', 403],
    ['sk_shamwari_mock_429', 'rate_limited', 429],
    ['sk_shamwari_mock_503', 'unavailable', 503],
    ['not-a-shamwari-key', 'unauthorized', 401],
  ])('maps key %s to %s', async (key, kind, status) => {
    const r = await withKey(key).ask(q('hello'));
    expect(r).toMatchObject({ ok: false, error: { kind, status } });
  });

  it('carries Retry-After and the upgrade link on 429', async () => {
    const r = await withKey('sk_shamwari_mock_429').ask(q('hello'));
    expect(r.ok === false && r.error.retryAfterSec).toBe(30);
    expect(r.ok === false && r.error.upgradeUrl).toBe('https://platform.shamwari.ai/billing');
  });

  it('says which plan limit is used up and when it starts again, and only when the gateway says so', async () => {
    const r = await withKey('sk_shamwari_mock_limit').ask(q('hello'));
    expect(r.ok === false && r.error.limit).toEqual({ window: 'week', resetsAt: '2027-01-03T22:00:00.000Z' });
    const plain = await withKey('sk_shamwari_mock_429').ask(q('hello'));
    expect(plain.ok === false && plain.error.limit).toBeUndefined();
  });

  it('is unauthorized without a key, without touching the network', async () => {
    let called = false;
    const c = createClient({ baseUrl: base, getKey: () => null, fetch: (async () => { called = true; return new Response(); }) as typeof fetch });
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'unauthorized' } });
    expect(called).toBe(false);
  });

  it('stops when the caller aborts: an already stopped signal never waits for the answer, and a later one ends the wait', async () => {
    const c = withKey('sk_shamwari_mock_ok');
    const stopped = new AbortController();
    stopped.abort();
    const t0 = Date.now();
    const r1 = await c.ask(q('hang forever'), { signal: stopped.signal });
    expect(r1.ok).toBe(false);
    if (!r1.ok) expect(r1.error.kind).toBe('offline'); // the shape of "the answer did not arrive"
    expect(Date.now() - t0).toBeLessThan(5000);
    const later = new AbortController();
    const waiting = c.ask(q('hang forever'), { signal: later.signal });
    setTimeout(() => later.abort(), 100);
    const r2 = await waiting;
    expect(r2.ok).toBe(false);
    expect(Date.now() - t0).toBeLessThan(8000);
  });

  it('treats a network failure as offline', async () => {
    const c = createClient({ baseUrl: 'http://127.0.0.1:1', getKey: () => 'sk_shamwari_x' });
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'offline' } });
  });

  it('sends one idempotency key so a retry is replayed, not re-answered', async () => {
    const c = withKey('sk_shamwari_mock_ok');
    const a = await c.ask(q('hello'), { idempotencyKey: 'k1' });
    const b = await c.ask(q('hello'), { idempotencyKey: 'k1' });
    expect(a.ok && b.ok && a.value.id === b.value.id).toBe(true);
  });

  it('separates the in-progress 409 from the scope 409', async () => {
    const c = createClient({
      baseUrl: base,
      getKey: () => 'sk_shamwari_x',
      fetch: (async () => new Response(JSON.stringify({ error: 'request_in_progress', retry: true }), { status: 409, headers: { 'Retry-After': '2' } })) as typeof fetch,
    });
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'busy', retryAfterSec: 2 } });
  });

  it('times out as offline', async () => {
    const c = createClient({
      baseUrl: base,
      getKey: () => 'sk_shamwari_x',
      timeoutMs: 20,
      fetch: ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener('abort', () => rej(new Error('abort'))))) as typeof fetch,
    });
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'offline' } });
  });

  it('asks the gateway to stream', async () => {
    let sent: { stream?: boolean } = {};
    const c = createClient({
      baseUrl: base,
      getKey: () => 'sk_shamwari_x',
      fetch: (async (_u: string, init: RequestInit) => {
        sent = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ id: 'a', choices: [{ message: { role: 'assistant', content: 'ok' } }], shamwari: { scope: 'platform' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch,
    });
    await c.ask(q('hi'));
    expect(sent.stream).toBe(true);
  });

  it('reads SSE tokens incrementally through onProgress and returns the finished answer', async () => {
    const progress: string[] = [];
    const sse =
      'data: {"id":"s1","choices":[{"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n' +
      'data: {"id":"s1","choices":[{"delta":{"content":"Hel"},"finish_reason":null}]}\n\n' +
      'data: {"id":"s1","choices":[{"delta":{"content":"lo"},"finish_reason":null}]}\n\n' +
      'data: {"id":"s1","choices":[{"delta":{},"finish_reason":"stop"}],"shamwari":{"scope":"platform","grounded":true,"citations":[]}}\n\n' +
      'data: [DONE]\n\n';
    const c = createClient({
      baseUrl: 'http://stream.example',
      getKey: () => 'sk_shamwari_x',
      fetch: (async () => new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch,
    });
    const r = await c.ask(q('hi'), { onProgress: (t) => progress.push(t) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.text).toBe('Hello');
    expect(r.value.id).toBe('s1');
    expect(progress).toEqual(['Hel', 'Hello']);
  });

  it('queues a fresh replay rather than committing a truncated stream, even with final metadata', async () => {
    const progress: string[] = [];
    const keys: string[] = [];
    const delta = 'data: {"id":"s1","choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}\n\n';
    const final = 'data: {"id":"s1","choices":[{"delta":{},"finish_reason":"stop"}],"shamwari":{"scope":"platform"}}\n\n';
    let attempts = 0;
    const c = createClient({
      baseUrl: base,
      getKey: () => 'sk_shamwari_x',
      fetch: (async (_u: string, init: RequestInit) => {
        keys.push(new Headers(init.headers).get('Idempotency-Key')!);
        return new Response(delta + final + (++attempts === 1 ? 'data: [DO' : 'data: [DONE]\n\n'), {
          status: 200, headers: { 'Content-Type': 'text/event-stream' },
        });
      }) as typeof fetch,
    });
    const opts = { idempotencyKey: 'same-message', onProgress: (t: string) => progress.push(t) };
    const first = await c.ask(q('hi'), opts);
    expect(first).toMatchObject({ ok: false, error: { kind: 'offline' } });
    const replay = await c.ask(q('hi'), opts);
    expect(replay).toMatchObject({ ok: true, value: { id: 's1', text: 'Hello' } });
    expect(keys).toEqual(['same-message', 'same-message']);
    expect(progress).toEqual(['Hello', 'Hello']);
  });

  it('does not certify a completion marker without a finish reason', async () => {
    const malformed = 'data: {"id":"s1","choices":[{"delta":{"content":"partial"},"finish_reason":null}],"shamwari":{"scope":"platform"}}\n\ndata: [DONE]\n\n';
    const c = createClient({
      baseUrl: base, getKey: () => 'sk_shamwari_x',
      fetch: (async () => new Response(malformed, { headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch,
    });
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'unavailable' } });
  });

  it('stops an in-flight SSE read when the caller aborts', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"id":"s1","choices":[{"delta":{"content":"Hi"},"finish_reason":null}]}\n\n'));
      },
    });
    const ac = new AbortController();
    const c = createClient({
      baseUrl: 'http://stream.example',
      getKey: () => 'sk_shamwari_x',
      fetch: (async () => new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch,
    });
    const pending = c.ask(q('hi'), { signal: ac.signal });
    setTimeout(() => ac.abort(), 30);
    const r = await pending;
    expect(r.ok).toBe(false);
  });

  it('treats an SSE error event as unavailable', async () => {
    const sse = 'data: {"error":{"message":"cut off"}}\n\ndata: [DONE]\n\n';
    const c = createClient({
      baseUrl: 'http://stream.example',
      getKey: () => 'sk_shamwari_x',
      fetch: (async () => new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })) as typeof fetch,
    });
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'unavailable' } });
  });
});

describe('SSE framing', () => {
  it('holds a partial event until the blank line arrives', () => {
    expect(takeSseEvents('data: a\n\ndata: b')).toEqual({ events: ['data: a'], rest: 'data: b' });
  });
});

describe('parsing', () => {
  it('only lets http(s) links through', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('data:text/html,x')).toBeNull();
    expect(safeUrl('https://example.org/a')).toBe('https://example.org/a');
  });

  it('drops citations with no title and keeps the rest', () => {
    const cs = parseCitations([{ heading: 'x' }, { title: 'T', authority: 'A', url: 'javascript:1' }, 'junk']);
    expect(cs).toEqual([{ title: 'T', heading: null, authority: 'A', effective_from: null, url: null }]);
  });

  it('rejects a body that is not an answer', () => {
    expect(parseAnswer({})).toBeNull();
    expect(parseAnswer({ id: 'x', choices: [{ message: { content: '' } }] })).toBeNull();
  });

  it('requires an explicit known answer scope', () => {
    const answer = { id: 'x', choices: [{ message: { content: 'hi' } }] };
    expect(parseAnswer(answer)).toBeNull();
    expect(parseAnswer({ ...answer, shamwari: { scope: 'weird' } })).toBeNull();
    expect(parseAnswer({ ...answer, shamwari: { scope: 'personal' } })?.scope).toBe('personal');
  });
});

describe('a 401 and the silent renewal', () => {
  const answer = () =>
    new Response(JSON.stringify({ id: 'a', choices: [{ message: { role: 'assistant', content: 'ok' } }], shamwari: { scope: 'platform' } }), { status: 200 });

  it('renews once, repeats the ask under the same key, and succeeds', async () => {
    const seen: string[] = [];
    const idem: string[] = [];
    let token = 'old';
    const c = createClient({
      baseUrl: base,
      getKey: () => token,
      onUnauthorized: async () => {
        token = 'new';
        return true;
      },
      fetch: (async (_u: string, init: RequestInit) => {
        const h = new Headers(init.headers);
        seen.push(h.get('authorization')!);
        idem.push(h.get('idempotency-key')!);
        return h.get('authorization') === 'Bearer new' ? answer() : new Response('{"error":"invalid_token"}', { status: 401 });
      }) as typeof fetch,
    });
    const r = await c.ask(q('hi'), { idempotencyKey: 'k9' });
    expect(r.ok).toBe(true);
    expect(seen).toEqual(['Bearer old', 'Bearer new']);
    expect(idem).toEqual(['k9', 'k9']);
  });

  it('a brand new person: renews once, and if the account is still not ready says so instead of blaming a key', async () => {
    let token = 'old';
    let ready = true;
    let calls = 0;
    const c = createClient({
      baseUrl: base,
      getKey: () => token,
      onUnauthorized: async () => ((token = 'new'), true),
      fetch: (async (_u: string, init: RequestInit) => {
        calls += 1;
        const known = ready && new Headers(init.headers).get('authorization') === 'Bearer new';
        return known ? answer() : new Response('{"error":"not_provisioned","reason":"no_person_id"}', { status: 403 });
      }) as typeof fetch,
    });
    expect((await c.ask(q('hi'))).ok).toBe(true);
    ready = false;
    calls = 0;
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'setting_up', status: 403 } });
    expect(calls).toBe(2);
  });

  it('never loops: a second 401 is final', async () => {
    let calls = 0;
    let renewals = 0;
    const c = createClient({
      baseUrl: base,
      getKey: () => 'tok',
      onUnauthorized: async () => {
        renewals += 1;
        return true;
      },
      fetch: (async () => {
        calls += 1;
        return new Response('{}', { status: 401 });
      }) as typeof fetch,
    });
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'unauthorized', status: 401 } });
    expect(calls).toBe(2);
    expect(renewals).toBe(1);
  });

  it('does not repeat the ask when the renewal says no', async () => {
    let calls = 0;
    const c = createClient({
      baseUrl: base,
      getKey: () => 'tok',
      onUnauthorized: async () => false,
      fetch: (async () => {
        calls += 1;
        return new Response('{}', { status: 401 });
      }) as typeof fetch,
    });
    expect((await c.ask(q('hi'))).ok).toBe(false);
    expect(calls).toBe(1);
  });

  it('a renewal that failed is "no credential", not the final 401 that ends a session', async () => {
    const c = createClient({
      baseUrl: base,
      getKey: () => 'tok',
      onUnauthorized: async () => false,
      fetch: (async () => new Response('{}', { status: 401 })) as typeof fetch,
    });
    // status 401 would make the app sign the person out; null makes it queue the question.
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'unauthorized', status: null } });
  });

  it('without a renewal hook (developer key) the 401 stays a 401', async () => {
    const c = createClient({
      baseUrl: base,
      getKey: () => 'tok',
      fetch: (async () => new Response('{}', { status: 401 })) as typeof fetch,
    });
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'unauthorized', status: 401 } });
  });

  it('a missing key is not a 401 and does not call renewal or the network', async () => {
    let renewals = 0;
    let calls = 0;
    const c = createClient({
      baseUrl: base,
      getKey: async () => null,
      onUnauthorized: async () => {
        renewals += 1;
        return true;
      },
      fetch: (async () => {
        calls += 1;
        return new Response();
      }) as typeof fetch,
    });
    expect(await c.ask(q('hi'))).toMatchObject({ ok: false, error: { kind: 'unauthorized', status: null } });
    expect(renewals + calls).toBe(0);
  });

  it('only a 401 triggers renewal: 403, 429 and 5xx do not', async () => {
    for (const status of [403, 429, 503]) {
      let renewals = 0;
      const c = createClient({
        baseUrl: base,
        getKey: () => 'tok',
        onUnauthorized: async () => {
          renewals += 1;
          return true;
        },
        fetch: (async () => new Response('{}', { status })) as typeof fetch,
      });
      await c.ask(q('hi'));
      expect(renewals, `status ${status}`).toBe(0);
    }
  });
});


describe('why it failed reaches the app (gateway/src/failure.ts)', () => {
  it("an unavailable answer carries the gateway's reasons and request id, step by step", async () => {
    const r = await withKey('sk_shamwari_mock_ok').ask(q('this one is blocked'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe('unavailable');
    expect(r.error.status).toBe(503);
    expect(r.error.retryAfterSec).toBe(15);
    expect(r.error.requestId).toBe('7a9ee814-3ff5-4bdf-95bc-2339047fabe6');
    expect(r.error.reasons).toEqual([
      { step: 'ai-gateway', status: 424, code: '2016', message: 'Prompt blocked due to security configurations' },
      { step: 'workers-ai', status: null, code: null, message: 'workers ai returned no text' },
    ]);
  });

  it('an error with no reasons stays as it was: no empty list, no id', async () => {
    const r = await withKey('sk_shamwari_mock_429').ask(q('hello'));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.reasons).toBeUndefined();
    expect(r.error.requestId).toBeUndefined();
  });

  it('keeps only well-formed reasons, at most five, each bounded', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ step: 'ai-gateway', status: 500 + i, message: `m${i}` }));
    expect(parseReasons(many)).toHaveLength(5);
    expect(parseReasons([{ step: 'x' }, null, 'text', { message: 'kept' }])).toEqual([{ step: 'gateway', status: null, code: null, message: 'kept' }]);
    expect(parseReasons([{ step: 'core', message: 'y'.repeat(500) }])[0]!.message.length).toBe(200);
    expect(parseReasons('not a list')).toEqual([]);
  });
});
