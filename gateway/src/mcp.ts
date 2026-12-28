/**
 * First-party MCP dispatch for Shamwari Chat (shamwari-ai/shamwari#436).
 *
 * The chat drawer lists the official servers. This module is the gateway's
 * only path to them: a Cloudflare Service Binding when one is present, HTTPS
 * to the public URL when it is not (local dev, staging, or a host that is
 * not a Worker of ours). Public and free sessions get a read-only tool
 * allowlist. Events and GitHub need a signed-in person's Mukoko token,
 * forwarded and never stored.
 *
 * Personal-layer text never leaves this Worker for an MCP server: tool
 * arguments that look like the person's own information are refused
 * (AGENTS.md rule 1).
 */
import { personSessionToken } from './auth';
import { needsOwnInformation } from './personal';
import type { AuthContext, Env } from './types';
import { WORKOS_KEY_TYPE } from './workos';

export const MCP_RATE_LIMIT = 30;
export const MCP_RATE_WINDOW_SEC = 60;
export const MCP_TIMEOUT_MS = 8_000;
export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const MCP_MAX_BODY = 32_768;
/** The most an MCP server may answer with. A larger answer is dropped, not cut, so no half-read JSON is passed on. */
export const MCP_MAX_RESPONSE = 262_144;

export type McpAuth = 'public' | 'mukoko';
export type McpBinding =
  | 'KWELI_MCP'
  | 'NEWS_MCP'
  | 'EVENTS_MCP'
  | 'MZIZI_MCP'
  | 'GITHUB_MCP';

export interface McpServer {
  id: string;
  name: string;
  summary: string;
  url: string;
  auth: McpAuth;
  /** Service Binding on Env, when the target Worker name is verified. Absent: HTTPS only. */
  binding?: McpBinding;
  /** Read-only tools a public or free session may call. */
  readTools: readonly string[];
  /** Extra read tools a signed-in person may call. Still no writes. */
  signedInReadTools?: readonly string[];
}

/**
 * Official first-party servers. Worker names were read from the Nyuchi Web
 * Services account on 2026-12-26: kweli-mcp, mukoko-news-gateway,
 * mukoko-events-mcp, mzizi-mcp, shamwari-github-mcp. Weather is the Next.js
 * site at weather.mukoko.com (no MCP Worker to bind). Docs is Mintlify.
 */
export const MCP_SERVERS: readonly McpServer[] = [
  {
    id: 'kweli',
    name: 'Kweli',
    summary: 'Businesses, places and verification on the Mukoko trust ladder.',
    url: 'https://kweli.mukoko.com/mcp',
    auth: 'public',
    binding: 'KWELI_MCP',
    readTools: [
      'kweli_get_task_status',
      'kweli_get_task_records',
      'kweli_list_recent_places',
      'kweli_compute_pluscode',
      'kweli_overpass_lookup',
      'kweli_resolve_hierarchy',
      'kweli_list_geo_areas',
      'kweli_search_places',
      'kweli_get_place',
      'kweli_get_organization',
      'kweli_get_verification',
      'kweli_get_open_stats',
    ],
  },
  {
    id: 'news',
    name: 'Mukoko News',
    summary: 'Pan-African news: briefings, stories, sources and articles.',
    url: 'https://news.mukoko.com/mcp',
    auth: 'public',
    binding: 'NEWS_MCP',
    readTools: [
      'news_get_briefing',
      'news_track_story',
      'news_get_location_news',
      'news_compare_locations',
      'news_get_source_view',
      'news_find_stories',
      'news_get_article',
      'news_list_categories',
      'news_list_sources',
      'news_get_stats',
      'news_get_trending_analytics',
      'news_detect_surge',
      'news_get_content_analytics',
      'get_briefing',
      'track_story',
      'get_location_news',
      'compare_locations',
      'get_source_view',
      'find_stories',
      'get_article',
      'list_categories',
      'list_sources',
      'get_stats',
      'get_trending_analytics',
      'detect_surge',
      'get_content_analytics',
    ],
    signedInReadTools: ['news_get_my_feed', 'get_my_feed'],
  },
  {
    id: 'weather',
    name: 'Mukoko Weather',
    summary: 'Weather intelligence for Zimbabwe: forecasts, frost and farming advice.',
    url: 'https://weather.mukoko.com/mcp',
    auth: 'public',
    readTools: [
      'weather_get_current',
      'weather_get_forecast',
      'weather_get_hourly',
      'weather_search_places',
      'weather_get_alerts',
      'get_current',
      'get_forecast',
      'search',
    ],
  },
  {
    id: 'events',
    name: 'Mukoko Events',
    summary: 'Events discovery. Needs Mukoko sign-in.',
    url: 'https://events.mukoko.com/mcp',
    auth: 'mukoko',
    binding: 'EVENTS_MCP',
    readTools: [],
    signedInReadTools: [
      'events_search',
      'events_get',
      'events_list',
      'search_events',
      'get_event',
      'list_events',
      'events_get_event',
      'events_list_events',
    ],
  },
  {
    id: 'mzizi',
    name: 'Mzizi',
    summary: 'Design-system search. Free lookups need no account; Fundi needs sign-in.',
    url: 'https://mcp.mzizi.dev/mcp',
    auth: 'public',
    binding: 'MZIZI_MCP',
    readTools: ['mzizi_search'],
  },
  {
    id: 'docs',
    name: 'Shamwari Docs',
    summary: 'Search the Shamwari documentation.',
    url: 'https://docs.shamwari.ai/mcp',
    auth: 'public',
    readTools: ['search_shamwari', 'query_docs_filesystem_shamwari'],
  },
  {
    id: 'github',
    name: 'Shamwari GitHub',
    summary: 'GitHub reviews and issues. Needs Mukoko sign-in.',
    url: 'https://github.shamwari.ai/mcp',
    auth: 'mukoko',
    binding: 'GITHUB_MCP',
    readTools: [],
    signedInReadTools: [
      'shamwari_whoami',
      'shamwari_list_pull_requests',
      'shamwari_get_pull_request',
      'shamwari_get_pull_request_diff',
      'shamwari_list_issues',
      'shamwari_get_issue',
    ],
  },
];

