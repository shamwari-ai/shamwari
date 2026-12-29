// Retrieval-only AI Search over public docs (#428). Citations keep a public
// URL; generation is never called; a missing binding adds nothing; Rule 1
// keeps a personal question off the index.
import { describe, expect, it, vi } from 'vitest';
import {
  citationsFromChunks,
  chunksToGround,
  searchPublicDocs,
} from '../src/ai-search';
import { ground } from '../src/ground';
import type { ScopeResolution } from '../src/scope';
import type { Env } from '../src/types';

const CHUNK = {
  id: 'c1',
  score: 0.91,
  text: '---\ntitle: Two rules\n---\nPersonal-layer content never reaches a third-party inference provider.',
  item: {
    key: 'https://docs.shamwari.ai/rules',
    metadata: { title: 'Two rules that must not be broken', url: 'https://docs.shamwari.ai/rules' },
  },
};

const cloud: ScopeResolution = {
  scope: 'platform',
  destination: 'cloud',
  grants: ['platform'],
  withoutOwnInformation: false,
};

function fakeSearch(chunks: unknown[] = [CHUNK]) {
  return {
    search: vi.fn(async (_opts: { query: string; ai_search_options?: unknown }) => ({ chunks })),
    chatCompletions: vi.fn(async () => {
      throw new Error('chatCompletions must not be called');
    }),
  };
}

describe('citation formatting', () => {
  it('returns title, heading, public URL and a short snippet', () => {
    const cites = citationsFromChunks(
      [
        {
          text: 'Ground cites the provision.',
          item: {
            key: 'https://docs.shamwari.ai/ground',
            metadata: {
              title: 'Ground, and why citation is the whole point',
              url: 'https://docs.shamwari.ai/ground',
              breadcrumb: 'Ground',
            },
          },
        },
      ],
      'Shamwari Docs',
    );
    expect(cites).toEqual([
      {
        title: 'Ground, and why citation is the whole point',
        heading: 'Ground',
        authority: 'Shamwari Docs',
        url: 'https://docs.shamwari.ai/ground',
        snippet: 'Ground cites the provision.',
      },
    ]);
  });

  it('strips YAML frontmatter from the snippet and resolves a site path', () => {
    const cites = citationsFromChunks([CHUNK], 'Shamwari Docs', ['docs.shamwari.ai']);
    expect(cites[0]?.snippet).toContain('Personal-layer content never reaches');
    expect(cites[0]?.snippet).not.toContain('title: Two rules');
    const pathCites = citationsFromChunks(
      [{ text: 'Scopes.', item: { key: '/scopes' } }],
      'Shamwari Docs',
      ['docs.shamwari.ai'],
    );
    expect(pathCites[0]?.url).toBe('https://docs.shamwari.ai/scopes');
  });

  it('drops a chunk whose host is not a cleared public docs site', () => {
    const cites = citationsFromChunks(
      [{ text: 'secret', item: { key: 'https://evil.example/private' } }],
      'Shamwari Docs',
    );
    expect(cites).toEqual([]);
  });

  it('maps citations onto Ground chunks with platform scope', () => {
    const cites = citationsFromChunks([CHUNK], 'Shamwari Docs', ['docs.shamwari.ai']);
    const g = chunksToGround(cites, [CHUNK], ['docs.shamwari.ai']);
    expect(g[0]).toMatchObject({
      title: 'Two rules that must not be broken',
      authority: 'Shamwari Docs',
      source_url: 'https://docs.shamwari.ai/rules',
      scope: 'platform',
      resource_type: 'web page',
    });
  });
});

describe('searchPublicDocs', () => {
  it('returns nothing when the binding is not configured', async () => {
    expect(await searchPublicDocs({} as Env, 'rules', cloud)).toEqual([]);
    expect(await searchPublicDocs({ AI_SEARCH: 'off', SHAMWARI_DOCS: fakeSearch() } as unknown as Env, 'rules', cloud)).toEqual(
      [],
    );
  });

  it('calls search() and never chatCompletions()', async () => {
    const docs = fakeSearch();
    const env = { AI_SEARCH: 'on', SHAMWARI_DOCS: docs } as unknown as Env;
    const out = await searchPublicDocs(env, 'What are the two rules?', cloud);
    expect(docs.search).toHaveBeenCalledTimes(1);
    expect(docs.chatCompletions).not.toHaveBeenCalled();
    const opts = docs.search.mock.calls[0]?.[0] as {
      query: string;
      ai_search_options: { retrieval: { retrieval_type: string }; reranking: { enabled: boolean } };
    };
    expect(opts.query).toBe('What are the two rules?');
    expect(opts.ai_search_options.retrieval.retrieval_type).toBe('vector');
    expect(opts.ai_search_options.reranking.enabled).toBe(false);
    expect(out[0]?.source_url).toBe('https://docs.shamwari.ai/rules');
  });

  it('adds nothing when search throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const docs = {
      search: vi.fn(async () => {
        throw new Error('down');
      }),
    };
    const env = { AI_SEARCH: 'on', SHAMWARI_DOCS: docs } as unknown as Env;
    expect(await searchPublicDocs(env, 'rules', cloud)).toEqual([]);
    vi.restoreAllMocks();
  });

  it('RULE 1: a question that needs own information never reaches AI Search', async () => {
    const docs = fakeSearch();
    const env = { AI_SEARCH: 'on', SHAMWARI_DOCS: docs } as unknown as Env;
    const personal: ScopeResolution = { ...cloud, withoutOwnInformation: true };
    expect(await searchPublicDocs(env, 'What is my tax?', personal)).toEqual([]);
    expect(docs.search).not.toHaveBeenCalled();
  });

  it('RULE 1: community scope and a mind destination never reach AI Search', async () => {
    const docs = fakeSearch();
    const env = { AI_SEARCH: 'on', SHAMWARI_DOCS: docs } as unknown as Env;
    await searchPublicDocs(env, 'rules', { ...cloud, scope: 'community' });
    await searchPublicDocs(env, 'rules', { ...cloud, destination: 'mind' });
    expect(docs.search).not.toHaveBeenCalled();
  });
});

describe('ground() and public docs search', () => {
  it('cites a public docs chunk beside Ground, and does not search when AI_SEARCH is off', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ scope: 'platform', hit: false, chunks: [] })),
    );
    const docs = fakeSearch();
    const base = {
      AI: { run: async () => ({ data: [[0.1]] }) },
      EMBEDDING_MODEL: '@cf/baai/bge-m3',
      GROUND_TOP_K: '6',
      CORE_URL: 'https://core.example',
      SHAMWARI_CORE_TOKEN: 't',
      SHAMWARI_DOCS: docs,
    };
    const off = await ground({ ...base, AI_SEARCH: 'off' } as unknown as Env, [{ role: 'user', content: 'two rules' }], 'e1', cloud, 'en');
    expect(docs.search).not.toHaveBeenCalled();
    expect(off.hit).toBe(false);

    const on = await ground({ ...base, AI_SEARCH: 'on' } as unknown as Env, [{ role: 'user', content: 'two rules' }], 'e1', cloud, 'en');
    expect(docs.search).toHaveBeenCalled();
    expect(on.hit).toBe(true);
    expect(on.chunks.some((c) => c.source_url === 'https://docs.shamwari.ai/rules')).toBe(true);
    expect(on.systemPrompt).toContain('https://docs.shamwari.ai/rules');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
