import { describe, expect, it } from 'vitest';
import pkg from '../package.json';
import worker from '../src/index';
import type { Env } from '../src/types';
import config from '../wrangler.jsonc?raw';

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const commitOf = async (env: Partial<Env>) => {
  const res = await worker.fetch(new Request('https://api.shamwari.ai/health'), env as Env, ctx);
  expect(res.status).toBe(200);
  return ((await res.json()) as { commit: string | null }).commit;
};

describe('GET /health', () => {
  it('says which commit is running, and null rather than a guess', async () => {
    expect(await commitOf({ CF_VERSION_METADATA: { id: 'v', tag: 'abc123def456', timestamp: '' } })).toBe('abc123def456');
    expect(await commitOf({ CF_VERSION_METADATA: { id: 'v', tag: '', timestamp: '' } })).toBeNull();
    expect(await commitOf({})).toBeNull();
  });

  it('is told the commit by the deploy', () => {
    expect(config).toContain('"version_metadata": { "binding": "CF_VERSION_METADATA" }');
    expect(pkg.scripts.deploy).toContain('--tag "$(git rev-parse --short=12 HEAD)"');
  });
});
