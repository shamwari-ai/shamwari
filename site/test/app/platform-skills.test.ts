// Published platform skills (#435): every SKILL.md under skills/ must pass the chat reader and stay inside the
// gateway's limits, and PLATFORM_SKILLS must be those same files, platform scope, read-only records.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BODY_MAX, DESCRIPTION_MAX, NAME_MAX, parseSkillMd } from '../../src/chat/skill';
import { PLATFORM_SKILLS, SKILLS_ON_MAX, allSkills, requestFields, skillsForAsk } from '../../src/chat/skills';
import { memoryStore } from '../../src/chat/store';

const SKILLS_DIR = new URL('../../../skills/', import.meta.url);

const publishedFiles = (): { folder: string; text: string }[] =>
  readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .map((folder) => ({ folder, text: readFileSync(new URL(`${folder}/SKILL.md`, SKILLS_DIR), 'utf8') }));

describe('starter platform skills in skills/', () => {
  it('publishes the three starter skills, each a valid SKILL.md whose folder matches its name', () => {
    const files = publishedFiles();
    expect(files.map((f) => f.folder)).toEqual(['shamwari-api-and-opencode', 'shona-ndebele-drafting', 'zimbabwe-law-and-tax']);
    expect(files.length).toBeLessThanOrEqual(SKILLS_ON_MAX);
    for (const { folder, text } of files) {
      const parsed = parseSkillMd(text);
      expect(parsed.ok, folder).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.skill.name).toBe(folder);
      expect([...parsed.skill.name].length).toBeLessThanOrEqual(NAME_MAX);
      expect([...parsed.skill.description].length).toBeLessThanOrEqual(DESCRIPTION_MAX);
      expect([...parsed.skill.body].length).toBeLessThanOrEqual(BODY_MAX);
      expect(parsed.skill.body.length).toBeGreaterThan(0);
    }
  });

  it('PLATFORM_SKILLS is those files, as platform-scope records the person cannot edit', async () => {
    const files = publishedFiles();
    expect(PLATFORM_SKILLS).toHaveLength(files.length);
    expect(PLATFORM_SKILLS.length).toBeLessThanOrEqual(SKILLS_ON_MAX);
    for (const record of PLATFORM_SKILLS) {
      expect(record.source).toBe('platform');
      expect(record.scope).toBe('platform');
      const parsed = parseSkillMd(record.skillMd);
      expect(parsed.ok, record.id).toBe(true);
      if (!parsed.ok) continue;
      const file = files.find((f) => f.folder === parsed.skill.name);
      expect(file, record.id).toBeDefined();
      expect(record.skillMd).toBe(file!.text);
      expect(record.id).toBe(`platform:${parsed.skill.name}`);
    }
    const store = memoryStore();
    expect((await allSkills(store)).map((k) => k.id)).toEqual(PLATFORM_SKILLS.map((k) => k.id));
  });

  it('a published skill on in a chat is sent as name, description and instructions, never as personal', async () => {
    const store = memoryStore();
    const id = PLATFORM_SKILLS[0]!.id;
    expect(await skillsForAsk(store, [id])).toEqual({ skills: [id], ownInformation: false });
    const sent = await requestFields(store, [id]);
    expect(sent.own_information).toBeUndefined();
    expect(sent.skills).toHaveLength(1);
    const parsed = parseSkillMd(PLATFORM_SKILLS[0]!.skillMd);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(sent.skills![0]).toEqual({
      name: parsed.skill.name,
      description: parsed.skill.description,
      instructions: parsed.skill.body,
    });
  });

  it('turning on every published skill stays within the gateway cap of three', async () => {
    const store = memoryStore();
    const ids = PLATFORM_SKILLS.map((k) => k.id);
    expect(ids.length).toBeLessThanOrEqual(SKILLS_ON_MAX);
    const sent = await requestFields(store, ids);
    expect(sent.skills).toHaveLength(ids.length);
  });
});
