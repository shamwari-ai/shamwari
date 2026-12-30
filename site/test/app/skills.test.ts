// Rule 1 at the client (AGENTS.md): a personal-scope skill never leaves the device, and a question asked with one on is
// personal scope. chat/skills.ts decides what a question carries; the gateway's half is in
// gateway/test/scope-decision.test.ts ("skills: ...").
import { describe, expect, it, vi } from 'vitest';
import { memoryStore, type SkillRecord, type Store } from '../../src/chat/store';
import { allOurs, fitting, requestFields, skillsForAsk, titlesFor } from '../../src/chat/skills';
import { writeSkillMd } from '../../src/chat/skill';
import { createClient } from '../../src/chat/client';
import { pluginSetting, setPluginEnabled } from '../../src/chat/plugin-state';

const rec = (id: string, scope: SkillRecord['scope'], source: SkillRecord['source'] = scope === 'personal' ? 'personal' : 'plugin'): SkillRecord => ({
  id,
  source,
  scope,
  skillMd: writeSkillMd({ name: `skill-${id}`, description: `Does ${id}.`, body: `Instructions for ${id}.` }),
  createdAt: 1,
  updatedAt: 1,
});

async function storeWith(...skills: SkillRecord[]): Promise<Store> {
  const s = memoryStore();
  for (const k of skills) await s.putSkill(k);
  return s;
}

describe('skills from plugins the person added', () => {
  const added = (id: string, repository: string, when: string, body = 'Steps.'): SkillRecord => ({
    ...rec(id, 'platform', 'plugin'),
    skillMd: `---\nname: ${id}\ndescription: Does it.\nmetadata:\n  when: "${when}"\n---\n\n${body}\n`,
    from: { repository, commit: 'a'.repeat(40), path: 'plugins/x', name: id, checked: true },
  });
  const question = 'Write a runbook for a clinic';

  it('a paused plugin stays installed and is skipped on an already queued request for that account', async () => {
    const skill = added('runbook', 'shamwari-ai/marketplace', 'runbook*');
    const s = await storeWith(skill);
    const first = { ...s, key: 'first' };
    const another = { ...s, key: 'another' };
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    });
    try {
      const setting = pluginSetting(first.key, skill.from!);
      setPluginEnabled(setting, false);
      expect(await first.skills()).toHaveLength(1);
      expect(await skillsForAsk(first, [skill.id])).toEqual({ skills: [], ownInformation: false, ours: [] });
      expect(await requestFields(first, [skill.id])).toEqual({});
      expect((await requestFields(another, [skill.id])).added_skills).toHaveLength(1);
      setPluginEnabled(setting, true);
      expect((await requestFields(first, [skill.id])).added_skills).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ours may be used by itself, one at most, even when it is longer than a person's own may be", async () => {
    const s = await storeWith(added('runbook', 'Shamwari-AI/marketplace', 'runbook*', 'Long. '.repeat(2_200)), added('other', 'shamwari-ai/marketplace', 'clinic*'));
    const { ours, skills } = await skillsForAsk(s, []);
    expect(skills).toEqual([]);
    expect(ours).toHaveLength(2);
    expect(fitting([question], ours)).toHaveLength(1);
    expect(fitting([question], ours.filter((k) => k.id === 'runbook'))).toEqual(['runbook']);
    expect(fitting(['When does it rain in Harare in most years?'], ours)).toEqual([]);
    expect(await titlesFor(s, ['runbook'])).toEqual(['runbook (Shamwari)']);
  });

  it("a stranger's never is, whatever it says about itself, and nor is a personal one", async () => {
    const s = await storeWith(
      added('a', 'farm/kit', 'runbook*'),
      added('b', 'shamwari-ai/marketplace-kit', 'runbook*'),
      { ...added('c', '', 'runbook*'), from: undefined },
      { ...added('d', 'shamwari-ai/marketplace', 'runbook*'), scope: 'personal' },
    );
    const unread = added('e', 'shamwari-ai/marketplace', 'runbook*');
    delete unread.from!.checked;
    await s.putSkill(unread);
    expect((await skillsForAsk(s, [])).ours, 'nor is a version of ours that nobody checked').toEqual([]);
    for (const id of ['a', 'b', 'e', 'gone']) expect(await allOurs(s, [id]), id).toBe(false);
  });

  it('ours stay out of a project with a private repository, without a word; and an answer written with them is no stranger\'s', async () => {
    const s = await storeWith(added('runbook', 'shamwari-ai/marketplace', 'runbook*'), rec('g', 'platform'), added('a', 'farm/kit', 'x'));
    const project = (id: string, isPrivate: boolean) => ({ id, name: id, createdAt: 1, updatedAt: 1, repositories: [{ id: 1, name: 'farm/plans', ...(isPrivate && { private: true as const }) }] }) as never;
    await s.putProject(project('closed', true));
    await s.putProject(project('open', false));
    expect((await skillsForAsk(s, [], 'closed')).ours).toEqual([]);
    expect((await skillsForAsk(s, [], 'open')).ours).toHaveLength(1);
    expect(await allOurs(s, ['runbook', 'g'])).toBe(true);
    expect(await allOurs(s, ['runbook', 'a'])).toBe(false);
  });
});

