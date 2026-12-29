import { parseAnswer } from './client';
import { changeSaved, savedState } from './saved-state';
import { titleOf, turnsOf, type Store, type StoredMessage, type Thread } from './store';

/**
 * Chats that follow the person's account (#179): this device's copy and the account's are brought into step.
 * The device stays the working copy, so the chat never waits for this and works the same with no connection.
 * docs/saved-chats.md has the rules; in short:
 *
 * - Off until the person turns it on, and chats from before stay on the device until they add them.
 * - Only finished exchanges go. One about the person's own information never does (Rule 1), nor does a file, a voice
 *   note, or a question still waiting for its answer.
 * - Two devices: both add at the end, in the order the account received them. Nothing is overwritten.
 * - A deletion reaches the account and every device. "Unknown" is not "deleted": only a 410 takes a chat off a device.
 */
export interface SyncHost {
  apiBase: string;
  /** Signed in with Mukoko, connected, and not in offline mode. */
  canAsk(): boolean;
  /** The sign-in, if it is still that of the person whose chats these are (`store.key`). */
  key(person: string): Promise<string | null>;
  renew(): Promise<boolean>;
  store: Pick<Store, 'put'> & { readonly key: string | null };
  /** Changes when the person does, and when everything on this device is deleted: what was under way is then dropped. */
  turn(): string;
  /** Every chat on the device: the same object for a chat as the one on screen. */
  threads(): Promise<Thread[]>;
  /** Take a chat, and its files, off this device. */
  drop(t: Thread): Promise<void>;
  /** The chats with these ids now say something else. */
  changed(ids: Set<string>): void;
  /** What `status()` says has changed. */
  told(): void;
}

export interface SyncStatus {
  /** Null until the gateway has said. False: it is not on offer, and nothing about it is shown. */
  available: boolean | null;
  on: boolean;
  /** Chats that are on this device and not in the account. */
  onlyHere: number;
  /** Chats on this device that are in the account. */
  inAccount: number;
  /** `waiting`: it will try again by itself. */
  state: 'idle' | 'busy' | 'waiting';
  /** A chat belongs to a family (or an organisation), and this person has none yet: nothing is saved until they do. */
  needsFamily: boolean;
}

interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  lastMessageAt: number;
  pinned: boolean;
  messageCount: number;
}
interface Message {
  id: string;
  sequence: number;
  role: 'user' | 'assistant';
  text: string;
  scope: 'personal' | 'community' | 'platform';
  created_at: number;
  citations: unknown[];
}

const TEXT_MAX = 32 * 1024;
const APPEND_MAX = 60 * 1024;
const IMPORT_MAX = 1024 * 1024;
const PAGE = 100;
const TIMEOUT_MS = 20_000;
const AGAIN_FIRST_MS = 30_000;
const AGAIN_MAX_MS = 15 * 60_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const bytes = (s: string) => new TextEncoder().encode(s).length;

// ---- what goes, and where what comes back is put (pure: test/app/sync.test.ts) --------------------------------------

/** The finished exchanges the account does not have yet, each a question and its answer. */
export function toSave(t: Thread): StoredMessage[][] {
  const may = new Set(turnsOf(t.messages).map((turn) => turn.id));
  const out: StoredMessage[][] = [];
  t.messages.forEach((q, i) => {
    if (!may.has(q.id)) return;
    const pair = [q, t.messages[i + 1]!];
    const rest = pair.filter((m) => !m.seq);
    if (!rest.length || !pair.every((m) => UUID.test(m.id) && m.text.trim() && bytes(m.text) <= TEXT_MAX)) return;
    // The account does not keep that a stranger's skill helped, and another device would draw its links: it stays here.
    if (pair[1]!.answer?.addedSkills) return;
    // An answer whose question is already there can follow it only while nothing else has.
    if (rest.length === 1 && q.seq !== t.synced?.seq) return;
    if (bytes(JSON.stringify(rest.map((m) => wire(m, pair[1]!)))) > APPEND_MAX) return;
    out.push(rest);
  });
  return out;
}

