import type { AskErrorKind, Language } from './types';
import type { StoredMessage } from './store';

/**
 * Product signals (docs/product-signals.md; the server side is worker/signals.ts): whether people come back, whether an
 * answer helped, and what went wrong. Counts only. No question, answer, comment, name or id is ever put in one.
 *
 * Coming back is counted without an id: this device keeps the week the person first opened the chat and says only that
 * week, at most once a day for opening and once a day for getting an answer. That record stays on the device.
 */
export type Rating = 'up' | 'down';
export const REASONS = ['wrong', 'unclear', 'source', 'language'] as const;
export type Reason = (typeof REASONS)[number];

type Visit = 'open' | 'answered';
/** What the device remembers: the first week, and the last day each kind of visit was counted. */
interface Seen {
  cohort: string;
  open?: string;
  answered?: string;
}

const KEY = 'shamwari.seen';
const day = (t: number): string => new Date(t).toISOString().slice(0, 10);

/** The Monday (UTC) of the week a day falls in. */
export function mondayOf(t: number): string {
  const back = (new Date(t).getUTCDay() + 6) % 7;
  return day(t - back * 86_400_000);
}

export interface SignalsDeps {
  /** May anything be sent now? No while offline, in offline mode, or signed out. */
  allowed(): boolean;
  /** The signed-in person's store key (chat/user.ts): keeps two people on one device apart. It names a record on this device and is never sent. */
  who(): string | null;
  now?: () => number;
  fetch?: typeof fetch;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

export function createSignals(deps: SignalsDeps) {
  const now = deps.now ?? Date.now;
  const doFetch = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const sending = new Set<string>();
  const failures = new Set<string>();

  /** True once the server has taken it. A signal is never retried, queued or shown: it must not get in anyone's way. */
  async function send(body: Record<string, unknown>): Promise<boolean> {
    if (!deps.allowed()) return false;
    try {
      const res = await doFetch('/chat/signals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true,
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function visit(kind: Visit): Promise<void> {
    const who = deps.who();
    if (!who || !deps.allowed()) return;
    const key = `${KEY}.${who}`;
    const t = now();
    const today = day(t);
    const week = mondayOf(t);
    const read = (): Seen | null => {
      const raw = (deps.storage ?? localStorage).getItem(key);
      const v = raw ? (JSON.parse(raw) as Partial<Seen>) : null;
      return v && typeof v.cohort === 'string' ? (v as Seen) : null;
    };
    const lock = `${key}.${kind}`;
    if (sending.has(lock)) return;
    sending.add(lock);
    try {
      const seen = read() ?? { cohort: week };
      const last = seen[kind];
      if (last === today) return;
      // Written only once it is counted, so a day that could not be sent is tried again at the next chance.
      if (await send({ kind, cohort: seen.cohort, newWeek: !last || mondayOf(Date.parse(last)) !== week })) {
        // Read again: the other kind of visit may have been written while this one was on its way.
        (deps.storage ?? localStorage).setItem(key, JSON.stringify({ ...(read() ?? seen), [kind]: today }));
      }
    } catch {
      /* no storage: without a memory of the last visit every load would count as a new one, so none is counted */
    } finally {
      sending.delete(lock);
    }
  }

  const about = (m: StoredMessage, language: Language) => ({
    language,
    scope: m.answer!.scope,
    path: m.answer!.inferencePath,
    grounded: m.answer!.grounded,
  });

  return {
    opened: () => visit('open'),
    answered: () => visit('answered'),
    /** A question that failed, once however often it is retried while the page is open. */
    failed(id: string, detail: AskErrorKind): void {
      if (failures.has(id)) return;
      failures.add(id);
      void send({ kind: 'failed', detail });
    },
    rating(m: StoredMessage, detail: Rating, undo: boolean, language: Language): void {
      void send({ kind: 'rating', detail, undo, ...about(m, language) });
    },
    reason(m: StoredMessage, detail: Reason, undo: boolean, language: Language): void {
      void send({ kind: 'reason', detail, undo, ...about(m, language) });
    },
  };
}
