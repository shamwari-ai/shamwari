import { fromModule } from './modules';
import { needsOwnInformation } from './personal';
import type { PluginResult } from './mcp';
import type { AppliedSkill } from './skills';
import type { Env, Message } from './types';

/**
 * The skills that come with a built-in plugin (Mzizi's today), added to a question that fits one.
 *
 * Nobody turns them on. The plugins Worker (`workers/plugins/src/skills.ts`) holds the text, copied at a pinned
 * version, and decides which skill fits; this carries the last question there, and the one before it, and brings
 * back at most one skill. Nothing about the person goes with it.
 *
 * RULE 1. Call this only for a question that a cloud provider may see: the chat endpoint calls it after its
 * personal-scope branch has returned. As a second check, a question the personal rules flag is not sent from here
 * either.
 *
 * An answer never depends on it: without the binding, or when the plugins Worker is slow or failing, the question
 * is answered without the skill.
 */
export const PLUGIN_SKILLS_TIMEOUT_MS = 400;
export const PLUGIN_SKILLS_COOLDOWN_MS = 30_000;
/** The same limit the plugins Worker sets: a longer text is pasted work. */
export const PLUGIN_SKILLS_MAX_QUESTION = 2_000;
export const PLUGIN_SKILLS_MAX = 1;
/** The largest bundled skill is about 62,000 characters. Anything far past that is not one of ours. */
export const PLUGIN_SKILL_BODY_MAX = 100_000;

interface GuidanceService {
  guidance(ask: { question: string; previous?: string }): Promise<PluginResult>;
}

/**
 * These skills were written for an assistant that can run commands and call the plugin's tools. Chat cannot, and
 * must not say that it did.
 */
export const NO_TOOLS_NOTE =
  'This guidance was written for an assistant that can run commands and call tools. In this chat you cannot: ' +
  'explain, and show the command or code the person can run themselves. Never say that you ran, checked or fetched anything.';

let downUntil = 0;
export function resetPluginSkillsBreaker(): void {
  downUntil = 0;
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** Never throws. */
export async function askPluginSkills(env: Env, messages: Message[]): Promise<AppliedSkill[]> {
  if (!env.PLUGINS || Date.now() < downUntil) return [];
  const asked = messages.filter((m) => m.role === 'user').map((m) => m.content);
  const question = asked.at(-1);
  if (!question?.trim() || question.length > PLUGIN_SKILLS_MAX_QUESTION || needsOwnInformation(question)) return [];
  const before = asked.at(-2);
  const previous = before && before.length <= PLUGIN_SKILLS_MAX_QUESTION && !needsOwnInformation(before) ? before : undefined;
  const got = await fromModule(
    'plugins',
    () => (env.PLUGINS as GuidanceService).guidance({ question, ...(previous ? { previous } : {}) }),
    PLUGIN_SKILLS_TIMEOUT_MS,
  );
  if (!got || got.status !== 200) {
    downUntil = Date.now() + PLUGIN_SKILLS_COOLDOWN_MS;
    return [];
  }
  const skills = (got.body as { skills?: unknown } | null)?.skills;
  if (!Array.isArray(skills)) return [];
  return skills
    .filter(
      (s): s is { name: string; label?: unknown; description: string; instructions: string } =>
        !!s && typeof s === 'object' && isText(s.name) && isText(s.description) && isText(s.instructions) && s.instructions.length <= PLUGIN_SKILL_BODY_MAX,
    )
    .slice(0, PLUGIN_SKILLS_MAX)
    .map((s) => ({ name: isText(s.label) ? s.label : s.name, description: s.description, instructions: `${NO_TOOLS_NOTE}\n\n${s.instructions}` }));
}
