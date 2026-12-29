import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeSaved, savedState } from '../../src/chat/saved-state';
import { memoryStore, newId, type StoredMessage, type Thread } from '../../src/chat/store';
import { asLines, createSync, merge, toSave } from '../../src/chat/sync';
import { account } from './account';

const answer = (text: string, scope: 'platform' | 'community' | 'personal' = 'platform') => ({
  id: 'a', text, scope, language: null, grounded: false, truncated: false, inferencePath: 'gateway', degraded: false, modelServed: null, citations: [],
});
let clock = Date.UTC(2026, 11, 27);
const exchange = (text: string, extra: Partial<StoredMessage> = {}, scope?: 'personal'): StoredMessage[] => [
  { id: newId(), role: 'user', text, at: (clock += 1000), scope: 'platform', status: 'sent', ...extra },
  { id: newId(), role: 'assistant', text: `re ${text}`, at: (clock += 1000), answer: answer(`re ${text}`, scope) },
];
const chat = (...texts: string[]): Thread => ({ id: newId(), title: texts[0] ?? '', updatedAt: (clock += 1000), messages: texts.flatMap((t) => exchange(t)) });
const texts = (t?: Thread) => t?.messages.map((m) => m.text);

/** One phone: its own storage, and one object per chat, as app.ts keeps them. Each has a person key of its own here only
 *  because the tests share one localStorage. */
function phone(server: ReturnType<typeof account>, key: string) {
  const base = memoryStore();
  const live = new Map<string, Thread>();
  const p = {
    key: key as string | null,
    generation: 0,
    online: true,
    /** Whose sign-in the browser holds. */
    signedIn: key,
    changed: [] as string[],
    base,
    threads: async () => (await base.list()).map((t) => live.get(t.id) ?? (live.set(t.id, t), t)),
    get: async (id: string) => (await p.threads()).find((t) => t.id === id),
    put: async (t: Thread) => {
      live.set(t.id, t);
      await base.put(t);
    },
    async remove(t: Thread) {
      const s = savedState(key);
      if (t.synced || (s.on && t.place !== 'device')) changeSaved(key, (x) => void x.deletes.push(t.id));
      t.messages = [];
      live.delete(t.id);
      await base.remove(t.id);
    },
    sync: null as unknown as ReturnType<typeof createSync>,
  };
  p.sync = createSync({
    apiBase: 'https://gw.example',
    canAsk: () => p.online,
    key: async (person) => (p.signedIn === person ? 'token' : null),
    renew: async () => false,
    store: { get key() { return p.key; }, put: base.put },
    turn: () => String(p.generation),
    threads: p.threads,
    drop: async (t) => {
      t.messages = [];
      live.delete(t.id);
      await base.remove(t.id);
    },
    changed: (ids) => void p.changed.push(...ids),
    told: () => {},
  });
  vi.stubGlobal('fetch', server.fetch);
  return p;
}

let server: ReturnType<typeof account>;
let a: ReturnType<typeof phone>;
let b: ReturnType<typeof phone>;
beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  server = account();
  const n = newId().slice(0, 8);
  a = phone(server, `a${n}`);
  b = phone(server, `b${n}`);
});
afterEach(() => vi.unstubAllGlobals());

describe('what may leave the device', () => {
  it('is a finished exchange, never one about the person, a waiting question, or one that is too long', () => {
    const t = chat('fine');
    t.messages.push(...exchange('own', { ownInformation: true }), ...exchange('personal', { scope: 'personal' }), ...exchange('personal answer', {}, 'personal'));
    t.messages.push(...exchange('x'.repeat(33 * 1024)), { id: newId(), role: 'user', text: 'waiting', at: clock, status: 'queued' });
    expect(toSave(t).flat().map((m) => m.text)).toEqual(['fine', 're fine']);
    const helped = exchange('helped');
    helped[1]!.answer!.addedSkills = true;
    expect(toSave({ ...chat(), messages: helped }), 'an answer a stranger\'s skill helped with stays here').toEqual([]);
    const sent = asLines(t)!.lines.join('\n');
    expect(sent).not.toMatch(/own|personal|waiting/);
    expect(sent.match(/"trainable":false/g)).toHaveLength(2);
    expect(asLines({ ...chat(), messages: exchange('own', { ownInformation: true }) })).toBeNull();
  });

  it('leaves out what has no proper id, and keeps the sources of an answer', () => {
    const t = chat('q');
    t.messages[1]!.answer!.citations = [{ title: 'Constitution', heading: 's 56', authority: 'Parliament', effective_from: null, url: null }];
    expect(asLines(t)!.lines[2]).toContain('"shamwari:citations":[{"title":"Constitution"');
    expect(asLines({ ...t, id: 'k3x-9' })).toBeNull();
  });
});

