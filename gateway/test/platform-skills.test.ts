// Published platform skills (#435): the chat sends these as `skills` on /v1/chat/completions. Each one must
// parse under the gateway limits, and none may look like the person's own information (personal.ts), or every
// question asked with that skill on would take the personal path.
import { describe, expect, it } from 'vitest';
import { parseSkills, SKILL_BODY_MAX, SKILL_DESCRIPTION_MAX, SKILL_NAME_MAX, SKILLS_MAX, skillsNeedOwnInformation } from '../src/skills';

const files = import.meta.glob('../../skills/*/SKILL.md', {
  query: '?raw',
  eager: true,
  import: 'default',
}) as Record<string, string>;

function fields(text: string): { name: string; description: string; instructions: string } {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');
  expect(lines[0]?.trimEnd()).toBe('---');
  const close = lines.findIndex((l, k) => k > 0 && l.trimEnd() === '---');
  expect(close).toBeGreaterThan(0);
  const front = lines.slice(1, close).join('\n');
  const name = /^name:\s*(.+)$/m.exec(front)?.[1]?.trim() ?? '';
  const rawDesc = /^description:\s*(.+)$/m.exec(front)?.[1]?.trim() ?? '';
  const description = rawDesc.startsWith('"') ? (JSON.parse(rawDesc) as string) : rawDesc;
  const instructions = lines
    .slice(close + 1)
    .join('\n')
    .replace(/^\n+/, '')
    .trimEnd();
  return { name, description, instructions };
}

describe('published platform skills stay inside the gateway limits', () => {
  const entries = Object.entries(files)
    .map(([path, text]) => {
      const folder = path.split('/').at(-2) ?? '';
      return { folder, text };
    })
    .sort((a, b) => a.folder.localeCompare(b.folder));

  it('there is at least one published skill', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it('each SKILL.md is accepted by parseSkills and does not trip the personal rules', () => {
    const skills = entries.map(({ folder, text }) => {
      const skill = fields(text);
      expect(skill.name, folder).toBe(folder);
      expect([...skill.name].length).toBeLessThanOrEqual(SKILL_NAME_MAX);
      expect([...skill.description].length).toBeLessThanOrEqual(SKILL_DESCRIPTION_MAX);
      expect([...skill.instructions].length).toBeLessThanOrEqual(SKILL_BODY_MAX);
      return skill;
    });
    // A question carries at most SKILLS_MAX of them (site/src/chat/app.ts cuts the list), so each is checked in such a group.
    for (let i = 0; i < skills.length; i += SKILLS_MAX) {
      const group = skills.slice(i, i + SKILLS_MAX);
      expect(parseSkills(group)).toEqual(group);
    }
    expect(skillsNeedOwnInformation(skills)).toBe(false);
    for (const skill of skills) expect(skillsNeedOwnInformation([skill]), skill.name).toBe(false);
  });
});
