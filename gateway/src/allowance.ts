import limits from '../usage-limits.json';
import type { AuthContext, Env, Message } from './types';
import { planOf, type PlanName } from './plan';
import { withTimeout } from './timeout';
import { WORKOS_KEY_TYPE } from './workos';

/**
 * How much Shamwari a signed-in person has used, and how much their plan includes
 * (docs/usage-limits.md).
 *
 * Three windows run side by side: seven hours, a week and a month. The amounts are in
 * usage-limits.json, per global Mukoko plan. The running totals live in one Durable Object
 * per person (PersonUsage), because a limit needs one place that sees every request: the
 * usage events on the queue are the durable record and arrive too late to stop anything.
 *
 * What is kept is counts only: tokens and answers, by window and by model. Never a question,
 * an answer, an id or an email. The object is addressed by a one-way hash of the person id
 * and does not store it.
 */

export type WindowName = 'seven_hours' | 'week' | 'month';
export const WINDOWS: readonly WindowName[] = ['seven_hours', 'week', 'month'];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const SEVEN_HOURS_MS = 7 * HOUR;
/** Weeks and months turn over at midnight in Harare: Central Africa Time, UTC+2, no summer time. */
const CAT = 2 * HOUR;
/**
 * The longest `Retry-After` sent. A month can be further off than a client timer can count
 * (2^31 ms, about 25 days), and an overflowing timer fires at once. `resets_at` is exact.
 */
const RETRY_AFTER_MAX_SEC = 86_400;
const COUNTER_TIMEOUT_MS = 2_000;
/** Kept this long after the month they belong to, then deleted if the person has not come back. */
const KEEP_AFTER_MONTH_MS = 7 * DAY;

interface Counter {
  /** When this window opened. */
  start: number;
  tokens: number;
}

export interface UsageState {
  seven_hours: Counter;
  week: Counter;
  month: Counter;
  /** This month, by the model that answered. */
  models: Record<string, { answers: number; tokens: number }>;
}

/** The start of the calendar week (Monday) or month that `now` falls in, Harare time. */
export function calendarStart(window: 'week' | 'month', now: number): number {
  const d = new Date(now + CAT);
  const day = window === 'month' ? 1 : d.getUTCDate() - ((d.getUTCDay() + 6) % 7);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), day) - CAT;
}

/** When a window that opened at `start` ends. */
export function windowEnd(window: WindowName, start: number): number {
  if (window === 'seven_hours') return start + SEVEN_HOURS_MS;
  if (window === 'week') return start + 7 * DAY;
  const d = new Date(start + CAT);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - CAT;
}

/** The state as of `now`: any window that has ended is empty again. A seven-hour window opens with the first use. */
export function current(state: UsageState | undefined, now: number): UsageState {
  const open = (w: WindowName, start: number): Counter => {
    const c = state?.[w];
    return c && now >= c.start && now < windowEnd(w, c.start) ? { ...c } : { start, tokens: 0 };
  };
  const month = open('month', calendarStart('month', now));
  return {
    seven_hours: open('seven_hours', now),
    week: open('week', calendarStart('week', now)),
    month,
    models: state && month.start === state.month.start ? { ...state.models } : {},
  };
}

export function add(state: UsageState | undefined, now: number, model: string, tokens: number): UsageState {
  const s = current(state, now);
  for (const w of WINDOWS) s[w].tokens += tokens;
  const m = Object.hasOwn(s.models, model) ? s.models[model]! : { answers: 0, tokens: 0 };
  s.models[model] = { answers: m.answers + 1, tokens: m.tokens + tokens };
  return s;
}

export interface WindowReport {
  window: WindowName;
  used: number;
  limit: number;
  /** ISO time the window ends; null for a seven-hour window nothing has opened yet. */
  resets_at: string | null;
}

export function report(state: UsageState, plan: PlanName): WindowReport[] {
  return WINDOWS.map((window) => ({
    window,
    used: state[window].tokens,
    limit: limits.plans[plan][window],
    resets_at:
      window === 'seven_hours' && state.seven_hours.tokens === 0
        ? null
        : new Date(windowEnd(window, state[window].start)).toISOString(),
  }));
}

/** The used-up window that ends last: until then nothing more can be asked, whatever the others say. */
export function exceeded(windows: WindowReport[]): (WindowReport & { resets_at: string }) | null {
  const over = windows.filter(
    (w): w is WindowReport & { resets_at: string } => w.used >= w.limit && w.resets_at !== null,
  );
  return over.sort((a, b) => Date.parse(b.resets_at) - Date.parse(a.resets_at))[0] ?? null;
}

/** The windows that the last `tokens` took over their limit: each is named once, by the answer that crossed it. */
export function justReached(windows: WindowReport[], tokens: number): WindowName[] {
  return windows.filter((w) => w.used >= w.limit && w.used - tokens < w.limit).map((w) => w.window);
}

