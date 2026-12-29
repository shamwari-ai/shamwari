import { describe, expect, it } from 'vitest';
import { usedSources } from '../src/used-sources';
import type { GroundChunk } from '../src/types';

const c = (title: string, over: Partial<GroundChunk> = {}): GroundChunk => ({
  content: 'Text.', heading: null, title, authority: 'Zimbabwe Travel Information', resource_type: 'web page',
  source_url: `https://www.travel-info.co.zw/${title.toLowerCase().replace(/\W+/g, '-')}#part`, effective_from: null, scope: 'platform', ...over,
});
const titles = (answer: string, chunks: GroundChunk[]) => usedSources(answer, chunks).map((x) => x.title);
const visa = c('Do I need a visa for Zimbabwe?');
const border = c('What you pay on the Zimbabwe side');

describe('the sources shown under an answer', () => {
  it('leaves out a page the answer did not use', () => {
    expect(titles("I can't confirm the current VAT rate. ZIMRA can.", [border])).toEqual([]);
  });

  it('keeps the ones named by link or by title, and drops the rest', () => {
    expect(titles('US$55 ([visas](https://travel-info.co.zw/do-i-need-a-visa-for-zimbabwe-)).', [visa, border])).toEqual([visa.title]);
    expect(titles('US$55. Source: **Do I need a visa for Zimbabwe?**', [border, visa])).toEqual([visa.title]);
  });

  it('reads a link written without https', () => {
    expect(titles('See travel-info.co.zw/do-i-need-a-visa-for-zimbabwe-.', [visa, border])).toEqual([visa.title]);
  });

  it('works for an answer in Shona, whose link is the same', () => {
    expect(titles(`Hongu, unoda vhiza (${visa.source_url}).`, [visa, border])).toEqual([visa.title]);
  });

  it('keeps a page when the answer names only the site it is on', () => {
    expect(titles('Call 999, according to Zimbabwe Travel Information.', [visa])).toEqual([visa.title]);
  });

  it('always keeps a live fact, and keeps vetted, repository and plugin sources when nothing is named', () => {
    const weather = c('Weather in Harare', { resource_type: 'live data', authority: 'Mukoko Weather' });
    const act = c('Example Act', { resource_type: 'act', authority: 'Parliament' });
    expect(titles('It is 25 degrees.', [weather, border])).toEqual([weather.title]);
    expect(titles('Everyone is equal.', [act, border])).toEqual([act.title]);
  });

  it('does not match part of a word, or a very short title', () => {
    expect(titles('Visas are needed.', [c('Visa')])).toEqual([]);
    expect(titles('Ask on 1 May.', [c('May')])).toEqual([]);
  });

  it('shows none for an empty answer with only web pages', () => {
    expect(titles('', [visa])).toEqual([]);
  });
});
