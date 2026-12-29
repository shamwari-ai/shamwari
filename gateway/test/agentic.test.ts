// Factory / agentic path (#429): tools, tool_choice, stream and a caller
// system prompt are honoured only for an authorised factory channel or an
// API key with factory:run / agents:build. The public chat path stays closed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import {
  agenticAllowed,
  parseTools,
  requestWantsTools,
} from '../src/agentic';
import type { Env, GroundChunk, SinkMessage } from '../src/types';

const CHUNK: GroundChunk = {
  content: 'Every person has the right to life.',
  heading: 'Section 48',
  title: 'Constitution of Zimbabwe',
  authority: 'Parliament of Zimbabwe',
  resource_type: 'legislation',
  source_url: 'https://example.invalid/constitution',
  effective_from: '2013-05-22',
  scope: 'platform',
};

const AUTH = {
  apiKeyId: 'k1',
  ownerEntityId: 'e1',
  ownerPersonId: null,
  keyType: 'standard',
  tier: 'community',
  monthlyTokenCap: 100_000,
};

const Q = 'Add a README to this repository.';
const TOOLS = [
  {
    type: 'function',
    function: { name: 'write_file', description: 'Write a file', parameters: { type: 'object' } },
  },
];
const TOOL_CALL = {
  id: 'call_1',
  type: 'function',
  function: { name: 'write_file', arguments: '{"path":"README.md"}' },
};

