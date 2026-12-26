// infer() reports which model served the request, and provenance is
// resolved from that rather than from the tier that was asked for.
//
// The defect this pins: an AI Gateway dynamic route can substitute the
// model without a deploy. Before this, a route failing over from Kimi to a
// restricted model produced conversation rows stamped `open_weight` and
// flagged trainingEligible — rule 2 broken by a dashboard edit.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { infer, inferStream, buildMetadata, AIG_METADATA_MAX_ENTRIES } from '../src/gateway';
import type { RequestMetadata } from '../src/gateway';
import { targets } from '../src/router';
import type { Env, Message } from '../src/types';

const messages: Message[] = [{ role: 'user', content: 'What is the VAT rate?' }];

const meta: RequestMetadata = {
  tier: 'standard',
  scope: 'platform',
  ownerEntityId: 'e-1',
  surface: 'shamwari.ai',
  requestId: 'r-1',
};

function fakeEnv() {
  const run = vi.fn(async () => ({ response: 'fallback answer' }));
  return {
    AI: { run },
    CF_ACCOUNT_ID: 'acct',
    CF_GATEWAY_ID: 'gw',
    CF_ROUTE_NAME: 'shamwari',
    CF_AIG_TOKEN: { get: async () => 'aig' },
    ECONOMY_MODEL: '@cf/zai-org/glm-5.3-flash',
    STANDARD_MODEL: '@cf/zai-org/glm-5.3',
  } as unknown as Env;
}

const body = JSON.stringify({
  choices: [{ message: { content: 'hello' } }],
  usage: { prompt_tokens: 10, completion_tokens: 5 },
});

/** Gateway responds 200 with the given extra headers. */
function stubGateway(headers: Record<string, string> = {}) {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as Record<string, string> });
    return new Response(body, { headers: { 'Content-Type': 'application/json', ...headers } });
  });
  return seen;
}

beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

describe('AI Gateway custom metadata', () => {
  it('sends at most the five entries AI Gateway will actually keep', () => {
    // Cloudflare silently ignores entries beyond five. A sixth would not
    // error; it would just stop reaching the route that branches on it.
    expect(Object.keys(buildMetadata(meta)).length).toBeLessThanOrEqual(
      AIG_METADATA_MAX_ENTRIES,
    );
  });

  it('uses only scalar values — objects are not supported as metadata', () => {
    for (const v of Object.values(buildMetadata(meta))) {
      expect(['string', 'number', 'boolean']).toContain(typeof v);
    }
  });

  it('sends no cf.* keys, which Cloudflare reserves and strips', () => {
    for (const k of Object.keys(buildMetadata(meta))) {
      expect(k.startsWith('cf.')).toBe(false);
    }
  });

  it('carries the tier and owner so a route can branch and meter per tenant', () => {
    const m = buildMetadata(meta);
    expect(m.tier).toBe('standard');
    expect(m.owner_entity_id).toBe('e-1');
    expect(m.scope).toBe('platform');
  });

  it('never puts message content in metadata — it lands in Cloudflare logs', () => {
    const m = buildMetadata({ ...meta, ownerEntityId: 'e-1' });
    for (const v of Object.values(m)) {
      expect(v).not.toContain('VAT');
    }
  });

  it('attaches the metadata header on the gateway request', async () => {
    const seen = stubGateway();
    const env = fakeEnv();
    await infer(env, targets(env).standard, messages, meta);
    const sent = seen[0]?.headers['cf-aig-metadata'];
    expect(sent).toBeDefined();
    expect(JSON.parse(String(sent)).request_id).toBe('r-1');
  });
});

