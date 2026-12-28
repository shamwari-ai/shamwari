import { describe, expect, it } from 'vitest';
import { parseSkillMd, writeSkillMd } from '../src/lib/skill';
import { PLATFORM_SKILLS, requestFields, skillsForAsk, toggleSkill, type SkillRecord } from '../src/lib/skills';

const rec = (id: string, scope: SkillRecord['scope']): SkillRecord => ({
  id,
  source: scope === 'personal' ? 'personal' : 'platform',
  scope,
  skillMd: writeSkillMd({ name: `skill-${id}`, description: `Does ${id}.`, body: `Instructions for ${id}.` }),
  createdAt: 1,
  updatedAt: 1,
});

describe('SKILL.md', () => {
  it('reads name, description and body', () => {
    const md = writeSkillMd({ name: 'cite-sources', description: 'Cite the section.', body: 'Always cite.' });
    expect(parseSkillMd(md)).toEqual({ ok: true, skill: { name: 'cite-sources', description: 'Cite the section.', body: 'Always cite.' } });
  });
  it('refuses a file with no frontmatter', () => {
    expect(parseSkillMd('just text')).toEqual({ ok: false });
  });
});

describe('skills on a question', () => {
  it('matches the web contract: platform skills are published as an empty list until the owner decides', () => {
    expect(PLATFORM_SKILLS).toEqual([]);
  });

  it('a personal skill on: the question is personal, and no skill text is sent', async () => {
    const store = { skills: async () => [rec('p', 'personal'), rec('g', 'platform')] };
    expect(await skillsForAsk(store, ['p', 'g'])).toEqual({ skills: ['g'], ownInformation: true });
    const fields = await requestFields(store, ['p', 'g']);
    expect(fields).toEqual({ own_information: true });
    expect(JSON.stringify(fields)).not.toContain('Instructions for');
  });

  it('platform skills travel as name, description and instructions', async () => {
    const store = { skills: async () => [rec('g', 'platform')] };
    expect(await requestFields(store, ['g'])).toEqual({
      skills: [{ name: 'skill-g', description: 'Does g.', instructions: 'Instructions for g.' }],
    });
  });

  it('fails closed when skills cannot be read', async () => {
    expect(await skillsForAsk({ skills: async () => Promise.reject(new Error('x')) }, ['a'])).toEqual({ skills: [], ownInformation: true });
  });

  it('keeps at most three skills on', () => {
    expect(toggleSkill(['a', 'b', 'c'], 'd')).toEqual(['b', 'c', 'd']);
    expect(toggleSkill(['a', 'b'], 'a')).toEqual(['b']);
  });
});