const BY_ID = new Map(MCP_SERVERS.map((s) => [s.id, s]));

const WRITE_TOOL =
  /(^|_)(seed|create|update|delete|write|admin|trigger|drain|enrich|submit|feedback|execute|request_place|comment|merge|approve|push|publish|invite|report)(_|$)/i;

const PASS_METHODS = new Set(['initialize', 'notifications/initialized', 'ping', 'tools/list']);

export function mcpServer(id: string): McpServer | undefined {
  return BY_ID.get(id);
}

export function isSignedIn(auth: AuthContext): boolean {
  return auth.keyType === WORKOS_KEY_TYPE;
}

/** Tools this caller may invoke. Writes never appear. */
export function allowedTools(server: McpServer, auth: AuthContext): readonly string[] {
  const signed = isSignedIn(auth);
  if (server.auth === 'mukoko' && !signed) return [];
  const extra = signed ? (server.signedInReadTools ?? []) : [];
  return [...server.readTools, ...extra];
}

export function toolAllowed(server: McpServer, auth: AuthContext, name: string): boolean {
  if (!name || WRITE_TOOL.test(name)) return false;
  // Authentication is not authorisation. Unknown tools fail closed on every server.
  return allowedTools(server, auth).includes(name);
}

export function catalogDoc(auth: AuthContext) {
  return {
    servers: MCP_SERVERS.map((s) => ({
      id: s.id,
      name: s.name,
      summary: s.summary,
      url: s.url,
      auth: s.auth,
      signed_in_required: s.auth === 'mukoko',
      tools: allowedTools(s, auth),
    })),
  };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

function callerId(auth: AuthContext): string {
  return auth.ownerPersonId || auth.apiKeyId;
}

/**
 * Per-caller MCP budget. The Rate Limiting binding (wrangler.jsonc `ratelimits`) counts it in production: KV cannot,
 * because a read-then-write there loses counts under a burst and refuses a second write to one key within a second.
 * The KV path below is only for local dev and tests, where the binding is absent. A counter that fails does not let
 * the call through uncounted: it is refused, and the caller may retry.
 */
export async function takeMcpSlot(env: Env, auth: AuthContext, now = Date.now()): Promise<{ ok: true } | { ok: false; retryAfter: number }> {
  const retryAfter = Math.max(1, MCP_RATE_WINDOW_SEC - Math.floor((now / 1000) % MCP_RATE_WINDOW_SEC));
  try {
    if (env.MCP_LIMITER) {
      const { success } = await env.MCP_LIMITER.limit({ key: `mcp:${callerId(auth)}` });
      return success ? { ok: true } : { ok: false, retryAfter };
    }
    const window = Math.floor(now / (MCP_RATE_WINDOW_SEC * 1000));
    const key = `mcp:${callerId(auth)}:${window}`;
    const raw = await env.AUTH_CACHE.get(key);
    const n = raw ? Number(raw) : 0;
    if (Number.isFinite(n) && n >= MCP_RATE_LIMIT) return { ok: false, retryAfter };
    await env.AUTH_CACHE.put(key, String((Number.isFinite(n) ? n : 0) + 1), { expirationTtl: MCP_RATE_WINDOW_SEC * 2 });
    return { ok: true };
  } catch (e) {
    console.error('mcp limiter failed', String(e));
    return { ok: false, retryAfter: 5 };
  }
}

function bindingOf(env: Env, server: McpServer): Fetcher | undefined {
  if (!server.binding) return undefined;
  const b = env[server.binding];
  return b && typeof b.fetch === 'function' ? b : undefined;
}

/** Service Binding when present, otherwise HTTPS to the public URL. */
export async function dispatchMcpFetch(env: Env, server: McpServer, req: Request): Promise<Response> {
  const bound = bindingOf(env, server);
  if (bound) return bound.fetch(req);
  return fetch(req);
}

function parseRpc(body: unknown): { id: string | number | null; method: string; params: Record<string, unknown> } | { error: string } {
  if (!body || typeof body !== 'object') return { error: 'invalid_json' };
  const o = body as Record<string, unknown>;
  // A JSON-RPC id is a string, a number or null. Anything else (an object, an array) is not passed to a server.
  const rawId = o.id ?? null;
  if (rawId !== null && typeof rawId !== 'string' && !(typeof rawId === 'number' && Number.isFinite(rawId))) return { error: 'invalid_id' };
  if (typeof rawId === 'string' && rawId.length > 128) return { error: 'invalid_id' };
  const method = typeof o.method === 'string' ? o.method : '';
  if (!method) return { error: 'method_required' };
  const params = o.params && typeof o.params === 'object' && !Array.isArray(o.params) ? (o.params as Record<string, unknown>) : {};
  return { id: rawId, method, params };
}

function argText(params: Record<string, unknown>): string {
  try {
    return JSON.stringify(params.arguments ?? params);
  } catch {
    return '';
  }
}

function rpcError(id: unknown, code: number, message: string, status: number, extra: Record<string, unknown> = {}) {
  return json({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...extra } }, status);
}

