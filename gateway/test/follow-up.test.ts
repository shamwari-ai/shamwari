import { afterEach, describe, expect, it, vi } from 'vitest';
import { isFollowUp, searchText } from '../src/follow-up';
import { ground } from '../src/ground';
import type { ScopeResolution } from '../src/scope';
import type { Env, Message } from '../src/types';

const chat = (...asked: string[]): Message[] =>
  asked.flatMap((content) => [
    { role: 'user' as const, content },
    { role: 'assistant' as const, content: 'An answer.' },
  ]).slice(0, -1);

describe('what is searched for', () => {
  it('a follow-up goes with the question it leans on', () => {
    expect(searchText(chat('How big is a button in Mzizi?', 'And on a desktop?'))).toBe('How big is a button in Mzizi?\nAnd on a desktop?');
    expect(searchText(chat('Do I need a visa?', 'And from Kenya?', 'How much is it?'))).toBe('Do I need a visa?\nAnd from Kenya?\nHow much is it?');
  });

  it('a new question goes alone, however short', () => {
    for (const q of ['What is the capital of Zambia?', 'What currency is used in Zimbabwe?', 'Will it rain today?', 'What time is it?', 'Ok thanks', "That's great, thank you", 'Yes'])
      expect(searchText(chat('How big is a button in Mzizi?', q)), q).toBe(q);
  });

  it('follows Shona and Ndebele openings too', () => {
    expect(isFollowUp('Ko kubva kuKenya?')).toBe(true);
    expect(isFollowUp('Njalo eKenya?')).toBe(true);
  });

  it('never carries a personal question, or pasted work, into a later search', () => {
    expect(searchText(chat('What did I tell you about my salary?', 'And how much is it?'))).toBe('And how much is it?');
    expect(searchText(chat('x '.repeat(400), 'Why is it slow?'))).toBe('Why is it slow?');
  });

  it('a chat with one question, or none, is searched as it is', () => {
    expect(searchText(chat('And on a desktop?'))).toBe('And on a desktop?');
    expect(searchText([])).toBe('');
  });
});

describe('ground() searches with it', () => {
  afterEach(() => vi.unstubAllGlobals());
  const messages = chat('How big is a button in Mzizi?', 'And on a desktop?');
  const asked = async (scope: 'platform' | 'personal', destination: 'cloud' | 'mind') => {
    const seen: { query: string }[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      seen.push(JSON.parse(String(init.body)));
      return Response.json({ chunks: [], hit: false, scope });
    });
    const run = vi.fn(async () => ({ data: [[0.1]] }));
    const env = { AI: { run }, EMBEDDING_MODEL: 'm', GROUND_TOP_K: '6', CORE_URL: 'https://core.example', SHAMWARI_CORE_TOKEN: 't' } as unknown as Env;
    await ground(env, messages, 'e1', { scope, destination, grants: [scope], withoutOwnInformation: false } as ScopeResolution, 'en');
    return { seen, run };
  };

  it('in the library and in the embedding', async () => {
    const { seen, run } = await asked('platform', 'cloud');
    expect(seen[0]!.query).toBe('How big is a button in Mzizi?\nAnd on a desktop?');
    expect((run.mock.calls as unknown[][])[0]![1]).toEqual({ text: ['How big is a button in Mzizi?\nAnd on a desktop?'] });
  });

  it('but only for general questions sent to the cloud', async () => {
    const { seen, run } = await asked('personal', 'mind');
    expect(seen[0]!.query).toBe('And on a desktop?');
    expect(run).not.toHaveBeenCalled();
  });
});
