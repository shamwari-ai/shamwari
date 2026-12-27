// First-party MCP dispatch: Service Binding vs HTTPS, read-only allowlists,
// Mukoko OAuth forwarding, per-user rate limits, and the rule that personal
// text never leaves for an MCP server.
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import {
  MCP_RATE_LIMIT,
  MCP_SERVERS,
  allowedTools,
  catalogDoc,
  dispatchMcpFetch,
  handleMcpCall,
  mcpServer,
  parseMcpBody,
  takeMcpSlot,
  toolAllowed,
} from '../src/mcp';
import type { AuthContext, Env } from '../src/types';

const AUTH: AuthContext = {
  apiKeyId: 'k1',
  ownerEntityId: 'e1',
  ownerPersonId: null,
  keyType: 'standard',
  tier: 'community',
  monthlyTokenCap: 100_000,
};

const PERSON: AuthContext = {
  ...AUTH,
  apiKeyId: 'workos:p1',
  ownerPersonId: 'p1',
  keyType: 'workos',
};

const KEY = 'sk_shamwari_test_0123456789abcdef';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;

function kv() {
  const store = new Map<string, string>();
  return {
    store,
    AUTH_CACHE: {
      get: async (k: string) => {
        if (k.startsWith('auth:')) return AUTH;
        const v = store.get(k);
        return v === undefined ? null : v;
      },
      put: async (k: string, v: string) => void store.set(k, v),
    },
  };
}

function makeEnv(over: Partial<Record<keyof Env, unknown>> = {}): Env {
  const { AUTH_CACHE } = kv();
  return {
    AUTH_CACHE,
    AUTH_CACHE_TTL: '60',
    CORE_URL: 'https://core.example',
    SHAMWARI_CORE_TOKEN: 't',
    ...over,
  } as unknown as Env;
}

afterEach(() => vi.unstubAllGlobals());

describe('catalog', () => {
  it('lists the seven official servers', () => {
    expect(MCP_SERVERS.map((s) => s.id)).toEqual(['kweli', 'news', 'weather', 'events', 'mzizi', 'docs', 'github']);
    expect(mcpServer('kweli')?.url).toBe('https://kweli.mukoko.com/mcp');
    expect(mcpServer('docs')?.url).toBe('https://docs.shamwari.ai/mcp');
    expect(mcpServer('github')?.auth).toBe('mukoko');
    expect(mcpServer('events')?.auth).toBe('mukoko');
  });

  it('hides write tools from a public session and Events/GitHub until sign-in', () => {
    const kweli = mcpServer('kweli')!;
    expect(toolAllowed(kweli, AUTH, 'kweli_search_places')).toBe(true);
    expect(toolAllowed(kweli, AUTH, 'kweli_seed_region')).toBe(false);
    expect(toolAllowed(kweli, AUTH, 'kweli_request_place')).toBe(false);
    const news = mcpServer('news')!;
    expect(toolAllowed(news, AUTH, 'news_get_briefing')).toBe(true);
    expect(toolAllowed(news, AUTH, 'news_trigger_enrichment')).toBe(false);
    expect(toolAllowed(news, AUTH, 'news_drain_enrichment_backlog')).toBe(false);
    expect(toolAllowed(mcpServer('mzizi')!, AUTH, 'mzizi_search')).toBe(true);
    expect(toolAllowed(mcpServer('mzizi')!, AUTH, 'mzizi_execute')).toBe(false);
    expect(toolAllowed(mcpServer('docs')!, AUTH, 'search_shamwari')).toBe(true);
    expect(toolAllowed(mcpServer('docs')!, AUTH, 'submit_feedback')).toBe(false);
    expect(allowedTools(mcpServer('events')!, AUTH)).toEqual([]);
    expect(toolAllowed(mcpServer('github')!, PERSON, 'shamwari_list_issues')).toBe(true);
    expect(toolAllowed(mcpServer('github')!, PERSON, 'shamwari_create_issue')).toBe(false);
    expect(toolAllowed(mcpServer('github')!, PERSON, 'shamwari_get_pull_request')).toBe(true);
    expect(toolAllowed(mcpServer('github')!, PERSON, 'shamwari_create_pull_request')).toBe(false);
    expect(toolAllowed(mcpServer('github')!, PERSON, 'unlisted_tool')).toBe(false);
    expect(toolAllowed(mcpServer('events')!, PERSON, 'unlisted_tool')).toBe(false);
    expect(catalogDoc(AUTH).servers.find((s) => s.id === 'events')?.tools).toEqual([]);
  });
});

