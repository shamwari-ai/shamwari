import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { MemoryArtifactsClient } from '../src/artifacts';
import type { Env } from '../src/types';

const AUTH = {
  apiKeyId: 'k1',
  ownerEntityId: 'e1',
  ownerPersonId: 'person-1',
  keyType: 'standard',
  tier: 'community',
  monthlyTokenCap: 100_000,
};

const KEY = 'sk_shamwari_test_0123456789abcdef';

function makeEnv(
  over: Partial<Record<keyof Env, unknown>> = {},
  cached: unknown = AUTH,
): Env {
  return {
    AUTH_CACHE: { get: async () => cached, put: async () => {} },
    AUTH_CACHE_TTL: '60',
    CORE_URL: 'https://core.example',
    SHAMWARI_CORE_TOKEN: 't',
    ECONOMY_MODEL: '@cf/zai-org/glm-5.3-flash',
    STANDARD_MODEL: '@cf/zai-org/glm-5.3',
    MIND_AVAILABLE: 'false',
    ...over,
  } as unknown as Env;
}

const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;

const call = (
  env: Env,
  path: string,
  init: RequestInit = {},
  headers: Record<string, string> = { Authorization: `Bearer ${KEY}` },
) =>
  worker.fetch(
    new Request(`https://gw.example${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    }),
    env,
    ctx,
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

const FILES = [
  { path: 'src/index.ts', content: 'export const n = 1;\n' },
  { path: 'README.md', content: '# build\n' },
];

describe('unconfigured Artifacts binding', () => {
  it('lists empty artifacts and revisions without failing the Worker', async () => {
    const env = makeEnv();
    const list = await call(env, '/v1/artifacts');
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({
      configured: false,
      backend: 'unconfigured',
      artifacts: [],
    });
    const ground = await call(env, '/v1/ground/revisions');
    expect(ground.status).toBe(200);
    expect(await ground.json()).toMatchObject({ configured: false, revisions: [] });
  });

  it('refuses a checkpoint write with 503 when the binding is absent', async () => {
    const res = await call(makeEnv(), '/v1/artifacts/checkpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary: 'x', files: FILES }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'unconfigured' });
  });

  it('reports artifacts:false on /health', async () => {
    const res = await worker.fetch(new Request('https://gw.example/health'), makeEnv(), ctx);
    expect(await res.json()).toMatchObject({ ok: true, artifacts: false });
  });
});

describe('authenticated Artifacts tab APIs', () => {
  it('creates, lists and fetches a session checkpoint', async () => {
    const client = new MemoryArtifactsClient(() => 1_800_000_000_000);
    const env = makeEnv({ artifactsClient: client });
    const created = await call(env, '/v1/artifacts/checkpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'sess-1',
        projectId: 'proj-1',
        step: 'mode-switch',
        summary: 'chat to build',
        files: FILES,
      }),
    });
    expect(created.status).toBe(201);
    const saved = (await created.json()) as { id: string; commit: string; sessionId: string };
    expect(saved.sessionId).toBe('sess-1');
    expect(saved.commit).toMatch(/^[0-9a-f]{40}$/);

    const list = await call(env, '/v1/artifacts?session=sess-1');
    expect(list.status).toBe(200);
    const listed = (await list.json()) as { artifacts: { id: string }[]; configured: boolean };
    expect(listed.configured).toBe(true);
    expect(listed.artifacts).toHaveLength(1);
    expect(listed.artifacts[0]!.id).toBe(saved.id);

    const got = await call(env, `/v1/artifacts/${saved.id}`);
    expect(got.status).toBe(200);
    const detail = (await got.json()) as { snapshot: { path: string }[] };
    expect(detail.snapshot.map((f) => f.path).sort()).toEqual(['README.md', 'src/index.ts']);
  });

  it('versions Ground corpus snapshots for retrieval audits', async () => {
    const client = new MemoryArtifactsClient();
    const env = makeEnv({ artifactsClient: client });
    const first = await call(env, '/v1/ground/revisions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary: 'eval baseline',
        files: [{ path: 'eval/ground_questions.json', content: '{"n":1}\n' }],
      }),
    });
    expect(first.status).toBe(201);
    const saved = (await first.json()) as { id: string };
    const second = await call(env, '/v1/ground/revisions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary: 'eval revised',
        files: [{ path: 'eval/ground_questions.json', content: '{"n":2}\n' }],
      }),
    });
    expect(second.status).toBe(201);
    const list = await call(env, '/v1/ground/revisions');
    expect(((await list.json()) as { revisions: unknown[] }).revisions).toHaveLength(2);
    const got = await call(env, `/v1/ground/revisions/${saved.id}`);
    expect(got.status).toBe(200);
    expect(((await got.json()) as { summary: string }).summary).toBe('eval baseline');
  });

  it('refuses personal-scope writes', async () => {
    const env = makeEnv({ artifactsClient: new MemoryArtifactsClient() });
    const res = await call(env, '/v1/artifacts/checkpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ summary: 'nope', files: FILES, scope: 'personal' }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'personal_scope' });
  });

  it('refuses a missing key', async () => {
    const res = await call(makeEnv({}, 'invalid'), '/v1/artifacts', {}, {});
    expect(res.status).toBe(401);
  });
});
