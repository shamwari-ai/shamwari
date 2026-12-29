/**
 * Plugins: the official MCP servers, and the only path from Shamwari to them (shamwari-ai/shamwari#436).
 *
 * A Cloudflare Service Binding when one is present, HTTPS to the fixed public address when it is not. The servers
 * and their read-only tools are a fixed list. Events needs a signed-in person, whose Mukoko token is passed on and
 * never stored or logged.
 *
 * The gateway decides who the caller is and passes that in: nothing here reads a header to find out. The gateway
 * also checks, before it calls, that tool arguments do not hold the person's own information (AGENTS.md rule 1).
 */
import type { Caller, Env } from './types';

export const MCP_RATE_WINDOW_SEC = 60;
export const MCP_TIMEOUT_MS = 8_000;
export const MCP_PROTOCOL_VERSION = '2025-03-26';
/** The most an MCP server may answer with. A larger answer is dropped, not cut, so no half-read JSON is passed on. */
export const MCP_MAX_RESPONSE = 262_144;

export type McpAuth = 'public' | 'mukoko';
export type McpBinding =
  | 'KWELI_MCP'
  | 'NEWS_MCP'
  | 'EVENTS_MCP'
  | 'MZIZI_MCP';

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
 * mukoko-events-mcp, mzizi-mcp. Docs is Mintlify.
 * Shamwari GitHub (shamwari-github-mcp) is not here, on purpose: its tools act
 * with the GitHub App's own access and do not check what the caller may see,
 * so any signed-in person could read what the App can. It is for Nyuchi staff
 * and stays out until it checks the caller itself (review, 2026-12-28).
 * Weather is not here: weather.mukoko.com/mcp answers with a web page, not MCP
 * (checked 2026-12-28), and no weather MCP server exists. Every public server
 * below was asked for its tools on that day and each listed name exists.
 */
