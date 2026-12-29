// A built-in plugin's skill reaches a question that fits one: what is sent to the plugins Worker, what is taken
// back, and that nothing depends on it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askPluginSkills, NO_TOOLS_NOTE, PLUGIN_SKILL_BODY_MAX, PLUGIN_SKILLS_MAX_QUESTION, PLUGIN_SKILLS_TIMEOUT_MS, resetPluginSkillsBreaker } from '../src/plugin-skills';
import { withSkills } from '../src/skills';
import type { Env, Message } from '../src/types';

const SKILL = { plugin: 'mzizi', name: 'mzizi-design', label: 'Mzizi design', description: 'Use for Mzizi design.', instructions: '# Mzizi design\nBody text is 17px.' };
const user = (...texts: string[]): Message[] => texts.map((content) => ({ role: 'user', content }) as Message);

function setup(reply: (ask: unknown) => unknown, bound = true) {
  const asks: unknown[] = [];
  const env = (bound ? { PLUGINS: { guidance: async (ask: unknown) => (asks.push(ask), reply(ask)) } } : {}) as unknown as Env;
  return { env, asks };
}
const found = () => ({ status: 200, body: { version: '0.36.0', skills: [SKILL] } });

beforeEach(() => {
  resetPluginSkillsBreaker();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('askPluginSkills', () => {
  it('sends the last question and the one before it, and nothing else', async () => {
    const { env, asks } = setup(found);
    const messages: Message[] = [
      { role: 'user', content: 'What is the smallest touch target in Mzizi?' },
      { role: 'assistant', content: '45px.' },
      { role: 'user', content: 'And on a desktop?' },
    ];
    await askPluginSkills(env, messages);
    expect(asks).toEqual([{ question: 'And on a desktop?', previous: 'What is the smallest touch target in Mzizi?' }]);
  });

  it('gives the skill under the name people read, and says first that chat has no tools', async () => {
    const { env } = setup(found);
    const got = await askPluginSkills(env, user('What are the Mzizi design tokens?'));
    expect(got).toEqual([{ name: 'Mzizi design', description: SKILL.description, instructions: `${NO_TOOLS_NOTE}\n\n${SKILL.instructions}` }]);
    const prompt = withSkills('BASE', got);
    expect(prompt.startsWith('BASE\n\n--- SKILLS TURNED ON')).toBe(true);
    expect(prompt).toContain('Body text is 17px.');
  });

  it('never sends a question the personal rules flag, or one before it that they flag (rule 1)', async () => {
    const { env, asks } = setup(found);
    expect(await askPluginSkills(env, user('What is my payslip total in the Mzizi app?'))).toEqual([]);
    expect(asks).toEqual([]);
    await askPluginSkills(env, user('What did my doctor say about my diagnosis?', 'And in Mzizi?'));
    expect(asks).toEqual([{ question: 'And in Mzizi?' }]);
  });

  it('sends nothing for pasted work, and nothing without the binding', async () => {
    const { env, asks } = setup(found);
    expect(await askPluginSkills(env, user('x'.repeat(PLUGIN_SKILLS_MAX_QUESTION + 1)))).toEqual([]);
    expect(await askPluginSkills(env, [])).toEqual([]);
    expect(asks).toEqual([]);
    expect(await askPluginSkills(setup(found, false).env, user('mzizi'))).toEqual([]);
  });

  it('takes one skill at most and drops anything that is not a skill of ours', async () => {
    const two = setup(() => ({ status: 200, body: { skills: [SKILL, { ...SKILL, name: 'mzizi-roots' }] } }));
    expect(await askPluginSkills(two.env, user('mzizi'))).toHaveLength(1);
    for (const bad of [{ ...SKILL, instructions: '' }, { ...SKILL, instructions: 'x'.repeat(PLUGIN_SKILL_BODY_MAX + 1) }, { ...SKILL, description: 7 }, null, 'mzizi']) {
      resetPluginSkillsBreaker();
      expect(await askPluginSkills(setup(() => ({ status: 200, body: { skills: [bad] } })).env, user('mzizi'))).toEqual([]);
    }
    expect(await askPluginSkills(setup(() => ({ status: 200, body: {} })).env, user('mzizi'))).toEqual([]);
  });

  it('answers without the skill when the plugins Worker fails, refuses or is slow, and then leaves it alone for a while', async () => {
    const failing = setup(() => {
      throw new Error('down');
    });
    expect(await askPluginSkills(failing.env, user('mzizi'))).toEqual([]);
    expect(await askPluginSkills(failing.env, user('mzizi'))).toEqual([]);
    expect(failing.asks).toHaveLength(1);

    resetPluginSkillsBreaker();
    expect(await askPluginSkills(setup(() => ({ status: 403, body: { error: 'caller_not_allowed' } })).env, user('mzizi'))).toEqual([]);

    resetPluginSkillsBreaker();
    vi.useFakeTimers();
    const slow = setup(() => new Promise(() => {}));
    const waiting = askPluginSkills(slow.env, user('mzizi'));
    await vi.advanceTimersByTimeAsync(PLUGIN_SKILLS_TIMEOUT_MS + 1);
    expect(await waiting).toEqual([]);
  });
});
