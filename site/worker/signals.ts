/**
 * Product signals: do people come back, does Shamwari help, and where does it fail (docs/product-signals.md).
 *
 * POST /chat/signals, from the chat page only, one small JSON event at a time. Each becomes one point in the Workers
 * Analytics Engine dataset `shamwari_product`. A point is a COUNT: every field is matched against the fixed lists below
 * and anything else is refused, so there is nowhere for a question, an answer, a comment, a name, an account id, a session id
 * or a device id to go. The session is checked (so strangers cannot write counts) and then forgotten: nothing from it is
 * read into a point. Two points can therefore never be tied to the same person, on purpose.
 *
 * Coming back is still countable without an id because the DEVICE remembers the week it first opened the chat
 * (src/chat/signals.ts) and says only that week, and whether this is its first time this week.
 *
 * Schema (dataset `shamwari_product`):
 *   index1  kind
 *   blob1   kind      open | answered | failed | rating | reason
 *   blob2   detail    failed: the error kind; rating: up | down; reason: why it did not help; else none
 *   blob3   cohort    open, answered: the Monday (UTC) of the week this device first opened the chat; else none
 *   blob4   language  rating, reason: the interface language; else none
 *   blob5   scope     rating, reason: platform | community | personal; else none
 *   blob6   path      rating, reason: how the answer was made; else none
 *   double1 count     1, or -1 when a person takes a rating back, so SUM(double1) is right
 *   double2 week      open, answered: whole weeks since the cohort week (0 = the first week)
 *   double3 new_week  open, answered: 1 for this device's first such day this week, else 0
 *   double4 grounded  rating, reason: 1 when the answer had a source
 */
export const SIGNALS_PATH = '/chat/signals';

export interface Dataset {
  writeDataPoint(p: { indexes: string[]; blobs: string[]; doubles: number[] }): void;
}

const FAILURES = ['unauthorized', 'payment_required', 'forbidden_scope', 'rate_limited', 'unavailable', 'busy', 'offline', 'bad_request', 'unknown', 'scope_requires_local_inference'];
const RATINGS = ['up', 'down'];
export const REASONS = ['wrong', 'unclear', 'source', 'language'];
const LANGUAGES = ['en', 'sn', 'nd'];
const SCOPES = ['platform', 'community', 'personal'];
const PATHS = ['gateway', 'workers-ai', 'extractive', 'mind'];

const WEEK = 7 * 86_400_000;
const MAX_BYTES = 512;

const oneOf = (v: unknown, allowed: readonly string[]): string | null => (typeof v === 'string' && allowed.includes(v) ? v : null);

/** Whole weeks from a cohort's Monday to now, or null if the date is not a Monday, is in the future, or is implausibly old. */
export function weeksSince(cohort: unknown, now: number): number | null {
  if (typeof cohort !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cohort)) return null;
  const at = Date.parse(`${cohort}T00:00:00Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== cohort || new Date(at).getUTCDay() !== 1) return null;
  const weeks = Math.floor((now - at) / WEEK);
  return weeks >= 0 && weeks <= 520 ? weeks : null;
}

/** The point for one event, or null when any field is not on its list. Pure, so tests can inspect every field. */
export function signalPoint(body: unknown, now: number): { indexes: string[]; blobs: string[]; doubles: number[] } | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const kind = b.kind;

  if (kind === 'open' || kind === 'answered') {
    const week = weeksSince(b.cohort, now);
    if (week === null || typeof b.newWeek !== 'boolean') return null;
    return { indexes: [kind], blobs: [kind, 'none', b.cohort as string, 'none', 'none', 'none'], doubles: [1, week, b.newWeek ? 1 : 0, 0] };
  }
  if (kind === 'failed') {
    const why = oneOf(b.detail, FAILURES);
    return why ? { indexes: [kind], blobs: [kind, why, 'none', 'none', 'none', 'none'], doubles: [1, 0, 0, 0] } : null;
  }
  if (kind === 'rating' || kind === 'reason') {
    const detail = oneOf(b.detail, kind === 'rating' ? RATINGS : REASONS);
    const language = oneOf(b.language, LANGUAGES);
    const scope = oneOf(b.scope, SCOPES);
    const path = oneOf(b.path, PATHS);
    if (!detail || !language || !scope || !path || typeof b.grounded !== 'boolean' || typeof b.undo !== 'boolean') return null;
    return { indexes: [kind], blobs: [kind, detail, 'none', language, scope, path], doubles: [b.undo ? -1 : 1, 0, 0, b.grounded ? 1 : 0] };
  }
  return null;
}

const answer = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });

export interface SignalDeps {
  dataset?: Dataset;
  /** Is there a session behind this request? Only yes or no: who it is never reaches this file. */
  signedIn(): Promise<boolean>;
  now(): number;
}

export async function signals(req: Request, deps: SignalDeps): Promise<Response> {
  if (req.method !== 'POST') return answer(405, { Allow: 'POST' });
  // The chat page and nobody else: a browser always names the origin on a POST.
  if (req.headers.get('Origin') !== new URL(req.url).origin) return answer(403);
  if (!(req.headers.get('Content-Type') ?? '').startsWith('application/json')) return answer(415);
  if (Number(req.headers.get('Content-Length') ?? 0) > MAX_BYTES) return answer(413);
  try {
    if (!(await deps.signedIn())) return answer(401);
  } catch {
    return answer(503, { 'Retry-After': '60' });
  }
  const raw = await req.text();
  if (raw.length > MAX_BYTES) return answer(413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return answer(400);
  }
  const point = signalPoint(body, deps.now());
  if (!point) return answer(400);
  try {
    deps.dataset?.writeDataPoint(point); // no binding (local development): counted nowhere
  } catch (err) {
    console.error('signal write failed:', err instanceof Error ? err.message : 'unknown error');
  }
  return answer(204);
}
