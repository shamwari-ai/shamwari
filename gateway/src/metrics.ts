import { sseDataLines, takeSseEvents } from './sse';
import type { Env } from './types';
import { TRANSCRIBE_MODEL, TRANSCRIBE_PATH } from './transcribe';

/**
 * Privacy-safe request metrics for Workers Analytics Engine (#427).
 *
 * Every blob and double is a routing dimension or a count. Prompt text,
 * response text, API keys, owner ids, emails and query strings never enter
 * a data point: Analytics Engine is a metrics store, not a log of what
 * people asked. A missing METRICS binding is a no-op so local tests and
 * `wrangler dev` without the dataset still serve.
 *
 * Schema (dataset `shamwari_gateway`):
 *   index1  route
 *   blob1   route
 *   blob2   model
 *   blob3   tier
 *   blob4   status
 *   blob5   cache status (hit | miss | none)
 *   blob6   scope (platform | community | personal | none)
 *   blob7   inference path
 *   blob8   Ground (hit | miss | none)
 *   blob9   outcome (ok | error)
 *   double1 latency_ms
 *   double2 ttfb_ms
 *   double3 input tokens
 *   double4 output tokens
 *   double5 error (1 or 0)
 *   double6 cache hit (1 or 0)
 */

export const METRIC_ROUTES = [
  '/health',
  '/ready',
  '/v1/models',
  TRANSCRIBE_PATH,
  '/v1/usage',
  '/v1/profile/missing',
  '/v1/ground/context',
  '/v1/chat/completions',
  '/v1/responses',
  '/v1/channels/sms',
  '/v1/channels/ussd',
] as const;

const SCOPES = new Set(['platform', 'community', 'personal', 'none']);
const TIERS = new Set(['economy', 'standard', 'premium', 'extractive', 'retrieval', 'none']);
const PATHS = new Set(['gateway', 'workers-ai', 'extractive', 'mind', 'none']);
const CACHE = new Set(['hit', 'miss', 'none']);
const GROUND = new Set(['hit', 'miss', 'none']);

/** Model ids only: letters, digits, `@`, `/`, `.`, `_`, `:`, `-`. Anything else is dropped. */
const MODEL_OK = /^[@a-zA-Z0-9._:/-]{1,80}$/;

export interface GatewayMetric {
  route: string;
  model?: string | null;
  tier?: string | null;
  status: number;
  cacheStatus?: string | null;
  scope?: string | null;
  inferencePath?: string | null;
  ground?: string | null;
  latencyMs: number;
  ttfbMs: number;
  inputTokens?: number;
  outputTokens?: number;
}

export function safeRoute(pathname: string): string {
  return (METRIC_ROUTES as readonly string[]).includes(pathname) ? pathname : 'other';
}

export function safeModel(raw: string | null | undefined): string {
  if (!raw) return 'none';
  const trimmed = raw.trim();
  return MODEL_OK.test(trimmed) ? trimmed : 'unknown';
}

function pick(raw: string | null | undefined, allowed: Set<string>, fallback: string): string {
  return raw && allowed.has(raw) ? raw : fallback;
}

function count(n: number | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0;
}

function ms(n: number): number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : 0;
}

/** The Analytics Engine point for one request. Pure, so tests can inspect every field. */
export function metricPoint(m: GatewayMetric): AnalyticsEngineDataPoint {
  const status = Number.isInteger(m.status) ? m.status : 0;
  const error = status >= 400 ? 1 : 0;
  const cache = pick(m.cacheStatus, CACHE, 'none');
  const route = safeRoute(m.route);
  return {
    indexes: [route.slice(0, 96)],
    blobs: [
      route,
      safeModel(m.model),
      pick(m.tier, TIERS, 'none'),
      String(status),
      cache,
      pick(m.scope, SCOPES, 'none'),
      pick(m.inferencePath, PATHS, 'none'),
      pick(m.ground, GROUND, 'none'),
      error ? 'error' : 'ok',
    ],
    doubles: [
      ms(m.latencyMs),
      ms(m.ttfbMs),
      count(m.inputTokens),
      count(m.outputTokens),
      error,
      cache === 'hit' ? 1 : 0,
    ],
  };
}

