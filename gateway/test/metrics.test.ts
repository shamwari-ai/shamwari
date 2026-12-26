// Analytics Engine points carry routing dimensions and counts only. A prompt,
// an answer, an email or an API key in a blob is a privacy failure (#427).
import { describe, expect, it, vi } from 'vitest';
import {
  emitMetric,
  metricPoint,
  pointHasForbiddenText,
  recordResponse,
  safeModel,
  safeRoute,
} from '../src/metrics';
import type { Env } from '../src/types';

const PROMPT = 'What is my tax if I earn 1200 USD?';
const EMAIL = 'person@example.com';
const KEY = 'sk_live_secret_value';

describe('metricPoint privacy', () => {
  it('records route, model, tier, status, cache, latency and tokens', () => {
    const p = metricPoint({
      route: '/v1/chat/completions',
      model: 'workers-ai/@cf/zai-org/glm-5.3',
      tier: 'standard',
      status: 200,
      cacheStatus: 'hit',
      scope: 'platform',
      inferencePath: 'gateway',
      ground: 'hit',
      latencyMs: 42,
      ttfbMs: 40,
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(p.blobs).toEqual([
      '/v1/chat/completions',
      'workers-ai/@cf/zai-org/glm-5.3',
      'standard',
      '200',
      'hit',
      'platform',
      'gateway',
      'hit',
      'ok',
    ]);
    expect(p.doubles).toEqual([42, 40, 10, 5, 0, 1]);
    expect(p.indexes).toEqual(['/v1/chat/completions']);
  });

  it('never copies prompt, email or key text into a blob, even if a caller passes it as a model', () => {
    const p = metricPoint({
      route: '/v1/chat/completions',
      model: PROMPT,
      tier: 'standard',
      status: 200,
      latencyMs: 1,
      ttfbMs: 1,
    });
    expect(safeModel(PROMPT)).toBe('unknown');
    expect(pointHasForbiddenText(p, [PROMPT, EMAIL, KEY, 'earn 1200'])).toBe(false);
    expect(p.blobs?.join(' ')).not.toContain('earn');
  });

  it('maps an unknown path to other and an error status to outcome error', () => {
    expect(safeRoute('/callback')).toBe('other');
    const p = metricPoint({
      route: '/nope',
      status: 503,
      latencyMs: 9,
      ttfbMs: 9,
    });
    expect(p.blobs?.[0]).toBe('other');
    expect(p.blobs?.[8]).toBe('error');
    expect(p.doubles?.[4]).toBe(1);
  });
});

describe('emitMetric', () => {
  it('is a no-op when the binding is absent', () => {
    expect(() =>
      emitMetric({} as Env, {
        route: '/health',
        status: 200,
        latencyMs: 1,
        ttfbMs: 1,
      }),
    ).not.toThrow();
  });

  it('writes one point and never the prompt', () => {
    const writeDataPoint = vi.fn();
    emitMetric({ METRICS: { writeDataPoint } } as unknown as Env, {
      route: '/v1/chat/completions',
      model: 'shamwari-standard',
      tier: 'standard',
      status: 200,
      cacheStatus: 'miss',
      scope: 'platform',
      inferencePath: 'gateway',
      ground: 'miss',
      latencyMs: 12,
      ttfbMs: 11,
      inputTokens: 3,
      outputTokens: 2,
    });
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    const point = writeDataPoint.mock.calls[0]?.[0] as AnalyticsEngineDataPoint;
    expect(pointHasForbiddenText(point, [PROMPT, EMAIL, KEY])).toBe(false);
    expect(JSON.stringify(point)).not.toContain(PROMPT);
  });
});

describe('recordResponse', () => {
  it('reads shamwari metadata and token counts, never the answer text', async () => {
    const writeDataPoint = vi.fn();
    const env = { METRICS: { writeDataPoint } } as unknown as Env;
    const answer = `The rate is 15 percent. ${PROMPT}`;
    const res = new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: answer } }],
        usage: { prompt_tokens: 11, completion_tokens: 7 },
        shamwari: {
          tier: 'economy',
          scope: 'platform',
          grounded: true,
          cache_hit: false,
          inference_path: 'workers-ai',
          model_served: 'workers-ai/@cf/zai-org/glm-5.3',
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
    await recordResponse(env, '/v1/chat/completions', res, Date.now() - 5, 4);
    const point = writeDataPoint.mock.calls[0]?.[0] as AnalyticsEngineDataPoint;
    expect(point.blobs).toContain('economy');
    expect(point.blobs).toContain('workers-ai');
    expect(point.doubles?.[2]).toBe(11);
    expect(point.doubles?.[3]).toBe(7);
    expect(pointHasForbiddenText(point, [PROMPT, answer, '15 percent'])).toBe(false);
    expect(JSON.stringify(point)).not.toContain('15 percent');
  });
});