export function retryAfterSeconds(resetsAt: string, now = Date.now()): number {
  return Math.min(RETRY_AFTER_MAX_SEC, Math.max(1, Math.ceil((Date.parse(resetsAt) - now) / 1000)));
}

/**
 * Tokens when the model did not say: a stopped stream, or a provider that sends no usage
 * block. About four characters to a token. An estimate, so that such an answer is not free.
 */
export function estimateTokens(messages: Message[], answer: string): number {
  return Math.ceil(messages.reduce((n, m) => n + m.content.length, answer.length) / 4);
}

/**
 * What an answer takes from an allowance. Input the provider had just seen costs about a fifth ($0.26 a million
 * against $1.40 on GLM-5.3, December 2026), and is counted so: a long chat resends itself with every question, and
 * would use up a plan in a few of them otherwise.
 */
export const CACHED_SHARE = 0.2;
export function countedTokens(input: number, output: number, cached = 0): number {
  const seen = Math.min(cached, input);
  return Math.ceil(input - seen + seen * CACHED_SHARE + output);
}

/** Allowances are for signed-in people. An API key keeps its own monthly cap (index.ts). */
export function hasAllowance(env: Env, auth: AuthContext): boolean {
  return auth.keyType === WORKOS_KEY_TYPE && env.PERSON_USAGE !== undefined;
}

async function call(env: Env, auth: AuthContext, init?: RequestInit): Promise<UsageState> {
  const ns = env.PERSON_USAGE!;
  const stub = ns.get(ns.idFromName(auth.ownerEntityId));
  const res = await withTimeout(stub.fetch('https://person-usage/', init), COUNTER_TIMEOUT_MS, 'usage counter');
  if (!res.ok) throw new Error(`usage counter answered ${res.status}`);
  return (await res.json()) as UsageState;
}

export interface Usage {
  /** Null when it is not known: the amounts below are then Free's, which every plan has at least, and stop no one. */
  plan: PlanName | null;
  windows: WindowReport[];
  models: { model: string; answers: number; tokens: number }[];
}

/**
 * Throws when the counter cannot be read: the caller decides what that means. `signIn` is the person's own, for
 * reading their plan; `planAge` asks for a plan read no longer ago than that (plan.ts).
 */
export async function readUsage(env: Env, auth: AuthContext, signIn?: string, planAge?: number): Promise<Usage> {
  const [plan, state] = await Promise.all([planOf(env, auth, signIn, planAge), call(env, auth)]);
  return {
    plan,
    windows: report(state, plan ?? 'free'),
    models: Object.entries(state.models)
      .map(([model, m]) => ({ model, ...m }))
      .sort((a, b) => b.tokens - a.tokens),
  };
}

/** Never throws: a count that is lost must not lose the answer with it. */
export async function countUsage(
  env: Env,
  auth: AuthContext,
  model: string,
  tokens: number,
  signIn?: string,
): Promise<void> {
  if (!hasAllowance(env, auth) || !(tokens > 0)) return;
  try {
    const [plan, state] = await Promise.all([
      planOf(env, auth, signIn),
      call(env, auth, { method: 'POST', body: JSON.stringify({ model, tokens }) }),
    ]);
    for (const w of justReached(report(state, plan ?? 'free'), tokens)) {
      // How often each limit is reached, so that raising one rests on real use. A plan and a window: never who.
      env.LIMITS?.writeDataPoint({ indexes: [w], blobs: [plan ?? 'unknown', w], doubles: [1] });
    }
  } catch (e) {
    console.error('usage not counted', String(e));
  }
}

export interface UsageStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  deleteAll(): Promise<void>;
  setAlarm(at: number): Promise<void>;
}

const STATE = 'usage';

/**
 * One instance per person: the single place their use is added up. A plain class, like the
 * site's SessionRefresh, so it needs no runtime import and can be tested as it is. The read
 * and the write in `fetch` cannot interleave with another request's: a Durable Object holds
 * other events back while its storage is being read.
 */
export class PersonUsage {
  constructor(private readonly state: { storage: UsageStorage }) {}

  async fetch(req: Request): Promise<Response> {
    const input =
      req.method === 'POST' ? ((await req.json().catch(() => null)) as { model?: unknown; tokens?: unknown } | null) : undefined;
    const stored = (await this.state.storage.get(STATE)) as UsageState | undefined;
    const now = Date.now();
    if (input === undefined) return Response.json(current(stored, now));

    const { model, tokens } = input ?? {};
    if (typeof model !== 'string' || typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens <= 0) {
      return new Response('bad request', { status: 400 });
    }
    const next = add(stored, now, model.slice(0, 120), tokens);
    await this.state.storage.put(STATE, next);
    if (next.month.start !== stored?.month.start) {
      await this.state.storage.setAlarm(windowEnd('month', next.month.start) + KEEP_AFTER_MONTH_MS);
    }
    return Response.json(next);
  }

  /** Set once a month, and moved on by any use in a later month: when it fires, the person has not been back. */
  async alarm(): Promise<void> {
    await this.state.storage.deleteAll();
  }
}