/** True when any blob still carries a forbidden substring (prompt, email, key). */
export function pointHasForbiddenText(point: AnalyticsEngineDataPoint, forbidden: readonly string[]): boolean {
  const blobs = (point.blobs ?? []).map((b) => (typeof b === 'string' ? b : ''));
  const hay = blobs.join('\n').toLowerCase();
  return forbidden.some((f) => f.length > 0 && hay.includes(f.toLowerCase()));
}

export function emitMetric(env: Env, metric: GatewayMetric): void {
  const ds = env.METRICS;
  if (!ds) return;
  try {
    ds.writeDataPoint(metricPoint(metric));
  } catch {
    // Metrics must never fail a request.
  }
}

interface ShamwariFields {
  tier?: unknown;
  scope?: unknown;
  grounded?: unknown;
  cache_hit?: unknown;
  inference_path?: unknown;
  model_served?: unknown;
}

interface JsonBody {
  shamwari?: ShamwariFields;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/**
 * Drain a chat stream and keep only what the closing chunk says about it: the `shamwari` metadata and the token counts.
 * A text chunk is never parsed; it is skipped on the absence of either marker.
 */
async function streamMeta(body: ReadableStream<Uint8Array>): Promise<{ meta: JsonBody; broken: boolean }> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let meta: JsonBody = {};
  let broken = false;
  for (;;) {
    const { value, done } = await reader.read();
    buf += done ? dec.decode() : dec.decode(value, { stream: true });
    const taken = takeSseEvents(buf);
    buf = taken.rest;
    for (const ev of taken.events) {
      const data = sseDataLines(ev);
      if (!data.includes('"shamwari":') && !data.startsWith('{"error":')) continue;
      try {
        const chunk = JSON.parse(data) as JsonBody & { error?: unknown };
        if (chunk.error) broken = true;
        else if (chunk.shamwari) meta = { shamwari: chunk.shamwari, usage: chunk.usage };
      } catch {
        // Not a chunk of ours: nothing to read from it.
      }
    }
    if (done) return { meta, broken };
  }
}

/**
 * Record one finished request. JSON bodies contribute only the `shamwari`
 * metadata and token counts; the answer text is never read into a metric.
 * An SSE body is drained on a clone so latency is end-to-end. Only its last
 * chunk carries the `shamwari` metadata, and only that and the token counts are
 * kept: the text chunks are dropped as they pass.
 */
export async function recordResponse(
  env: Env,
  pathname: string,
  res: Response,
  started: number,
  ttfbMs: number,
): Promise<void> {
  if (!env.METRICS) return;
  if (pathname === TRANSCRIBE_PATH) {
    // Speech results are deliberately never cloned or parsed for observability.
    emitMetric(env, { route: pathname, model: res.ok ? TRANSCRIBE_MODEL : null, status: res.status, latencyMs: Date.now() - started, ttfbMs });
    return;
  }
  const latencyMs = Date.now() - started;
  const ctype = res.headers.get('Content-Type') ?? '';
  let model: string | null = null;
  let tier: string | null = null;
  let scope: string | null = null;
  let cacheStatus: string = 'none';
  let inferencePath: string | null = null;
  let ground: string = 'none';
  let inputTokens = 0;
  let outputTokens = 0;
  let status = res.status;

  const read = (body: JsonBody) => {
    const s = body.shamwari;
    if (s && typeof s === 'object') {
      tier = str(s.tier);
      scope = str(s.scope);
      inferencePath = str(s.inference_path);
      if (s.grounded === true) ground = 'hit';
      else if (s.grounded === false) ground = 'miss';
      if (s.cache_hit === true) cacheStatus = 'hit';
      else if (s.cache_hit === false) cacheStatus = 'miss';
      model = str(s.model_served);
    }
    inputTokens = num(body.usage?.prompt_tokens);
    outputTokens = num(body.usage?.completion_tokens);
  };

  try {
    if (ctype.includes('application/json')) {
      read((await res.clone().json()) as JsonBody);
    } else if (ctype.includes('text/event-stream') && res.body) {
      const { meta, broken } = await streamMeta(res.clone().body!);
      read(meta);
      // The status line went out before the answer broke: 200 would hide it.
      if (broken) status = 502;
    }
  } catch {
    // A body we cannot read still yields route, status and latency.
  }

  emitMetric(env, {
    route: pathname,
    model,
    tier,
    status,
    cacheStatus,
    scope,
    inferencePath,
    ground,
    latencyMs: Date.now() - started,
    ttfbMs,
    inputTokens,
    outputTokens,
  });
}