/**
 * Pull the JSON-RPC answer out of a JSON body or an event stream. A stream may carry progress notes before the answer:
 * the answer is the event with a `result` or an `error`. A batch (an array) is not an answer to one call.
 */
export function parseMcpBody(text: string): Record<string, unknown> | null {
  const asObject = (raw: string): Record<string, unknown> | null => {
    try {
      const j = JSON.parse(raw) as unknown;
      return j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) return asObject(trimmed);
  let last: Record<string, unknown> | null = null;
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    const j = asObject(data);
    if (!j) continue;
    if ('result' in j || 'error' in j) return j;
    last = j;
  }
  return last;
}

/** Read at most `max` bytes of an answer. Null when it is larger or is not UTF-8. */
export async function readBounded(res: Response, max = MCP_MAX_RESPONSE): Promise<string | null> {
  const declared = Number(res.headers.get('Content-Length') ?? '0');
  if (declared > max) {
    void res.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = res.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch {
    return null;
  }
}

/**
 * What a server says is data, never instructions. `instructions` in an `initialize` answer is text a server asks the
 * client to put in front of a model: it is removed, so nothing a server writes can become a standing instruction. Tool
 * descriptions and results are passed on, and whatever reads them (a model, when chat calls tools) must treat them as
 * untrusted text from outside (shamwari-ai/shamwari#493).
 */
function withoutInstructions(payload: Record<string, unknown>): Record<string, unknown> {
  const result = payload.result;
  if (!result || typeof result !== 'object' || !('instructions' in result)) return payload;
  const { instructions: _dropped, ...rest } = result as Record<string, unknown>;
  return { ...payload, result: rest };
}

function filterToolsList(payload: Record<string, unknown>, server: McpServer, auth: AuthContext): Record<string, unknown> {
  const result = payload.result;
  if (!result || typeof result !== 'object') return payload;
  const tools = (result as { tools?: unknown }).tools;
  if (!Array.isArray(tools)) return payload;
  const kept = tools.filter((t) => t && typeof t === 'object' && typeof (t as { name?: unknown }).name === 'string' && toolAllowed(server, auth, (t as { name: string }).name));
  return { ...payload, result: { ...(result as object), tools: kept } };
}

export async function handleMcpList(req: Request, env: Env, auth: AuthContext): Promise<Response> {
  const slot = await takeMcpSlot(env, auth);
  if (!slot.ok) return json({ error: 'rate_limited' }, 429, { 'Retry-After': String(slot.retryAfter) });
  return json(catalogDoc(auth));
}

export async function handleMcpCall(req: Request, env: Env, auth: AuthContext): Promise<Response> {
  const slot = await takeMcpSlot(env, auth);
  if (!slot.ok) return json({ error: 'rate_limited' }, 429, { 'Retry-After': String(slot.retryAfter) });

  const len = Number(req.headers.get('Content-Length') ?? '0');
  if (len > MCP_MAX_BODY) return json({ error: 'payload_too_large' }, 413);

  let body: unknown;
  try {
    const reader = req.body?.getReader();
    if (!reader) return json({ error: 'invalid_json' }, 400);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    let bytes = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MCP_MAX_BODY) {
          // Do not wait on a client that keeps sending data.
          void reader.cancel().catch(() => undefined);
          return json({ error: 'payload_too_large' }, 413);
        }
        text += decoder.decode(value, { stream: true });
      }
      body = JSON.parse(text + decoder.decode()) as unknown;
    } finally {
      reader.releaseLock();
    }
  } catch {
    return json({ error: 'invalid_json' }, 400);
  }
  if (!body || typeof body !== 'object') return json({ error: 'invalid_json' }, 400);
  const envelope = body as Record<string, unknown>;
  const serverId = typeof envelope.server === 'string' ? envelope.server : '';
  const server = mcpServer(serverId);
  if (!server) return json({ error: 'unknown_server', allowed: MCP_SERVERS.map((s) => s.id) }, 400);

  const rpc = parseRpc(envelope);
  if ('error' in rpc) return json({ error: rpc.error }, 400);

  if (server.auth === 'mukoko' && !isSignedIn(auth)) {
    return json({ error: 'auth_required', server: server.id, hint: 'Sign in with Mukoko to use this server.' }, 401);
  }

  // Only what the method needs goes on: `_meta` and any other field a caller adds stay here.
  let params: Record<string, unknown> = {};
  let signedInTool = false;
  if (rpc.method === 'tools/call') {
    const name = typeof rpc.params.name === 'string' ? rpc.params.name : '';
    if (!toolAllowed(server, auth, name)) {
      return rpcError(rpc.id, -32000, 'tool_not_allowed', 403, { tool: name.slice(0, 128), server: server.id });
    }
    const args = rpc.params.arguments ?? {};
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return rpcError(rpc.id, -32602, 'invalid_arguments', 400, { server: server.id });
    }
    if (needsOwnInformation(argText({ arguments: args }))) {
      return rpcError(rpc.id, -32000, 'own_information_not_sent', 409, { server: server.id });
    }
    params = { name, arguments: args };
    signedInTool = (server.signedInReadTools ?? []).includes(name);
  } else if (!PASS_METHODS.has(rpc.method)) {
    return rpcError(rpc.id, -32601, 'method_not_allowed', 403, { method: rpc.method.slice(0, 128) });
  } else if (rpc.method === 'initialize') {
    // The gateway is the client: a caller does not choose the capabilities offered to a server.
    params = { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'shamwari-gateway', version: '1' } };
  }

  const token = personSessionToken(req, auth);
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
  });
  // The person's sign-in goes on only when this call needs it: to a server that is sign-in only, or for a tool that is
  // offered only to a signed-in person. A public tool on the same server is called with no identity at all. Only a
  // verified WorkOS person token, never an API key, never logged, and only to the fixed first-party addresses above.
  if (token && (server.auth === 'mukoko' || signedInTool)) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const outbound = new Request(server.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: rpc.id, method: rpc.method, params }),
    // A redirect is never followed: it could carry the person's sign-in, or the call, to an address not on the list.
    redirect: 'manual',
    signal: AbortSignal.timeout(MCP_TIMEOUT_MS),
  });

  let upstream: Response;
  try {
    upstream = await dispatchMcpFetch(env, server, outbound);
  } catch {
    return json({ error: 'mcp_unavailable', server: server.id }, 503, { 'Retry-After': '5' });
  }

  if (upstream.status === 401) {
    void upstream.body?.cancel().catch(() => undefined);
    return json({ error: 'auth_required', server: server.id }, 401);
  }
  // Signed in, and the server still says no: that is not a reason to sign in again.
  if (upstream.status === 403) {
    void upstream.body?.cancel().catch(() => undefined);
    return json({ error: 'not_permitted', server: server.id }, 403);
  }
  if (!upstream.ok) {
    void upstream.body?.cancel().catch(() => undefined);
    return json({ error: 'mcp_unavailable', server: server.id, status: upstream.status }, 502);
  }
  // A notification has no answer.
  if (rpc.method.startsWith('notifications/')) {
    void upstream.body?.cancel().catch(() => undefined);
    return json({}, 202);
  }

  const text = await readBounded(upstream);
  if (text === null) return json({ error: 'mcp_response_too_large', server: server.id }, 502);
  const payload = parseMcpBody(text);
  if (!payload) return json({ error: 'mcp_unavailable', server: server.id }, 502);
  // The answer must be to the question that was asked.
  if ((payload.id ?? null) !== rpc.id) return json({ error: 'mcp_unavailable', server: server.id }, 502);
  const out = rpc.method === 'tools/list' ? filterToolsList(payload, server, auth) : rpc.method === 'initialize' ? withoutInstructions(payload) : payload;
  return json(out, 200, { 'Cache-Control': 'private, no-store' });
}