describe('provenance follows the model that actually served', () => {
  it('uses the requested model when the gateway names no substitute', async () => {
    stubGateway();
    const env = fakeEnv();
    const r = await infer(env, targets(env).standard, messages, meta);
    expect(r.provider).toBe('workers-ai');
    expect(r.model).toBe('@cf/zai-org/glm-5.3');
    expect(r.substituted).toBe(false);
    expect(r.licenseClass).toBe('open_weight');
  });

  it('reads cf-aig-model and cf-aig-provider when a dynamic route substitutes', async () => {
    stubGateway({ 'cf-aig-provider': 'workers-ai', 'cf-aig-model': '@cf/zai-org/glm-5.3-flash' });
    const env = fakeEnv();
    const r = await infer(env, targets(env).standard, messages, meta);
    expect(r.provider).toBe('workers-ai');
    expect(r.model).toBe('@cf/zai-org/glm-5.3-flash');
    expect(r.requestedModel).toBe('@cf/zai-org/glm-5.3');
    expect(r.substituted).toBe(true);
    expect(r.licenseClass).toBe('open_weight');
  });

  it('stamps open_weight when the route serves GLM-5.3 from Workers AI', async () => {
    stubGateway({ 'cf-aig-provider': 'workers-ai', 'cf-aig-model': '@cf/zai-org/glm-5.3' });
    const env = fakeEnv();
    const r = await infer(env, targets(env).standard, messages, meta);
    expect(r.provider).toBe('workers-ai');
    expect(r.model).toBe('@cf/zai-org/glm-5.3');
    // The standard tier asks for exactly this pair, so nothing was swapped.
    expect(r.substituted).toBe(false);
    expect(r.licenseClass).toBe('open_weight');
  });

  it('stamps restricted when a route substitutes a restricted model', async () => {
    // THE ASSERTION THAT WOULD HAVE CAUGHT THE DEFECT. The Worker asked for
    // an open-weight tier; the route answered with Claude. Nothing in the
    // Worker changed, and nothing was deployed.
    stubGateway({ 'cf-aig-provider': 'anthropic', 'cf-aig-model': 'claude-opus-5' });
    const env = fakeEnv();
    const r = await infer(env, targets(env).standard, messages, meta);
    expect(r.licenseClass).toBe('restricted');
    expect(r.substituted).toBe(true);
  });

  it('reports the real fallback model id, not the string "fallback"', async () => {
    // Both providers unreachable. usageEvents must still say which model
    // answered, and the allowlist needs something real to key on.
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 503 }));
    const env = fakeEnv();
    const r = await infer(env, targets(env).standard, messages, meta);
    expect(r.path).toBe('workers-ai');
    expect(r.provider).toBe('workers-ai');
    expect(r.model).toBe('@cf/zai-org/glm-5.3');
    expect(r.model).not.toBe('fallback');
    expect(r.licenseClass).toBe('open_weight');
    expect(r.substituted).toBe(true);
  });

  it('degrades gateway -> workers-ai when the route fails', async () => {
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 500 }));
    const env = fakeEnv();
    const r = await infer(env, targets(env).standard, messages, meta);
    expect(r.path).toBe('workers-ai');
    expect(r.substituted).toBe(true);
    expect(r.licenseClass).toBe('open_weight');
  });

  it('degrades to workers-ai when the gateway token cannot be read', async () => {
    const seen = stubGateway();
    const env = { ...fakeEnv(), CF_AIG_TOKEN: { get: async () => { throw new Error('store down'); } } } as unknown as Env;
    const r = await infer(env, targets(env).standard, messages, meta);
    expect(r.path).toBe('workers-ai');
    expect(seen).toHaveLength(0);
  });

  it('calls the dynamic route and sends no provider key', async () => {
    const seen = stubGateway();
    const env = fakeEnv();
    await infer(env, targets(env).standard, messages, meta);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toContain('/acct/gw/compat/chat/completions');
    expect(seen[0]?.headers['cf-aig-authorization']).toBe('Bearer aig');
    // No third-party provider: Authorization would carry a provider key.
    expect(seen[0]?.headers.Authorization).toBeUndefined();
  });

  it('collects AI Gateway metadata logs and never stores payloads', async () => {
    const seen = stubGateway();
    const env = fakeEnv();
    await infer(env, targets(env).standard, messages, meta);
    expect(seen[0]?.headers['cf-aig-collect-log']).toBe('true');
    expect(seen[0]?.headers['cf-aig-collect-log-payload']).toBe('false');
  });

  it('sends the same payload-off log headers on a streaming gateway call', async () => {
    const seen: Record<string, string>[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const env = fakeEnv();
    await inferStream(env, targets(env).standard, messages, meta);
    expect(seen[0]?.['cf-aig-collect-log']).toBe('true');
    expect(seen[0]?.['cf-aig-collect-log-payload']).toBe('false');
  });

  it('names the route as dynamic/<CF_ROUTE_NAME> in the request body', async () => {
    let sent = '';
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent = String(init.body);
      return new Response(body, { headers: { 'Content-Type': 'application/json' } });
    });
    const env = fakeEnv();
    await infer(env, targets(env).economy, messages, meta);
    expect((JSON.parse(sent) as { model: string }).model).toBe('dynamic/shamwari');
  });
});