const wire = (m: StoredMessage, answer: StoredMessage) => ({
  id: m.id,
  role: m.role,
  text: m.text,
  scope: answer.answer!.scope,
  ...(m === answer && m.answer!.citations.length ? { citations: m.answer!.citations } : {}),
});
/** The chat's title comes from its first question, so it goes only if that question does. */
const titleMayGo = (t: Thread): boolean => {
  const first = t.messages.find((m) => m.role === 'user');
  return !!first && (!!first.seq || toSave(t).some((pair) => pair[0] === first));
};
/** A message that may go, as it goes. The scope is the answer's: the gateway decided it. */
const bodyOf = (t: Thread, m: StoredMessage) => wire(m, m.role === 'assistant' ? m : t.messages[t.messages.indexOf(m) + 1]!);

/** The questions still on their way, or not saved yet: what a deletion elsewhere must not take with it. */
const unsaved = (t: Thread): StoredMessage[] => {
  const going = new Set(toSave(t).flat());
  return t.messages.filter((m, i) => !m.seq && (going.has(m) || (m.role === 'user' && t.messages[i + 1]?.role !== 'assistant')));
};

/** A message from the account as the chat keeps it. Null when it cannot be shown. */
export function fromAccount(m: Message): StoredMessage | null {
  const base = { id: m.id, role: m.role, text: m.text, at: m.created_at, seq: m.sequence };
  if (m.role === 'user') return { ...base, scope: m.scope };
  const answer = parseAnswer({
    id: m.id,
    choices: [{ message: { role: 'assistant', content: m.text } }],
    shamwari: { scope: m.scope, citations: m.citations, grounded: m.citations.length > 0, inference_path: 'saved' },
  });
  return answer && { ...base, answer };
}

/** Put the account's messages in their places. What is here already is only marked as saved. True when any was new. */
export function merge(t: Thread, stored: Message[]): boolean {
  const mine = new Map(t.messages.map((m) => [m.id, m]));
  let added = false;
  for (const s of stored) {
    const have = mine.get(s.id);
    if (have) {
      have.seq = s.sequence;
      continue;
    }
    const m = fromAccount(s);
    if (!m) continue;
    let at = 0;
    t.messages.forEach((x, i) => {
      if (x.seq && x.seq < s.sequence) at = i + 1;
    });
    // An exchange that stays on this device keeps its place in time; one that is still to be saved comes after.
    if (t.messages[at] && !t.messages[at]!.seq) {
      const last = new Set(unsaved(t));
      for (let x = t.messages[at]; x && !x.seq && (x.role === 'assistant' || (!last.has(x) && x.at <= m.at)); x = t.messages[at]) at += 1;
    }
    t.messages.splice(at, 0, m);
    mine.set(m.id, m);
    added = true;
  }
  return added;
}

/** One chat as Bundu Conversation Interchange lines: how a chat goes into the account the first time. */
export function asLines(t: Thread): { lines: string[]; size: number } | null {
  const ms: StoredMessage[] = [];
  let size = 0;
  for (const pair of toSave({ ...t, synced: undefined })) {
    if (pair.length !== 2) continue;
    size += bytes(JSON.stringify(pair.map((m) => bodyOf(t, m)))) + 1024;
    if (size > IMPORT_MAX) break; // the rest follows as later exchanges do
    ms.push(...pair);
  }
  if (!ms.length || !UUID.test(t.id)) return null;
  const when = (n: number) => new Date(n).toISOString();
  return {
    size,
    lines: [
      { type: 'Conversation', id: t.id, title: (titleMayGo(t) && t.title) || titleOf(ms[0]!.text), created: when(ms[0]!.at), updated: when(ms.at(-1)!.at), surface: 'web', pinned: !!t.pinned },
      ...ms.map((m, i) => {
        const b = bodyOf(t, m);
        return {
          type: 'Message', id: m.id, conversation: t.id, sequence: i + 1, created: when(m.at), scope: b.scope, trainable: false,
          item: { type: 'message', role: m.role, content: [{ type: m.role === 'user' ? 'input_text' : 'output_text', text: m.text }] },
          ...(b.citations ? { 'shamwari:citations': b.citations } : {}),
        };
      }),
    ].map((r) => JSON.stringify(r)),
  };
}

