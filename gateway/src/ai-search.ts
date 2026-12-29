import type { Env, GroundChunk } from './types';
import { providerScope } from './scope';
import type { ScopeResolution } from './scope';

/**
 * Retrieval-only Cloudflare AI Search over public Shamwari and Bundu docs (#428).
 *
 * Follows `shamwari-docs-ai`: an instance binding, `search()` for chunks and
 * citations. This helper never calls `chatCompletions()` — generation stays
 * on the gateway's own inference path, and Ground remains the legal citation
 * source. AI Search's 1024-character chunks cannot replace Part/Section
 * structure.
 *
 * Rule 1: the query is the person's question, so search runs only where a
 * cloud provider may see it (platform scope, cloud destination, not a
 * question that needs their own information). Personal text is never indexed
 * and never sent here.
 *
 * Hybrid retrieval and reranking stay off until Shona and Ndebele retrieval
 * has been evaluated. Vector search only.
 *
 * Bindings are optional. Local tests and an undeployed instance add nothing
 * and never throw.
 */

export const AI_SEARCH_TIMEOUT_MS = 1200;
export const AI_SEARCH_TOP_K = 4;
export const AI_SEARCH_MAX_CHARS = 1500;

/** Public documentation hosts this helper will cite. Anything else is dropped. */
export const PUBLIC_DOC_HOSTS = ['docs.shamwari.ai', 'docs.bundu.org'] as const;

export interface AiSearchChunk {
  id?: string;
  score?: number;
  text?: string;
  item?: {
    key?: string;
    metadata?: Record<string, unknown>;
    attributes?: Record<string, unknown>;
  };
}

export interface PublicDocsCitation {
  title: string;
  heading: string | null;
  authority: string;
  url: string;
  snippet: string;
}

interface BoundIndex {
  binding: AiSearchLike;
  authority: string;
  hosts: readonly string[];
}

/** Minimal surface so tests can stub `search` without the platform class. */
export interface AiSearchLike {
  search(options: {
    query: string;
    ai_search_options?: {
      retrieval?: {
        retrieval_type?: 'vector' | 'keyword' | 'hybrid';
        max_num_results?: number;
        match_threshold?: number;
      };
      query_rewrite?: { enabled?: boolean };
      reranking?: { enabled?: boolean };
    };
  }): Promise<{ chunks?: AiSearchChunk[] }>;
}

export function aiSearchConfigured(env: Env): boolean {
  return env.AI_SEARCH === 'on' && Boolean(env.SHAMWARI_DOCS || env.BUNDU_DOCS);
}

function splitFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of (match[1] ?? '').split('\n')) {
    const kv = line.match(/^([a-zA-Z_-]+):\s*(.*)$/);
    if (kv?.[1]) meta[kv[1].toLowerCase()] = (kv[2] ?? '').trim();
  }
  return { meta, body: (match[2] ?? '').trim() };
}