function sseToolStream(): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            choices: [{ delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'write_file', arguments: '' } }] }, finish_reason: null }],
          })}\n\n`,
        ),
      );
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":"README.md"}' } }] }, finish_reason: null }],
          })}\n\n`,
        ),
      );
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            choices: [{ delta: {}, finish_reason: 'tool_calls' }],
            usage: { prompt_tokens: 8, completion_tokens: 6 },
          })}\n\n`,
        ),
      );
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
}

function setup(opts: { auth?: Record<string, unknown>; sse?: boolean; toolJson?: boolean } = {}) {
  const store = new Map<string, string>();
  const sent: Record<string, unknown>[] = [];
  const sink: SinkMessage[] = [];
  const auth = { ...AUTH, ...opts.auth };
  const env = {
    AI: {
      run: vi.fn(async (_m: string, input: { stream?: boolean }) => {
        if (input?.stream) return sseToolStream();
        return { data: [Array.from({ length: 1024 }, () => 0.1)], response: 'fallback' };
      }),
    },
    AUTH_CACHE: {
      get: async (k: string) => (k.startsWith('auth:') ? auth : JSON.parse(store.get(k) ?? 'null')),
      put: async (k: string, v: string) => void (!k.startsWith('auth:') && store.set(k, v)),
      delete: async (k: string) => void store.delete(k),
    },
    SINK: {
      send: async (m: SinkMessage) => void sink.push(m),
      sendBatch: async (ms: { body: SinkMessage }[]) => void sink.push(...ms.map((m) => m.body)),
    },
    CORE_URL: 'https://core.example',
    SHAMWARI_CORE_TOKEN: 't',
    EMBEDDING_MODEL: '@cf/baai/bge-m3',
    GROUND_TOP_K: '6',
    AUTH_CACHE_TTL: '300',
    ECONOMY_MODEL: '@cf/zai-org/glm-5.3-flash',
    STANDARD_MODEL: '@cf/zai-org/glm-5.3',
    SURFACE: 'shamwari.ai',
    MIND_AVAILABLE: 'false',
    CF_ACCOUNT_ID: 'acct',
    CF_GATEWAY_ID: 'gw',
    CF_ROUTE_NAME: 'shamwari',
    CF_AIG_TOKEN: { get: async () => 'aig' },
  } as unknown as Env;

  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/rollup')) return Response.json({ total_tokens: 0 });
    if (u.includes('/usage') || u.includes('/meter')) return Response.json({ ok: true });
    if (u.includes('/ground/search')) {
      return Response.json({ chunks: [CHUNK], hit: true, scope: 'platform' });
    }
    if (u.includes('/compat/chat/completions')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      sent.push(body);
      if (opts.sse && body.stream) {
        return new Response(sseToolStream(), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (opts.toolJson) {
        return Response.json({
          choices: [{ message: { content: '', tool_calls: [TOOL_CALL] }, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 8, completion_tokens: 6 },
        });
      }
      return Response.json({
        choices: [{ message: { content: 'Section 48 protects the right to life.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 9 },
      });
    }
    return Response.json({
      choices: [{ message: { content: 'Section 48 protects the right to life.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 9 },
    });
  });
  return { env, sent, sink };
}

const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p.catch(() => {})) } as unknown as ExecutionContext;
const settle = () => Promise.all(pending.splice(0));

const chat = (extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  new Request('https://gw.example/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer sk_shamwari_test', 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      messages: [
        { role: 'system', content: 'You are OpenCode. Use tools to edit the repo.' },
        { role: 'user', content: Q },
      ],
      ...extra,
    }),
  });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('agentic authorisation helpers', () => {
  it('allows the factory channel or factory:run / agents:build on platform scope', () => {
    const factory = new Request('https://x', { headers: { 'X-Shamwari-Channel': 'factory' } });
    const plain = new Request('https://x');
    expect(agenticAllowed(factory, AUTH as never, 'platform')).toBe(true);
    expect(agenticAllowed(plain, { ...AUTH, capabilities: ['factory:run'] } as never, 'platform')).toBe(true);
    expect(agenticAllowed(plain, { ...AUTH, capabilities: ['agents:build'] } as never, 'platform')).toBe(true);
    expect(agenticAllowed(plain, AUTH as never, 'platform')).toBe(false);
    expect(agenticAllowed(factory, AUTH as never, 'community')).toBe(false);
  });

  it('treats tools, a requiring tool_choice, or tool turns as a tool request', () => {
    expect(requestWantsTools({ tools: TOOLS }, [])).toBe(true);
    expect(requestWantsTools({ tool_choice: 'required' }, [])).toBe(true);
    expect(requestWantsTools({}, [{ role: 'tool', content: 'ok', tool_call_id: 'c1' }])).toBe(true);
    expect(requestWantsTools({ tool_choice: 'auto' }, [{ role: 'user', content: Q }])).toBe(false);
  });

  it('rejects a malformed tools list', () => {
    expect(parseTools([{ type: 'function' }], undefined)).toEqual({ error: 'invalid_tools' });
    expect(parseTools(TOOLS, 'sometimes')).toEqual({ error: 'invalid_tool_choice' });
  });
});

describe('public chat path stays closed', () => {
  it('refuses tools from an unscoped caller and never calls the model with them', async () => {
    const { env, sent } = setup();
    const res = await worker.fetch(chat({ tools: TOOLS, tool_choice: 'auto' }), env, ctx);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toBe('agentic_scope_required');
    expect(sent).toHaveLength(0);
  });

  it('strips an unscoped caller system prompt and keeps Ground\'s', async () => {
    const { env, sent } = setup();
    const res = await worker.fetch(chat(), env, ctx);
    expect(res.status).toBe(200);
    await settle();
    const messages = sent[0]!.messages as { role: string; content: string }[];
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).not.toContain('You are OpenCode');
    expect(messages[0]?.content).toContain('You are Shamwari');
    expect(sent[0]).not.toHaveProperty('tools');
  });

  it('refuses a tool-role turn from an unscoped caller', async () => {
    const { env, sent } = setup();
    const res = await worker.fetch(
      chat({
        messages: [
          { role: 'user', content: Q },
          { role: 'assistant', content: '', tool_calls: [TOOL_CALL] },
          { role: 'tool', content: 'wrote README.md', tool_call_id: 'call_1' },
        ],
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(403);
    expect(sent).toHaveLength(0);
  });
});

describe('scoped factory / agentic path', () => {
  it('forwards tools, tool_choice and the caller system prompt for the factory channel', async () => {
    const { env, sent, sink } = setup({ toolJson: true });
    const res = await worker.fetch(
      chat({ tools: TOOLS, tool_choice: 'auto', stream: false }, { 'X-Shamwari-Channel': 'factory' }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      choices: { message: { tool_calls?: unknown[]; content: string }; finish_reason: string }[];
    };
    await settle();
    expect(sent[0]!.tools).toEqual(TOOLS);
    expect(sent[0]!.tool_choice).toBe('auto');
    const messages = sent[0]!.messages as { role: string; content: string }[];
    expect(messages[0]).toEqual({ role: 'system', content: 'You are OpenCode. Use tools to edit the repo.' });
    expect(body.choices[0]?.finish_reason).toBe('tool_calls');
    expect(body.choices[0]?.message.tool_calls).toEqual([TOOL_CALL]);
    expect(sink.some((m) => m.collection === 'conversations')).toBe(false);
  });

  it('honours factory:run on an API key without the factory channel', async () => {
    const { env, sent } = setup({ auth: { capabilities: ['factory:run'] }, toolJson: true });
    const res = await worker.fetch(chat({ tools: TOOLS, tool_choice: 'required' }), env, ctx);
    expect(res.status).toBe(200);
    await settle();
    expect(sent[0]!.tools).toEqual(TOOLS);
    expect(sent[0]!.tool_choice).toBe('required');
  });

  it('streams tool-call SSE deltas for a scoped caller with stream true', async () => {
    const { env, sent } = setup({ sse: true });
    const res = await worker.fetch(
      chat({ tools: TOOLS, tool_choice: 'auto', stream: true }, { 'X-Shamwari-Channel': 'factory' }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type') ?? '').toContain('text/event-stream');
    const body = await res.text();
    await settle();
    expect(sent[0]!.stream).toBe(true);
    expect(sent[0]!.tools).toEqual(TOOLS);
    expect(body).toContain('"tool_calls"');
    expect(body).toContain('write_file');
    expect(body).toContain('README.md');
    expect(body).toContain('"finish_reason":"tool_calls"');
    expect(body.trimEnd().endsWith('data: [DONE]')).toBe(true);
  });

  it('does not send a personal-looking factory question to a model, tools or not', async () => {
    const { env, sent } = setup({ toolJson: true });
    const res = await worker.fetch(
      new Request('https://gw.example/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer sk_shamwari_test',
          'Content-Type': 'application/json',
          'X-Shamwari-Channel': 'factory',
        },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'what is on my payslip?' }],
          tools: TOOLS,
          stream: true,
        }),
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    await res.text();
    await settle();
    expect(sent).toHaveLength(0);
  });

  it('a malformed tools list on the factory path is a 400', async () => {
    const { env, sent } = setup();
    const res = await worker.fetch(
      chat({ tools: [{ type: 'function' }] }, { 'X-Shamwari-Channel': 'factory' }),
      env,
      ctx,
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('invalid_tools');
    expect(sent).toHaveLength(0);
  });
});