describe('dispatch', () => {
  it('uses the Service Binding when it is present', async () => {
    const seen: string[] = [];
    const env = makeEnv({
      KWELI_MCP: {
        fetch: async (req: Request) => {
          seen.push(req.url);
          return new Response('bound');
        },
      },
    });
    const res = await dispatchMcpFetch(env, mcpServer('kweli')!, new Request('https://kweli.mukoko.com/mcp', { method: 'POST' }));
    expect(await res.text()).toBe('bound');
    expect(seen).toEqual(['https://kweli.mukoko.com/mcp']);
  });

  it('falls back to HTTPS when the binding is absent', async () => {
    const fetchMock = vi.fn(async () => new Response('https'));
    vi.stubGlobal('fetch', fetchMock);
    const res = await dispatchMcpFetch(makeEnv(), mcpServer('weather')!, new Request('https://weather.mukoko.com/mcp', { method: 'POST' }));
    expect(await res.text()).toBe('https');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe('handleMcpCall', () => {
  const call = (env: Env, auth: AuthContext, body: unknown, token = KEY) =>
    handleMcpCall(
      new Request('https://gw.example/v1/mcp', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
      auth,
    );

  it('limits the actual body size without trusting Content-Length', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await call(makeEnv(), AUTH, {
      server: 'kweli',
      method: 'tools/call',
      params: { name: 'kweli_search_places', arguments: { query: 'é'.repeat(20_000) } },
    });
    expect(res.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a write tool without calling upstream', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await call(makeEnv(), AUTH, { server: 'news', method: 'tools/call', params: { name: 'news_trigger_enrichment', arguments: {} } });
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses Events without a signed-in person', async () => {
    const res = await call(makeEnv(), AUTH, { server: 'events', method: 'tools/list', params: {} });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: 'auth_required', server: 'events' });
  });

  it('forwards the Mukoko token for a signed-in Events call', async () => {
    const seen: Headers[] = [];
    const env = makeEnv({
      EVENTS_MCP: {
        fetch: async (req: Request) => {
          seen.push(req.headers);
          return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
        },
      },
    });
    const jwt = 'header.payload.sig';
    const res = await call(env, PERSON, { server: 'events', id: 1, method: 'tools/list', params: {} }, jwt);
    expect(res.status).toBe(200);
    expect(seen[0]?.get('Authorization')).toBe(`Bearer ${jwt}`);
  });

  it('does not forward an API key to a public server', async () => {
    const seen: Headers[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) => {
        seen.push(req.headers);
        return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'kweli_search_places' }, { name: 'kweli_seed_region' }] } });
      }),
    );
    const res = await call(makeEnv(), AUTH, { server: 'kweli', id: 1, method: 'tools/list', params: {} });
    expect(res.status).toBe(200);
    expect(seen[0]?.get('Authorization')).toBeNull();
    const body = (await res.json()) as { result: { tools: { name: string }[] } };
    expect(body.result.tools.map((t) => t.name)).toEqual(['kweli_search_places']);
  });

  it('refuses tool arguments that look like the person\'s own information', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await call(makeEnv(), AUTH, {
      server: 'kweli',
      method: 'tools/call',
      params: { name: 'kweli_search_places', arguments: { query: 'my payslip' } },
    });
    expect(res.status).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('rate limit', () => {
  it('allows MCP_RATE_LIMIT calls then 429s', async () => {
    const env = makeEnv();
    for (let i = 0; i < MCP_RATE_LIMIT; i++) expect((await takeMcpSlot(env, AUTH)).ok).toBe(true);
    const last = await takeMcpSlot(env, AUTH);
    expect(last.ok).toBe(false);
  });
});

describe('worker routes', () => {
  it('lists the catalog for an authenticated caller', async () => {
    const res = await worker.fetch(new Request('https://gw.example/v1/mcp', { headers: { Authorization: `Bearer ${KEY}` } }), makeEnv(), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { servers: { id: string }[] };
    expect(body.servers.map((s) => s.id)).toContain('kweli');
  });

  it('is 401 without a key', async () => {
    const res = await worker.fetch(new Request('https://gw.example/v1/mcp'), makeEnv(), ctx);
    expect(res.status).toBe(401);
  });
});

describe('parseMcpBody', () => {
  it('reads JSON and one SSE event', () => {
    expect(parseMcpBody('{"ok":true}')).toEqual({ ok: true });
    expect(parseMcpBody('event: message\ndata: {"ok":true}\n')).toEqual({ ok: true });
  });
});
