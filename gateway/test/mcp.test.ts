// `/v1/mcp` in the gateway: who the caller is, the size of what they sent, the rule that personal text never leaves
// for a plugin, and what happens when the plugins Worker is down. The servers, tools and rate limit are tested in
// shamwari-ai/plugins.
import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { handleMcpCall, handleMcpList, pluginCaller, type PluginCaller, type PluginResult } from '../src/mcp';
import type { AuthContext, Env } from '../src/types';

const AUTH: AuthContext = {
  apiKeyId: 'k1',
  ownerEntityId: 'e1',
  ownerPersonId: null,
  keyType: 'standard',
  tier: 'community',
  monthlyTokenCap: 100_000,
};
const PERSON: AuthContext = { ...AUTH, apiKeyId: 'workos:p1', ownerPersonId: 'p1', keyType: 'workos' };
const KEY = 'sk_shamwari_test_0123456789abcdef';
const JWT = 'header.payload.sig';
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;

function plugins(answer: PluginResult | (() => Promise<PluginResult>) = { status: 200, body: { ok: true } }) {
  const seen: { method: 'list' | 'call'; caller: PluginCaller; envelope?: unknown }[] = [];
  const give = async () => (typeof answer === 'function' ? answer() : answer);
  return {
    seen,
    PLUGINS: {
      list: async (caller: PluginCaller) => (seen.push({ method: 'list', caller }), give()),
      call: async (caller: PluginCaller, envelope: unknown) => (seen.push({ method: 'call', caller, envelope }), give()),
    },
  };
}

function makeEnv(over: Record<string, unknown> = {}): Env {
  return {
    AUTH_CACHE: { get: async (k: string) => (k.startsWith('auth:') ? AUTH : null), put: async () => undefined },
    AUTH_CACHE_TTL: '60',
    CORE_URL: 'https://core.example',
    SHAMWARI_CORE_TOKEN: 't',
    ...over,
  } as unknown as Env;
}

const post = (body: unknown, token = KEY, raw?: string) =>
  new Request('https://gw.example/v1/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: raw ?? JSON.stringify(body),
  });

describe('who the caller is', () => {
  it('passes a signed-in person with their own token, and a key holder with no token at all', () => {
    expect(pluginCaller(post({}, JWT), PERSON)).toEqual({ id: 'p1', signedIn: true, token: JWT });
    expect(pluginCaller(post({}), AUTH)).toEqual({ id: 'k1', signedIn: false });
  });

  it('gives the plugins Worker the caller and only the four fields of a call', async () => {
    const p = plugins();
    const res = await handleMcpCall(
      post({ server: 'kweli', id: 7, method: 'tools/call', params: { name: 'kweli_search_places', arguments: { query: 'Harare' } }, extra: 'x', caller: { id: 'someone-else', signedIn: true } }),
      makeEnv(p),
      AUTH,
    );
    expect(res.status).toBe(200);
    expect(p.seen).toEqual([
      { method: 'call', caller: { id: 'k1', signedIn: false }, envelope: { server: 'kweli', id: 7, method: 'tools/call', params: { name: 'kweli_search_places', arguments: { query: 'Harare' } } } },
    ]);
  });
});

describe('what stays in the gateway', () => {
  it('limits the actual body size without trusting Content-Length', async () => {
    const p = plugins();
    const res = await handleMcpCall(post({ server: 'kweli', method: 'tools/call', params: { name: 'kweli_search_places', arguments: { query: 'é'.repeat(20_000) } } }), makeEnv(p), AUTH);
    expect(res.status).toBe(413);
    expect(p.seen).toEqual([]);
  });

  it('refuses a body that is not one JSON object', async () => {
    const p = plugins();
    expect((await handleMcpCall(post(null, KEY, 'not json'), makeEnv(p), AUTH)).status).toBe(400);
    expect((await handleMcpCall(post([{ server: 'kweli' }]), makeEnv(p), AUTH)).status).toBe(400);
    expect(p.seen).toEqual([]);
  });

  it("refuses tool arguments that look like the person's own information, before the plugins Worker is called", async () => {
    const p = plugins();
    const res = await handleMcpCall(post({ server: 'kweli', id: 3, method: 'tools/call', params: { name: 'kweli_search_places', arguments: { query: 'my payslip' } } }), makeEnv(p), AUTH);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ id: 3, error: { message: 'own_information_not_sent' } });
    expect(p.seen).toEqual([]);
  });

  it('checks every parameter, not only the arguments', async () => {
    const p = plugins();
    const res = await handleMcpCall(post({ server: 'kweli', id: 3, method: 'tools/call', params: { name: 'kweli_search_places', arguments: {}, _meta: { note: 'my payslip' } } }), makeEnv(p), AUTH);
    expect(res.status).toBe(409);
    expect(p.seen).toEqual([]);
  });
});

describe('what comes back', () => {
  it("passes on the plugins Worker's status, body and wait, and marks the answer private", async () => {
    const limited = await handleMcpList(post({}), makeEnv(plugins({ status: 429, body: { error: 'rate_limited' }, retryAfter: 17 })), AUTH);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('17');
    expect(await limited.json()).toEqual({ error: 'rate_limited' });
    // One MCP server being down is that server's problem, said as such: not "plugins are down".
    const serverDown = await handleMcpCall(post({ server: 'news', id: 1, method: 'tools/list' }), makeEnv(plugins({ status: 502, body: { error: 'mcp_unavailable', server: 'news' } })), AUTH);
    expect(serverDown.status).toBe(502);
    expect(await serverDown.json()).toEqual({ error: 'mcp_unavailable', server: 'news' });
    expect(serverDown.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('answers 503 for plugins alone when the plugins Worker is missing, throws, or answers nonsense', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const down = { error: 'module_unavailable', module: 'plugins', retry: true };
    const missing = await handleMcpList(post({}), makeEnv(), AUTH);
    expect(missing.status).toBe(503);
    expect(missing.headers.get('Retry-After')).toBe('5');
    expect(await missing.json()).toEqual(down);
    const throws = await handleMcpCall(post({ server: 'kweli', id: 1, method: 'tools/list' }), makeEnv(plugins(() => Promise.reject(new Error('boom')))), AUTH);
    expect(throws.status).toBe(503);
    expect(await throws.json()).toEqual(down);
    const nonsense = await handleMcpList(post({}), makeEnv(plugins({ status: 0, body: null })), AUTH);
    expect(nonsense.status).toBe(503);
    vi.restoreAllMocks();
  });
});

describe('worker routes', () => {
  it('lists the catalog for an authenticated caller, through the plugins Worker', async () => {
    const p = plugins({ status: 200, body: { servers: [{ id: 'kweli' }] } });
    const res = await worker.fetch(new Request('https://gw.example/v1/mcp', { headers: { Authorization: `Bearer ${KEY}` } }), makeEnv(p), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ servers: [{ id: 'kweli' }] });
    expect(p.seen[0]?.method).toBe('list');
  });

  it('is 401 without a key, and the plugins Worker is not asked', async () => {
    const p = plugins();
    const res = await worker.fetch(new Request('https://gw.example/v1/mcp'), makeEnv(p), ctx);
    expect(res.status).toBe(401);
    expect(p.seen).toEqual([]);
  });
});