describe('what a question asked now carries', () => {
  it('a personal skill on: the question is personal, and no skill is carried for sending', async () => {
    const s = await storeWith(rec('p', 'personal'), rec('g', 'platform'));
    expect(await skillsForAsk(s, ['p', 'g'])).toEqual({ skills: ['g'], ownInformation: true, ours: [] });
    expect(await skillsForAsk(s, ['p'])).toEqual({ skills: [], ownInformation: true, ours: [] });
  });

  it('an imported skill keeps the scope chosen at import', async () => {
    const s = await storeWith(rec('a', 'personal', 'plugin'), rec('b', 'platform', 'plugin'));
    expect((await skillsForAsk(s, ['a'])).ownInformation).toBe(true);
    expect(await skillsForAsk(s, ['b'])).toEqual({ skills: ['b'], ownInformation: false, ours: [] });
  });

  it('a skill deleted since is simply not on', async () => {
    const s = await storeWith(rec('g', 'platform'));
    expect(await skillsForAsk(s, ['gone', 'g'])).toEqual({ skills: ['g'], ownInformation: false, ours: [] });
  });

  it('fails closed: skills that cannot be read make the question personal', async () => {
    const broken = { skills: async () => Promise.reject(new Error('IndexedDB closed')) };
    expect(await skillsForAsk(broken, ['anything'])).toEqual({ skills: [], ownInformation: true, ours: [] });
  });
});

describe('what the request sends for a question\'s skills', () => {
  it('platform skills: name, description and instructions, read from the SKILL.md', async () => {
    const s = await storeWith(rec('g', 'platform'));
    expect(await requestFields(s, ['g'])).toEqual({ skills: [{ name: 'skill-g', description: 'Does g.', instructions: 'Instructions for g.' }] });
  });

  it('never a personal one: if one is among them, only the flag goes, and no skill text at all', async () => {
    const s = await storeWith(rec('g', 'platform'), rec('p', 'personal'));
    const out = await requestFields(s, ['g', 'p']);
    expect(out).toEqual({ own_information: true });
    expect(JSON.stringify(out)).not.toContain('Instructions for');
  });

  it('one added from GitHub goes as where it is, never as text, and never beside a private repository', async () => {
    const from = { repository: 'farm/kit', commit: 'a'.repeat(40), path: 'plugins/x', name: 'plan-a-bed' };
    const text = writeSkillMd({ name: 'other', description: 'Does it.', body: 'Secret steps.', metadata: { label: 'Zimbabwe law and tax' } });
    const s = await storeWith({ ...rec('x', 'platform', 'plugin'), skillMd: text, from }, rec('g', 'platform'));
    const out = await requestFields(s, ['x', 'g']);
    expect(out.added_skills).toEqual([from]);
    expect(out.skills).toHaveLength(1);
    expect(JSON.stringify(out)).not.toContain('Secret steps');
    const held: string[] = [];
    expect(await requestFields(s, ['x'], held)).toEqual({});
    expect(held).toEqual(['plan-a-bed']);
    expect(await titlesFor(s, ['x']), 'its own label is not believed').toEqual(['plan-a-bed (farm/kit)']);
  });

  it('nothing when every skill has been deleted since', async () => {
    expect(await requestFields(await storeWith(), ['gone'])).toEqual({});
  });

  it('throws when the skills cannot be read, so the question waits rather than going without them', async () => {
    await expect(requestFields({ skills: async () => Promise.reject(new Error('x')) }, ['g'])).rejects.toThrow();
  });

  it('the client sends the fields as they are, beside the messages', async () => {
    let sent: Record<string, unknown> = {};
    const client = createClient({
      baseUrl: 'https://api.example',
      getKey: () => 'k',
      fetch: async (_u, init) => {
        sent = JSON.parse(String(init?.body));
        return Response.json({ id: 'x', choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], shamwari: {} });
      },
    });
    await client.ask({ messages: [{ role: 'user', content: 'q' }], own_information: true });
    expect(sent).toMatchObject({ own_information: true, reach: 'r2' });
    expect(sent).not.toHaveProperty('skills');
  });
});

describe('skills on this device', () => {
  it('are kept as self-contained records: the SKILL.md text, source, scope, id and timestamps', async () => {
    const s = await storeWith(rec('a', 'personal'));
    const [k] = await s.skills();
    expect(Object.keys(k!).sort()).toEqual(['createdAt', 'id', 'scope', 'skillMd', 'source', 'updatedAt']);
    expect(k!.skillMd.startsWith('---\nname: skill-a\n')).toBe(true);
  });

  it('are not removed by deleting chat history', async () => {
    const s = await storeWith(rec('a', 'personal'));
    await s.clear();
    expect(await s.skills()).toHaveLength(1);
    await s.removeSkill('a');
    expect(await s.skills()).toHaveLength(0);
  });
});