function httpsUrl(raw: string, hosts: readonly string[]): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = trimmed.startsWith('/')
    ? `https://${hosts[0] ?? ''}${trimmed}`
    : trimmed.includes('://')
      ? trimmed
      : `https://${trimmed}`;
  try {
    const u = new URL(candidate);
    if (u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

function hostAllowed(url: string, hosts: readonly string[]): boolean {
  try {
    return hosts.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

function attr(chunk: AiSearchChunk, key: string): string | null {
  const bags = [chunk.item?.metadata, chunk.item?.attributes];
  for (const bag of bags) {
    const v = bag?.[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

/**
 * Citations a caller can show: title, heading, public URL, short snippet.
 * Chunks whose source is not a cleared public docs host are omitted.
 */
export function citationsFromChunks(
  chunks: AiSearchChunk[],
  authority: string,
  hosts: readonly string[] = PUBLIC_DOC_HOSTS,
): PublicDocsCitation[] {
  const out: PublicDocsCitation[] = [];
  for (const c of chunks) {
    const { meta, body } = splitFrontmatter(c.text ?? '');
    const rawUrl = attr(c, 'url') ?? attr(c, 'source_url') ?? c.item?.key ?? '';
    const url = httpsUrl(rawUrl, hosts);
    if (!url || !hostAllowed(url, hosts)) continue;
    const title = attr(c, 'title') ?? attr(c, 'page_title') ?? meta.title ?? c.item?.key ?? url;
    const heading = attr(c, 'breadcrumb') ?? attr(c, 'heading') ?? null;
    const snippet = body.slice(0, 240);
    out.push({ title, heading, authority, url, snippet });
  }
  return out;
}

export function chunksToGround(
  citations: PublicDocsCitation[],
  chunks: AiSearchChunk[],
  hosts: readonly string[] = PUBLIC_DOC_HOSTS,
): GroundChunk[] {
  const byUrl = new Map(citations.map((c) => [c.url, c]));
  const ground: GroundChunk[] = [];
  for (const c of chunks) {
    const { body } = splitFrontmatter(c.text ?? '');
    const rawUrl = attr(c, 'url') ?? attr(c, 'source_url') ?? c.item?.key ?? '';
    const url = httpsUrl(rawUrl, hosts);
    if (!url) continue;
    const cite = byUrl.get(url);
    if (!cite) continue;
    ground.push({
      content: body.slice(0, AI_SEARCH_MAX_CHARS),
      heading: cite.heading,
      title: cite.title,
      authority: cite.authority,
      resource_type: 'web page',
      source_url: cite.url,
      effective_from: null,
      scope: 'platform',
    });
  }
  return ground;
}

function indexes(env: Env): BoundIndex[] {
  const out: BoundIndex[] = [];
  if (env.SHAMWARI_DOCS) {
    out.push({ binding: env.SHAMWARI_DOCS, authority: 'Shamwari Docs', hosts: ['docs.shamwari.ai'] });
  }
  if (env.BUNDU_DOCS) {
    out.push({ binding: env.BUNDU_DOCS, authority: 'Bundu Docs', hosts: ['docs.bundu.org'] });
  }
  return out;
}

async function searchOne(index: BoundIndex, query: string, deadline: Promise<typeof SLOW>): Promise<GroundChunk[]> {
  try {
    const result = await Promise.race([
      index.binding.search({
        query,
        ai_search_options: {
          retrieval: {
            retrieval_type: 'vector',
            max_num_results: AI_SEARCH_TOP_K,
          },
          query_rewrite: { enabled: false },
          reranking: { enabled: false },
        },
      }),
      deadline,
    ]);
    if (result === SLOW) return [];
    const chunks = result.chunks ?? [];
    return chunksToGround(citationsFromChunks(chunks, index.authority, index.hosts), chunks, index.hosts);
  } catch (e) {
    console.warn('public docs search unavailable', index.authority, e instanceof Error ? e.name : 'error');
    return [];
  }
}

const SLOW = Symbol('slow');

/**
 * Search configured public-docs indexes. Empty when AI Search is off, unbound,
 * slow, or the scope gate forbids a provider seeing the question.
 */
export async function searchPublicDocs(
  env: Env,
  query: string,
  decision: ScopeResolution,
  timeoutMs = AI_SEARCH_TIMEOUT_MS,
): Promise<GroundChunk[]> {
  if (!aiSearchConfigured(env)) return [];
  if (decision.destination !== 'cloud' || decision.scope !== 'platform' || decision.withoutOwnInformation) {
    return [];
  }
  providerScope(decision);
  const bound = indexes(env);
  if (bound.length === 0 || !query.trim()) return [];

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof SLOW>((resolve) => {
    timer = setTimeout(() => resolve(SLOW), timeoutMs);
  });
  try {
    const found = (await Promise.all(bound.map((i) => searchOne(i, query, deadline)))).flat();
    const seen = new Set<string>();
    return found.filter((c) => {
      const key = c.source_url ?? c.title;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
