// Which of Shamwari's own skills a question is given, decided on the device from the words in each SKILL.md (`metadata.when`).
import { describe, expect, it } from 'vitest';
import { fits } from '../../src/chat/skill-fit';
import { PLATFORM_SKILLS, fitting, titleOf } from '../../src/chat/skills';

const LAW = 'platform:zimbabwe-law-and-tax';
const DRAFT = 'platform:shona-ndebele-drafting';
const API = 'platform:shamwari-api-and-opencode';
const BUILD = 'platform:skill-and-plugin-builder';
const MCP = 'platform:mcp-server-builder';

describe('how a word matches', () => {
  it('whole words, whatever their case, and any spacing in a phrase', () => {
    expect(fits('What TAX is due?', 'tax')).toBe(true);
    expect(fits('Where is the taxi rank?', 'tax')).toBe(false);
    expect(fits('Write  a\nletter', 'write a letter')).toBe(true);
  });
  it('"*" at either end takes any ending or beginning', () => {
    expect(fits('It was translated', 'translat*')).toBe(true);
    expect(fits('Zviri pamutemo here?', '*mutemo')).toBe(true);
    expect(fits('mutemowo', '*mutemo')).toBe(false);
  });
  it('nothing written fits nothing', () => {
    for (const when of [undefined, '', ' , ', '*']) expect(fits('anything', when)).toBe(false);
  });
});

describe('the skills Shamwari picks', () => {
  it.each([
    ['What does the Constitution say about equality?', [LAW]],
    ['Is it legal to be searched?', [LAW]],
    ['How much VAT do I pay on seed?', [LAW]],
    ['Mutero wemotokari imarii?', [LAW]],
    ['Umthetho uthini ngomhlaba?', [LAW]],
    ['Translate this into Shona', [DRAFT]],
    ['Write a letter to my landlord', [DRAFT]],
    ['Nyora tsamba kumukuru wechikoro', [DRAFT]],
    ['Explain the labour act in Ndebele', [LAW, DRAFT]],
    ['How do I get an API key?', [API]],
    ['Help me build a skill for marking essays', [BUILD]],
    ['How do I create a plugin for teachers?', [BUILD]],
    ['How do I make an MCP server?', [MCP]],
    ['What skills do I need to be a nurse?', []],
    ['When should I plant maize if the rains come late?', []],
    ['What is the news on maize prices this week?', []],
    ['Where is the nearest market in Masvingo?', []],
    ['How do I act in an interview?', []],
    ['Where can I get a taxi from the airport to town?', []],
  ])('%s', (question, ids) => {
    expect(fitting([question])).toEqual(ids);
  });

  it('a short follow-up is read with the question before it, and a new question is not', () => {
    const tax = 'What tax do I pay on a car?';
    expect(fitting(['And for a truck?', tax])).toEqual([LAW]);
    expect(fitting(['And a bus?', 'And for a truck?', tax])).toEqual([LAW]);
    expect(fitting(['When should I plant maize if the rains come late?', tax])).toEqual([]);
  });

  it('every published skill has a title and says when it fits', () => {
    for (const k of PLATFORM_SKILLS) {
      expect(k.skillMd).toMatch(/^ {2}when: ".+"$/m);
      expect(titleOf(k)).not.toMatch(/-/);
    }
  });
});