// ---- the exchange with the account ----------------------------------------------------------------------------------

/** Not now: no connection, no sign-in, or the service is busy. */
class Later extends Error {
  constructor(readonly afterMs = 0) {
    super('later');
  }
}
/** What this pass was for has changed under it: another person, or a deletion. What is asked for now is a new pass. */
class Stale extends Error {}
/** It is not on offer to this person. */
class Off extends Error {}

export function createSync(host: SyncHost) {
  let available: boolean | null = null;
  let state: SyncStatus['state'] = 'idle';
  let counts = { onlyHere: 0, inAccount: 0 };
  let running: Promise<void> | null = null;
  let next: 'all' | 'new' | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Whose chats the pass under way is about. */
  let person = '';
  let againMs = AGAIN_FIRST_MS;
  let needsFamily = false;
  /** Chats the account would not take as they are: not offered again until the app is next opened. */
  const refused = new Set<string>();

  async function call(method: string, path: string, body?: string, type = 'application/json'): Promise<{ status: number; body: Record<string, unknown> }> {
    for (let renewed = false; ; renewed = true) {
      const key = host.canAsk() ? await host.key(person) : null;
      if (!key) throw new Later();
      let res: Response;
      let text: string;
      try {
        res = await fetch(`${host.apiBase.replace(/\/+$/, '')}/v1/conversations${path}`, {
          method,
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { 'Content-Type': type }) },
          ...(body === undefined ? {} : { body }),
        });
        text = await res.text();
      } catch {
        throw new Later();
      }
      if (res.status === 401 && !renewed && (await host.renew())) continue;
      if ([401, 403, 429].includes(res.status) || res.status >= 500) throw new Later(Number(res.headers.get('Retry-After') ?? 0) * 1000 || 0);
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* an empty answer */
      }
      const said = (parsed ?? {}) as Record<string, unknown>;
      // The gateway's own 404: it is off, which says nothing about a chat.
      if (res.status === 404 && (said.error === 'saved_chats_off' || said.error === 'not_found')) throw new Off();
      return { status: res.status, body: said };
    }
  }

  /** One pass. `all` also asks what other devices did; `new` only sends what this one has. */
  async function pass(what: 'all' | 'new', first: boolean): Promise<void> {
    const key = host.store.key;
    if (!key || !host.canAsk()) return;
    person = key;
    const turn = host.turn();
    const changed = new Set<string>();
    /** Another person, a deletion of everything, or the switch turned off, while a request was out. */
    const over = () => host.turn() !== turn || !!savedState(key).wipe || !savedState(key).on;
    const check = () => {
      if (over()) throw new Stale();
    };
    let threads: Thread[] = [];
    const alive = (t: Thread) => t.messages.length > 0 && !savedState(key).deletes.includes(t.id);
    const keep = async (t: Thread) => {
      check();
      if (alive(t)) await host.store.put(t);
    };

    try {
      let found: Map<string, Conversation> | null = null;
      let oldest = 0;
      if (what === 'all' || available === null) {
        found = new Map();
        let before = '';
        do {
          const { status, body } = await call('GET', `?limit=${first ? PAGE : 30}${before}`);
          if (status !== 200) throw new Off();
          for (const c of body.conversations as Conversation[]) found.set(c.id, c);
          oldest = Number(body.nextBefore ?? 0);
          before = `&before=${oldest}`;
        } while (oldest && first && savedState(key).on !== false);
        available = true;
        host.told();
        if (host.turn() !== turn) return;
      }
      // Deletions next, whether or not saving is on: nothing below may put back what they take away. Not before it is known
      // to be on offer: until then nothing leaves the device.
      if (savedState(key).wipe) {
        const { status } = await call('DELETE', '');
        if (host.turn() !== turn) return;
        if (status >= 300) throw new Later();
        found?.clear();
        changeSaved(key, (s) => {
          delete s.wipe;
          s.deletes = [];
        });
      }
      for (const id of savedState(key).deletes) {
        await call('DELETE', `/${id}`); // 404 and 410: it is not there, which is what was asked for
        if (host.turn() !== turn) return;
        found?.delete(id);
        changeSaved(key, (s) => (s.deletes = s.deletes.filter((x) => x !== id)));
      }
      // Their account has saved chats and this device was never asked: this is the device they are meant to follow to.
      if (savedState(key).on === undefined && found?.size) await begin(key);
      if (!savedState(key).on) return;

      threads = await host.threads();
      check();
      const here = new Map(threads.map((t) => [t.id, t]));

      if (found) {
        for (const c of found.values()) {
          if (!c.messageCount || savedState(key).deletes.includes(c.id)) continue;
          const t: Thread = here.get(c.id) ?? { id: c.id, title: c.title, updatedAt: c.lastMessageAt, messages: [], ...(c.pinned ? { pinned: true } : {}) };
          if (await follow(t, c)) changed.add(t.id);
        }
        // In the account when last seen, and not in the list now.
        for (const t of threads) {
          if (!t.synced || found.has(t.id) || t.synced.at < oldest) continue;
          const { status, body } = await call('GET', `/${t.id}`);
          check();
          if (status === 410) await gone(t);
          else if (status === 404) await unlink(t);
          else if (status === 200 && (await follow(t, body as unknown as Conversation))) changed.add(t.id);
        }
      }

      for (const t of threads) if (t.synced && alive(t)) await send(t);
      await add(threads.filter((t) => !t.synced && alive(t) && t.place !== 'device' && !refused.has(t.id)));
      againMs = AGAIN_FIRST_MS;
      state = 'idle';
    } finally {
      if (host.turn() === turn) {
        count(await host.threads().catch(() => threads));
        if (changed.size) host.changed(changed);
      }
    }

    /** Take in what the account has of one chat. True when something to show has changed. */
    async function follow(t: Thread, c: Conversation): Promise<boolean> {
      const base = t.synced;
      let shows = false;
      delete t.place;
      t.synced ??= { seq: 0, title: c.title, pinned: c.pinned, at: c.lastMessageAt };
      if (c.title !== t.synced.title || (!base && t.title !== c.title && (!t.title || titleMayGo(t)))) {
        t.title = c.title;
        shows = true;
      }
      if (c.pinned !== t.synced.pinned || (!base && !!t.pinned !== c.pinned)) {
        t.pinned = c.pinned;
        shows = true;
      }
      Object.assign(t.synced, { title: c.title, pinned: c.pinned });
      if (c.messageCount > t.synced.seq && (await pull(t))) shows = true;
      if (c.lastMessageAt > t.synced.at) t.synced.at = c.lastMessageAt;
      if (shows && c.lastMessageAt > t.updatedAt) t.updatedAt = c.lastMessageAt;
      if (shows || !base) await keep(t);
      return shows;
    }

    async function pull(t: Thread): Promise<boolean> {
      let added = false;
      for (;;) {
        const { status, body } = await call('GET', `/${t.id}/messages?after=${t.synced!.seq}&limit=${PAGE}`);
        check();
        if (status !== 200) return added; // gone or unknown: the next pass that asks for the list settles it
        const rows = body.messages as Message[];
        if (merge(t, rows)) added = true;
        if (rows.length) t.synced!.seq = rows.at(-1)!.sequence;
        if (rows.length < PAGE) return added;
      }
    }

    /** Send what this chat has that the account does not. */
    async function send(t: Thread): Promise<void> {
      const patch: Record<string, unknown> = {};
      if (!!t.pinned !== t.synced!.pinned) patch.pinned = !!t.pinned;
      if (t.title && t.title !== t.synced!.title && titleMayGo(t)) patch.title = t.title;
      if (Object.keys(patch).length) {
        const { status } = await call('PATCH', `/${t.id}`, JSON.stringify(patch));
        check();
        if (status === 410) return gone(t);
        // A refusal is not asked again: the account's title stands until this one changes.
        if (status !== 404) Object.assign(t.synced!, patch);
        await keep(t);
      }
      for (let stale = 0; stale < 3 && alive(t); ) {
        const batch: StoredMessage[] = [];
        let size = 0;
        for (const rest of toSave(t)) {
          size += bytes(JSON.stringify(rest.map((m) => bodyOf(t, m))));
          if (batch.length && (size > APPEND_MAX || batch.length + 2 > PAGE)) break;
          batch.push(...rest);
        }
        if (!batch.length || refused.has(t.id)) return;
        const { status, body } = await call('POST', `/${t.id}/messages`, JSON.stringify({ after: t.synced!.seq, messages: batch.map((m) => bodyOf(t, m)) }));
        check();
        if (status === 201) {
          const rows = body.messages as Message[];
          merge(t, rows);
          t.synced!.seq = rows.at(-1)!.sequence;
          t.synced!.at = rows.at(-1)!.created_at;
          await keep(t);
        } else if (status === 409) {
          // Another device got there first, or this one did and never heard: read, then go on from there.
          stale += 1;
          if (await pull(t)) changed.add(t.id);
          await keep(t);
        } else if (status === 410) {
          return gone(t);
        } else if (status === 404) {
          next = 'all';
          return;
        } else {
          refused.add(t.id);
          return;
        }
      }
    }

    /** Chats the account has never had. */
    async function add(chats: Thread[]): Promise<void> {
      for (const restore of [false, true]) {
        let batch: Thread[] = [];
        let lines: string[] = [];
        let size = 0;
        const go = async () => {
          if (batch.length) await put(batch, lines, restore);
          batch = [];
          lines = [];
          size = 0;
        };
        for (const t of chats.filter((x) => (x.place === 'adding') === restore)) {
          const one = asLines(t);
          if (!one) continue; // nothing finished in it yet, or nothing that may go
          if (size + one.size > IMPORT_MAX) await go();
          batch.push(t);
          lines.push(...one.lines);
          size += one.size;
        }
        await go();
      }
    }

    async function put(batch: Thread[], lines: string[], restore: boolean): Promise<void> {
      check();
      const { status, body: said } = await call('POST', `/import${restore ? '?restore=1' : ''}`, `${['{"type":"Header","bci":"0.1.0"}', ...lines].join('\n')}\n`, 'application/x-ndjson');
      if (status === 404) throw new Off();
      needsFamily = status === 409 && said.error === 'needs_entity';
      if (needsFamily) throw new Later(AGAIN_MAX_MS);
      if (status >= 400) {
        if (batch.length === 1) refused.add(batch[0]!.id);
        else for (const t of batch) await put([t], asLines(t)?.lines ?? [], restore); // one of them is the trouble
        return;
      }
      for (const t of batch) {
        // Deleted here while it was on its way: the account is told, or it would come back.
        if (!t.messages.length) changeSaved(key!, (s) => void (s.deletes.includes(t.id) || s.deletes.push(t.id)));
        if (!alive(t)) continue;
        check();
        const { status: found, body } = await call('GET', `/${t.id}`);
        check();
        if (found === 410) await gone(t);
        else if (found === 200) {
          if (await follow(t, body as unknown as Conversation)) changed.add(t.id);
          await send(t);
        } else refused.add(t.id);
      }
    }

    /** Deleted on another device. What was never saved stays, on this device only. */
    async function gone(t: Thread): Promise<void> {
      changed.add(t.id);
      const left = unsaved(t);
      if (!left.length) return host.drop(t);
      t.messages = left;
      delete t.synced;
      delete t.summary;
      t.place = 'device';
      await keep(t);
    }
    async function unlink(t: Thread): Promise<void> {
      delete t.synced;
      for (const m of t.messages) delete m.seq;
      await keep(t);
    }
  }

  function count(threads: Thread[]): void {
    const some = threads.filter((t) => t.messages.length);
    counts = { inAccount: some.filter((t) => t.synced).length, onlyHere: some.filter((t) => !t.synced && asLines(t)).length };
    host.told();
  }

  /** On from here: chats already on this device stay on it until the person adds them. */
  async function begin(key: string): Promise<void> {
    const turn = host.turn();
    for (const t of await host.threads()) {
      if (turn !== host.turn()) return;
      if (t.synced || t.place || !t.messages.length) continue;
      t.place = 'device';
      await host.store.put(t);
    }
    if (turn === host.turn()) changeSaved(key, (s) => (s.on = true));
  }

  let opened = '';
  function run(what: 'all' | 'new'): Promise<void> {
    if (running) {
      next = what === 'all' ? 'all' : (next ?? 'new');
      return running;
    }
    clearTimeout(timer);
    running = (async () => {
      state = 'busy';
      host.told();
      try {
        do {
          const now = next ?? what;
          next = null;
          const first = opened !== host.turn() && now === 'all';
          const go = () => pass(now, first);
          // One tab at a time.
          if (navigator.locks) await navigator.locks.request(`shamwari.saved.${host.store.key}`, go);
          else await go();
          if (first) opened = host.turn();
        } while (next);
        state = 'idle';
      } catch (e) {
        if (e instanceof Off) {
          available = false;
          state = 'idle';
        } else if (e instanceof Stale) {
          state = 'idle';
          if (next) queueMicrotask(() => void run(next ?? 'new'));
        } else {
          state = 'waiting';
          const wait = Math.max(e instanceof Later ? e.afterMs : 0, againMs);
          againMs = Math.min(againMs * 2, AGAIN_MAX_MS);
          timer = setTimeout(() => host.canAsk() && void run('all'), wait);
        }
      } finally {
        running = null;
        host.told();
      }
    })();
    return running;
  }

  let soon: ReturnType<typeof setTimeout> | undefined;
  let lastAll = 0;
  return {
    status: (): SyncStatus => ({ available, on: !!host.store.key && !!savedState(host.store.key).on, ...counts, state, needsFamily }),
    /** The app was opened, came back to the front, or the connection returned. */
    look(now = false): Promise<void> {
      if (available === false || (!now && Date.now() - lastAll < 60_000)) return Promise.resolve();
      lastAll = Date.now();
      return run('all');
    },
    /** Something here has changed: an answer arrived, a chat was pinned or deleted. */
    soon(): void {
      if (available === false) return;
      clearTimeout(soon);
      soon = setTimeout(() => void run('new'), 1500);
    },
    async turnOn(): Promise<void> {
      const key = host.store.key;
      if (!key) return;
      await begin(key);
      host.told();
      await run('all');
    },
    /** Nothing more is sent or fetched on this device. What is in the account stays there until it is deleted. */
    turnOff(): void {
      const key = host.store.key;
      if (key) changeSaved(key, (s) => (s.on = false));
      host.told();
    },
    /** Add the chats that are only on this device. */
    async addAll(): Promise<void> {
      for (const t of await host.threads()) {
        if (t.synced || !t.messages.length) continue;
        t.place = 'adding';
        refused.delete(t.id);
        await host.store.put(t);
      }
      await run('all');
    },
    /** Delete every chat in the account and keep the ones on this device, which stay on it. */
    async deleteFromAccount(): Promise<void> {
      const key = host.store.key;
      if (!key) return;
      changeSaved(key, (s) => {
        s.on = false;
        s.wipe = true;
      });
      for (const t of await host.threads()) {
        if (!t.synced) continue;
        delete t.synced;
        for (const m of t.messages) delete m.seq;
        t.place = 'device';
        await host.store.put(t);
      }
      await run('new');
    },
    /** Another person: what was learned about the last one is not theirs. */
    forget(): void {
      available = null;
      needsFamily = false;
      state = 'idle';
      counts = { onlyHere: 0, inAccount: 0 };
      lastAll = 0;
      againMs = AGAIN_FIRST_MS;
      clearTimeout(timer);
      clearTimeout(soon);
      refused.clear();
    },
  };
}
export type Sync = ReturnType<typeof createSync>;
