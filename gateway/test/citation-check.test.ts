// The offline half of the citation check (#107): a wrong citation or figure must be caught, a right answer must pass.
// The live half (eval/live.ts) asks the real model and is run by hand.
import { describe, expect, it } from 'vitest';
import { checkAnswer, figures, references } from '../eval/check';
import data from '../eval/questions.json';
import type { GroundChunk } from '../src/types';

const source = (over: Partial<GroundChunk> = {}): GroundChunk => ({
  content: 'Every person is equal before the law. The VAT rate is 15.5 per cent from 1 January 2026.',
  heading: 's 56 Equality and non-discrimination',
  title: 'Example Act',
  authority: 'Example Authority',
  resource_type: 'act',
  source_url: 'https://www.example.org/act',
  effective_from: '2026-01-01',
  scope: 'platform',
  ...over,
});
const kinds = (answer: string, sources = [source()], expected = {}) =>
  checkAnswer('What does the law say?', answer, sources, expected).map((p) => p.kind);

describe('a right answer passes', () => {
  it('when it names its source and repeats only what the source says', () => {
    expect(kinds('Everyone is equal before the law (Example Act, section 56).')).toEqual([]);
    expect(kinds('VAT is 15.50% since 1 January 2026. [Example Act](https://example.org/act/#rates)')).toEqual([]);
  });

  it('when it has no source and states nothing it cannot support', () => {
    expect(kinds('I cannot confirm the current rate. ZIMRA publishes it.', [])).toEqual([]);
  });

  it('does not take list numbering for a figure', () => {
    expect(kinds('Example Act:\n1. Everyone is equal.\n2. The law protects them.')).toEqual([]);
  });
});

describe('a wrong answer is caught', () => {
  it('cites a page that was not given to the model', () => {
    expect(kinds('See [Example Act](https://example.org/other-act).')).toContain('invented_link');
  });

  it('cites a section, chapter or instrument that is in no source', () => {
    expect(kinds('Example Act, section 80.')).toEqual(['invented_reference']);
    expect(kinds('Example Act [Chapter 23:06].')).toContain('invented_reference');
    expect(kinds('Example Act and SI 110 of 2024.')).toContain('invented_reference');
  });

  it('states a figure that is in no source', () => {
    expect(kinds('Example Act: VAT is 15%.')).toEqual(['unsupported_figure']);
  });

  it('names no source although it was given one', () => {
    expect(kinds('Everyone is equal before the law.')).toEqual(['no_source_named']);
  });

  it('leaves out the fact, or repeats a claim known to be out of date', () => {
    expect(kinds('Example Act.', undefined, { mustSay: ['equal'] })).toEqual(['missing_fact']);
    expect(kinds('A five-year term.', [], { mustNotSay: ['five[- ]year'] })).toEqual(['forbidden_claim']);
  });
});

describe('reading an answer', () => {
  it('finds references and figures however they are written', () => {
    expect(references('s 56(1), Section 80 and S.I. 110/2024')).toEqual(['56', '80', '110of2024']);
    expect(figures('US$2,000 or 15.50% (see https://example.org/2030)')).toEqual(['2000', '15.5']);
  });
});

describe('the question set', () => {
  it('has unique ids, and every question has either a page to find or is marked as outside our sources', () => {
    const qs = data.questions as { id: string; page?: string[]; outside?: boolean; mustSay?: string[]; mustNotSay?: string[] }[];
    expect(new Set(qs.map((q) => q.id)).size).toBe(qs.length);
    for (const q of qs) {
      expect(Boolean(q.page?.length) !== Boolean(q.outside), q.id).toBe(true);
      for (const p of [...(q.mustSay ?? []), ...(q.mustNotSay ?? [])]) expect(() => new RegExp(p, 'i'), q.id).not.toThrow();
    }
  });
});
