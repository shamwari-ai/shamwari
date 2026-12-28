import { describe, expect, it } from 'vitest';
import { parseModels } from '../../src/chat/model-picker';
import { createClient } from '../../src/chat/client';

const row = { id: '@cf/example/text', object: 'model', kind: 'model', display_name: 'Example Chat', provider: 'workers-ai', capabilities: ['chat'] };

describe('model catalog', () => {
  it('reads exact advertised entries without inventing explicit choices from legacy aliases', () => {
    expect(parseModels({ object: 'list', data: [
      { id: 'shamwari-standard', object: 'model', owned_by: 'shamwari' },
      row, row,
      { id: 'images', object: 'model', kind: 'model', capabilities: ['image_generation'] },
      { id: 'invalid', object: 'not-a-model', kind: 'model' },
      { id: 'auto', object: 'model', kind: 'automatic', capabilities: ['chat'] },
    ] })).toEqual([
      { id: row.id, label: row.display_name, provider: row.provider, kind: 'model', capabilities: ['chat'] },
      { id: 'images', label: 'images', provider: '', kind: 'model', capabilities: ['image_generation'] },
      { id: 'auto', label: 'auto', provider: '', kind: 'automatic', capabilities: ['chat'] },
    ]);
    expect(parseModels(null)).toEqual([]);
  });

  it('loads a private catalog without caching, renews once on 401, and sends no prompt', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    let key = 'old';
    const client = createClient({
      baseUrl: 'https://example.test/',
      getKey: () => key,
      onUnauthorized: async () => { key = 'new'; return true; },
      fetch: (async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return key === 'old' ? new Response('{}', { status: 401 }) : Response.json({ object: 'list', data: [row] });
      }) as typeof fetch,
    });
    const result = await client.models(new AbortController().signal);
    expect(result).toMatchObject({ ok: true, value: { data: [row] } });
    expect(calls).toHaveLength(2);
    expect(calls.every(({ url, init }) => url.endsWith('/v1/models') && init?.cache === 'no-store' && !init.body)).toBe(true);
    expect(calls.map(({ init }) => new Headers(init?.headers).get('Authorization'))).toEqual(['Bearer old', 'Bearer new']);
  });
});
