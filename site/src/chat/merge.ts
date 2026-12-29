import type { StoredMessage, Thread } from './store';

/**
 * The same chat open in two tabs. Each tab holds its own copy, and a chat is stored whole, so a tab that wrote its copy as it
 * was would erase what the other had added. Instead, what is stored is joined into the copy first: whatever this tab changed
 * since it last read or wrote the chat stands, and everything else is as it is stored.
 */
type Fields = Record<string, unknown>;

/** What each copy of a chat said when it was last the same as the stored one, field by field. */
const last = new WeakMap<Thread, Map<string, string>>();

/** Counts what was written: a read that a write overtook is older than the copy, and is not joined into it. */
export let writes = 0;

/** Note what `stored` says now. Call what it returns once that is what is stored, and `t` is the copy that knows it. */
export function remember(t: Thread, stored = t): () => void {
  const seen = new Map<string, string>();
  const note = (o: object, of: string) => {
    for (const [k, v] of Object.entries(o)) if (k !== 'messages') seen.set(of + k, JSON.stringify(v));
  };
  note(stored, '');
  for (const m of stored.messages) note(m, `${m.id}.`);
  return () => {
    writes += 1;
    last.set(t, seen);
  };
}

/** Join what is stored into `t`, in place. True when `t` has messages it did not have. */
export function join(t: Thread, stored: Thread): boolean {
  const seen = last.get(t);
  const take = (to: object, from: object, of: string) => {
    const [a, b] = [to as Fields, from as Fields];
    for (const k of Object.keys({ ...a, ...b })) {
      if (k === 'messages' || JSON.stringify(a[k]) !== seen?.get(of + k)) continue;
      if (b[k] === undefined) delete a[k];
      else a[k] = b[k];
    }
  };
  take(t, stored, '');
  let added = false;
  stored.messages.forEach((m, i) => {
    const mine = t.messages.find((x) => x.id === m.id);
    if (mine) return take(mine, m, `${m.id}.`);
    if (seen?.has(`${m.id}.id`)) return; // this tab took it away
    let at: number;
    if (m.role === 'assistant') {
      at = t.messages.findIndex((x) => x.id === stored.messages[i - 1]?.id) + 1;
      const question = t.messages[at - 1];
      if (!question || t.messages[at]?.role === 'assistant') return; // both tabs were given the answer: one is enough
      question.status = 'sent';
      for (const k of ['hint', 'error', 'why', 'attempts'] as const) delete question[k];
    } else {
      at = t.messages.findIndex((x) => x.role === 'user' && x.at > m.at);
      if (at < 0) at = t.messages.length;
    }
    t.messages.splice(at, 0, m);
    added = true;
  });
  return added;
}

/** Whether a question already has its answer, which another tab may have been given. */
export const answered = (t: Thread, m: StoredMessage): boolean => t.messages[t.messages.indexOf(m) + 1]?.role === 'assistant';