it('puts what comes back in its place, and keeps a private exchange where it was', () => {
  const t = chat('one');
  t.messages.forEach((m, i) => (m.seq = i + 1));
  t.synced = { seq: 2, title: 'one', pinned: false, at: 0 };
  t.messages.push(...exchange('private', { ownInformation: true }), ...exchange('mine, not saved yet'));
  const row = (sequence: number, role: 'user' | 'assistant', text: string) => ({ id: newId(), sequence, role, text, scope: 'platform' as const, created_at: clock + 5000, citations: [] });
  expect(merge(t, [row(3, 'user', 'other phone'), row(4, 'assistant', 're other phone')])).toBe(true);
  expect(texts(t)).toEqual(['one', 're one', 'private', 're private', 'other phone', 're other phone', 'mine, not saved yet', 're mine, not saved yet']);
  expect(t.messages[4]!.status).toBeUndefined(); // never "sent", which would ask it again after a reload
});

describe('two phones, one account', () => {
  it('sends nothing until it is turned on, and then only new chats until the person adds the old ones', async () => {
    const old = chat('old');
    await a.put(old);
    await a.sync.look(true);
    expect(server.log).toEqual(['GET ?limit=100']);
    expect(a.sync.status()).toMatchObject({ available: true, on: false, onlyHere: 1 });
    await a.sync.turnOn();
    expect(server.chats.size).toBe(0);
    const t = chat('new');
    await a.put(t);
    await a.sync.look(true);
    expect([...server.chats.keys()]).toEqual([t.id]);
    await a.sync.addAll();
    expect(server.chats.size).toBe(2);
    expect(a.sync.status()).toMatchObject({ on: true, onlyHere: 0, inAccount: 2, state: 'idle' });
  });

  it('shows the chats on the second phone by itself, and leaves that phone\'s own old chats alone', async () => {
    await a.sync.turnOn();
    const t = chat('maize', 'rain');
    t.pinned = true;
    await a.put(t);
    await a.sync.look(true);
    const old = chat('only on b');
    await b.put(old);
    await b.sync.look(true);
    expect(texts(await b.get(t.id))).toEqual(['maize', 're maize', 'rain', 're rain']);
    expect(await b.get(t.id)).toMatchObject({ title: 'maize', pinned: true });
    expect(b.changed).toContain(t.id);
    expect(b.sync.status()).toMatchObject({ on: true, onlyHere: 1 });
    expect(server.chats.size).toBe(1);
  });

  it('stays off on a phone where it was turned off', async () => {
    await a.sync.turnOn();
    await a.put(chat('x'));
    await a.sync.look(true);
    b.sync.turnOff();
    await b.sync.look(true);
    expect(await b.threads()).toHaveLength(0);
  });

  async function both(...first: string[]) {
    await a.sync.turnOn();
    const t = chat(...first);
    await a.put(t);
    await a.sync.look(true);
    await b.sync.look(true);
    return { t, u: (await b.get(t.id))! };
  }

  it('keeps both when both add to the same chat', async () => {
    const { t, u } = await both('one');
    t.messages.push(...exchange('from a'));
    u.messages.push(...exchange('from b'));
    await a.sync.look(true);
    await b.sync.look(true);
    await a.sync.look(true);
    const want = ['one', 're one', 'from a', 're from a', 'from b', 're from b'];
    expect([server.texts(t.id), texts(await a.get(t.id)), texts(await b.get(t.id))]).toEqual([want, want, want]);
  });

  it('is saved once when the answer to a request is lost', async () => {
    const { t } = await both('one');
    t.messages.push(...exchange('two'));
    server.fault = (p) => (p.endsWith('/messages') && p.startsWith('POST') ? 'lost' : null);
    await a.sync.look(true);
    expect(a.sync.status().state).toBe('waiting');
    server.fault = null;
    await a.sync.look(true);
    expect(server.texts(t.id)).toEqual(['one', 're one', 'two', 're two']);
    expect(t.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
  });

  it('is saved once when the first copy went and nobody heard', async () => {
    await a.sync.turnOn();
    const t = chat('one');
    await a.put(t);
    server.fault = (p) => (p === 'POST /import' ? 'lost' : null);
    await a.sync.look(true);
    server.fault = null;
    t.messages.push(...exchange('two'));
    await a.sync.look(true);
    expect(server.texts(t.id)).toEqual(['one', 're one', 'two', 're two']);
  });

  it('keeps chats on the device, and says so, while the person has no family for them to belong to', async () => {
    await a.sync.turnOn();
    const t = chat('one');
    await a.put(t);
    server.fault = (p) => (p === 'POST /import' ? Response.json({ error: 'needs_entity' }, { status: 409 }) : null);
    await a.sync.look(true);
    expect(a.sync.status()).toMatchObject({ needsFamily: true, state: 'waiting', onlyHere: 1 });
    expect(await a.threads()).toHaveLength(1);
    server.fault = null;
    await a.sync.look(true);
    expect(a.sync.status()).toMatchObject({ needsFamily: false, state: 'idle', inAccount: 1 });
  });

  it('deletes everywhere, also when it was deleted with no connection', async () => {
    const { t } = await both('one');
    a.online = false;
    await a.remove(t);
    await a.sync.look(true);
    expect(server.chats.size).toBe(1);
    a.online = true;
    await a.sync.look(true);
    expect(server.chats.size).toBe(0);
    expect(await a.threads()).toHaveLength(0);
    await b.sync.look(true);
    expect(await b.threads()).toHaveLength(0);
    await b.sync.look(true);
    expect(server.chats.size).toBe(0);
  });

  it('deletes in the account a chat that was still on its way there', async () => {
    await a.sync.turnOn();
    const t = chat('one');
    await a.put(t);
    server.fault = (p) => {
      if (p === 'POST /import') void a.remove(t);
      return null;
    };
    await a.sync.look(true);
    server.fault = null;
    await a.sync.look(true);
    expect(server.chats.size).toBe(0);
    expect(await a.threads()).toHaveLength(0);
  });

  it('keeps on this phone only what was never saved of a chat deleted on another', async () => {
    const { t, u } = await both('one');
    u.messages.push(...exchange('written on b, offline'));
    await a.remove(t);
    await a.sync.look(true);
    await b.sync.look(true);
    const left = (await b.get(t.id))!;
    expect(texts(left)).toEqual(['written on b, offline', 're written on b, offline']);
    expect(left).toMatchObject({ place: 'device' });
    await b.sync.look(true);
    expect(server.chats.size).toBe(0);
    await b.sync.addAll(); // their own choice brings it back
    expect(server.texts(t.id)).toEqual(['written on b, offline', 're written on b, offline']);
  });

  it('does not take a chat off a phone because the account does not know it', async () => {
    const { t } = await both('one');
    server.chats.delete(t.id);
    await a.sync.look(true);
    expect(server.texts(t.id)).toEqual(['one', 're one']);
    expect(await a.threads()).toHaveLength(1);
  });

  it('carries a pin, and neither undoes the other', async () => {
    const { t, u } = await both('one');
    t.pinned = true;
    await a.sync.look(true);
    await b.sync.look(true);
    expect(u.pinned).toBe(true);
    u.pinned = false;
    await b.sync.look(true);
    await a.sync.look(true);
    expect(t.pinned).toBe(false);
  });

  it('deletes everything in the account, or only the account\'s copies', async () => {
    await both('one');
    await b.sync.deleteFromAccount();
    expect(server.chats.size).toBe(0);
    expect(await b.threads()).toHaveLength(1);
    expect(b.sync.status()).toMatchObject({ on: false, onlyHere: 1, inAccount: 0 });
    await a.sync.look(true);
    expect(await a.threads()).toHaveLength(0);
  });

  it('brings a long chat and a long list across whole', async () => {
    await a.sync.turnOn();
    const long = chat(...Array.from({ length: 130 }, (_, i) => `q${i}`));
    await a.put(long);
    for (let i = 0; i < 120; i++) await a.put(chat(`chat ${i}`));
    await a.sync.look(true);
    await b.sync.look(true);
    expect(await b.threads()).toHaveLength(121);
    expect(texts(await b.get(long.id))).toEqual(texts(long));
  });

  it('is not held up by one chat the account will not take', async () => {
    await a.sync.turnOn();
    const bad = chat('bad');
    const good = chat('good');
    await a.put(bad);
    await a.put(good);
    const real = server.fetch;
    vi.stubGlobal('fetch', (u: string, i: RequestInit) => (String(i.body).includes(bad.id) ? Promise.resolve(Response.json({}, { status: 422 })) : real(u, i)));
    await a.sync.look(true);
    expect([...server.chats.keys()]).toEqual([good.id]);
    expect(a.sync.status().state).toBe('idle');
  });

  it('asks nothing where it is not on offer, and writes nothing for a person who has left', async () => {
    server.fault = () => Response.json({}, { status: 404 });
    await a.sync.look(true);
    await a.sync.look(true);
    expect(server.log).toHaveLength(1);
    expect(a.sync.status().available).toBe(false);
    server.fault = null;
    await b.sync.turnOn();
    const t = chat('one');
    await b.put(t);
    server.fault = (p) => {
      if (p === `GET /${t.id}`) b.generation += 1;
      return null;
    };
    await b.sync.look(true);
    expect((await b.base.list())[0]!.synced).toBeUndefined();
  });
});

it('never sends a title made from a question that stays here, and keeps that title on this device', async () => {
  const t = chat();
  t.title = 'my test results say';
  t.messages = [...exchange('my test results say', { ownInformation: true }), ...exchange('When do I plant?')];
  await a.sync.turnOn();
  await a.put(t);
  await a.sync.look(true);
  expect(server.chats.get(t.id)!.title).toBe('When do I plant?');
  expect((await a.get(t.id))!.title).toBe('my test results say');
  t.pinned = true;
  await a.put(t);
  await a.sync.look(true);
  expect(server.chats.get(t.id)).toMatchObject({ title: 'When do I plant?', pinned: true });
});

it('asks nothing for one person with the sign-in of another', async () => {
  await a.sync.turnOn();
  const t = chat('mine');
  await a.put(t);
  await a.sync.look(true);
  await a.remove(t);
  await a.put(chat('mine too'));
  const asked = server.log.length;
  a.signedIn = 'somebody else, in another tab';
  await a.sync.look(true);
  expect(server.log).toHaveLength(asked);
  expect(a.sync.status().state).toBe('waiting');
  a.signedIn = a.key!;
  await a.sync.look(true);
  expect(server.deleted.has(t.id)).toBe(true);
  expect(server.chats.size).toBe(1);
});

it('keeps a deletion waiting while saving is switched off for everyone', async () => {
  await a.sync.turnOn();
  const t = chat('one');
  await a.put(t);
  await a.sync.look(true);
  server.fault = () => Response.json({ error: 'saved_chats_off' }, { status: 404 });
  await a.remove(t);
  await a.sync.look(true);
  expect(savedState(a.key!).deletes).toEqual([t.id]);
  a.sync.forget(); // the app is opened again, still off: the chat is not named
  const before = server.log.length;
  await a.sync.look(true);
  expect(server.log.slice(before).every((l) => l.startsWith('GET ?'))).toBe(true);
  server.fault = null;
  a.sync.forget();
  await a.sync.look(true);
  expect(savedState(a.key!).deletes).toEqual([]);
  expect(server.deleted.has(t.id)).toBe(true);
  expect(await a.get(t.id)).toBeUndefined();
});

describe('what is sent the first time', () => {
  // The Servers API has a test that reads this same file (nyuchi-servers-api, `shamwari-web.ndjson`): change both together.
  it('is the stream the Servers API is tested with', async () => {
    const id = (n: number) => `0198d2f0-6c1a-4b00-8000-00000000e00${n}`;
    const at = 1798400000123;
    const guide = { title: 'Planting guide', heading: null, authority: 'Agritex', effective_from: null, url: null };
    const t: Thread = {
      id: id(0), title: 'When should I plant maize?', updatedAt: at, pinned: true, messages: [
        { id: id(1), role: 'user', text: 'When should I plant maize?', at, scope: 'platform', status: 'sent' },
        { id: id(2), role: 'assistant', text: 'After the first good rains.\n\nWait for wet soil.', at: 1798400004000, answer: { ...answer(''), citations: [guide] } },
        { id: id(3), role: 'user', text: 'And sorghum?', at: 1798400010000, scope: 'platform', status: 'sent' },
        { id: id(4), role: 'assistant', text: 'A little later.', at: 1798400014000, answer: answer('', 'community') },
      ],
    };
    await expect(`${['{"type":"Header","bci":"0.1.0"}', ...asLines(t)!.lines].join('\n')}\n`).toMatchFileSnapshot('fixtures/account-import.ndjson');
  });
});