export const MCP_SERVERS: readonly McpServer[] = [
  {
    id: 'kweli',
    name: 'Mukoko Kweli',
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
    id: 'events',
    name: 'Mukoko Events',
    summary: 'Events discovery.',
    url: 'https://events.mukoko.com/mcp',
    auth: 'mukoko',
    binding: 'EVENTS_MCP',
    readTools: [],
    // Names as mukoko-events-mcp publishes them (its src/mcp/tools.ts, read 2026-12-28 by the thread that works on
    // that service; the server answers 401 without a person, so they could not be listed from outside). Discovery only:
    // a person's own registrations and an organiser's analytics are left off until chat has a reason to read them.
    signedInReadTools: [
      'search_events',
      'get_event',
      'events_near_me',
      'events_matching_interests',
    ],
  },
  {
    id: 'mzizi',
    name: 'Mzizi',
    summary: 'The Mzizi design system: search, and seven skills that answer in chat.',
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
];

const BY_ID = new Map(MCP_SERVERS.map((s) => [s.id, s]));

const WRITE_TOOL =
  /(^|_)(seed|create|update|delete|write|admin|trigger|drain|enrich|submit|feedback|execute|request_place|comment|merge|approve|push|publish|invite|report)(_|$)/i;

const PASS_METHODS = new Set(['initialize', 'notifications/initialized', 'ping', 'tools/list']);

export function mcpServer(id: string): McpServer | undefined {
  return BY_ID.get(id);
}

/** Tools this caller may invoke. Writes never appear. */
export function allowedTools(server: McpServer, caller: Caller): readonly string[] {
  const signed = caller.signedIn;
  if (server.auth === 'mukoko' && !signed) return [];
  const extra = signed ? (server.signedInReadTools ?? []) : [];
  return [...server.readTools, ...extra];
}

export function toolAllowed(server: McpServer, caller: Caller, name: string): boolean {
  if (!name || WRITE_TOOL.test(name)) return false;
  // Authentication is not authorisation. Unknown tools fail closed on every server.
  return allowedTools(server, caller).includes(name);
}

export function catalogDoc(caller: Caller) {
  return {
    servers: MCP_SERVERS.map((s) => ({
      id: s.id,
      name: s.name,
      summary: s.summary,
      url: s.url,
      auth: s.auth,
      signed_in_required: s.auth === 'mukoko',
      tools: allowedTools(s, caller),
    })),
  };
}

/** What the gateway turns into its HTTP answer. Plain data, so it crosses the service binding as it is. */
export interface PluginResult {
  status: number;
  body: unknown;
  retryAfter?: number;
}

const out = (body: unknown, status = 200, retryAfter?: number): PluginResult => (retryAfter ? { status, body, retryAfter } : { status, body });

/**
 * Per-caller budget, counted by the Rate Limiting binding (wrangler.jsonc `ratelimits`). A counter that is missing or
 * fails does not let the call through uncounted: it is refused, and the caller may retry.
 */
export async function takeSlot(env: Env, caller: Caller, now = Date.now()): Promise<{ ok: true } | { ok: false; retryAfter: number }> {
  const retryAfter = Math.max(1, MCP_RATE_WINDOW_SEC - Math.floor((now / 1000) % MCP_RATE_WINDOW_SEC));
  try {
    const { success } = await env.MCP_LIMITER.limit({ key: `mcp:${caller.id}` });
    return success ? { ok: true } : { ok: false, retryAfter };
  } catch {
    console.error('plugins limiter failed');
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

function rpcError(id: unknown, code: number, message: string, status: number, extra: Record<string, unknown> = {}): PluginResult {
  return out({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...extra } }, status);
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

function filterToolsList(payload: Record<string, unknown>, server: McpServer, caller: Caller): Record<string, unknown> {
  const result = payload.result;
  if (!result || typeof result !== 'object') return payload;
  const tools = (result as { tools?: unknown }).tools;
  if (!Array.isArray(tools)) return payload;
  const kept = tools.filter((t) => t && typeof t === 'object' && typeof (t as { name?: unknown }).name === 'string' && toolAllowed(server, caller, (t as { name: string }).name));
  return { ...payload, result: { ...(result as object), tools: kept } };
}

export async function listPlugins(env: Env, caller: Caller): Promise<PluginResult> {
  const slot = await takeSlot(env, caller);
  if (!slot.ok) return out({ error: 'rate_limited' }, 429, slot.retryAfter);
  return out(catalogDoc(caller));
}

/** One JSON-RPC call to one server. `envelope` is the caller's parsed body: `{ server, id, method, params }`. */
export async function callPlugin(env: Env, caller: Caller, envelope: unknown): Promise<PluginResult> {
  const slot = await takeSlot(env, caller);
  if (!slot.ok) return out({ error: 'rate_limited' }, 429, slot.retryAfter);
  return callServer(env, caller, envelope);
}

/**
 * The call itself, with every check except the caller's budget. `callPlugin` counts first; a lookup for chat
 * (lookup.ts) is counted by chat's own limits and comes straight here.
 */
export async function callServer(env: Env, caller: Caller, envelope: unknown, timeoutMs = MCP_TIMEOUT_MS): Promise<PluginResult> {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return out({ error: 'invalid_json' }, 400);
  const serverId = typeof (envelope as { server?: unknown }).server === 'string' ? (envelope as { server: string }).server : '';
  const server = mcpServer(serverId);
  if (!server) return out({ error: 'unknown_server', allowed: MCP_SERVERS.map((s) => s.id) }, 400);

  const rpc = parseRpc(envelope);
  if ('error' in rpc) return out({ error: rpc.error }, 400);

  if (server.auth === 'mukoko' && !caller.signedIn) {
    return out({ error: 'auth_required', server: server.id, hint: 'Sign in with Mukoko to use this server.' }, 401);
  }

  // Only what the method needs goes on: `_meta` and any other field a caller adds stay here.
  let params: Record<string, unknown> = {};
  let signedInTool = false;
  if (rpc.method === 'tools/call') {
    const name = typeof rpc.params.name === 'string' ? rpc.params.name : '';
    if (!toolAllowed(server, caller, name)) {
      return rpcError(rpc.id, -32000, 'tool_not_allowed', 403, { tool: name.slice(0, 128), server: server.id });
    }
    const args = rpc.params.arguments ?? {};
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return rpcError(rpc.id, -32602, 'invalid_arguments', 400, { server: server.id });
    }
    params = { name, arguments: args };
    signedInTool = (server.signedInReadTools ?? []).includes(name);
  } else if (!PASS_METHODS.has(rpc.method)) {
    return rpcError(rpc.id, -32601, 'method_not_allowed', 403, { method: rpc.method.slice(0, 128) });
  } else if (rpc.method === 'initialize') {
    // Shamwari is the client: a caller does not choose the capabilities offered to a server.
    params = { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'shamwari', version: '1' } };
  }

  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
  });
  // The person's sign-in goes on only when this call needs it: to a server that is sign-in only, or for a tool that is
  // offered only to a signed-in person. A public tool on the same server is called with no identity at all. It is the
  // person's own token, never an API key, never logged, and it goes only to the fixed first-party addresses above.
  if (caller.signedIn && caller.token && (server.auth === 'mukoko' || signedInTool)) {
    headers.set('Authorization', `Bearer ${caller.token}`);
  }

  const outbound = new Request(server.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: rpc.id, method: rpc.method, params }),
    // A redirect is never followed: it could carry the person's sign-in, or the call, to an address not on the list.
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });

  let upstream: Response;
  try {
    upstream = await dispatchMcpFetch(env, server, outbound);
  } catch {
    return out({ error: 'mcp_unavailable', server: server.id }, 503, 5);
  }

  if (upstream.status === 401) {
    void upstream.body?.cancel().catch(() => undefined);
    return out({ error: 'auth_required', server: server.id }, 401);
  }
  // Signed in, and the server still says no: that is not a reason to sign in again.
  if (upstream.status === 403) {
    void upstream.body?.cancel().catch(() => undefined);
    return out({ error: 'not_permitted', server: server.id }, 403);
  }
  if (!upstream.ok) {
    void upstream.body?.cancel().catch(() => undefined);
    return out({ error: 'mcp_unavailable', server: server.id, status: upstream.status }, 502);
  }
  // A notification has no answer.
  if (rpc.method.startsWith('notifications/')) {
    void upstream.body?.cancel().catch(() => undefined);
    return out({}, 202);
  }

  const text = await readBounded(upstream);
  if (text === null) return out({ error: 'mcp_response_too_large', server: server.id }, 502);
  const payload = parseMcpBody(text);
  if (!payload) return out({ error: 'mcp_unavailable', server: server.id }, 502);
  // The answer must be to the question that was asked.
  if ((payload.id ?? null) !== rpc.id) return out({ error: 'mcp_unavailable', server: server.id }, 502);
  return out(rpc.method === 'tools/list' ? filterToolsList(payload, server, caller) : rpc.method === 'initialize' ? withoutInstructions(payload) : payload);
}
