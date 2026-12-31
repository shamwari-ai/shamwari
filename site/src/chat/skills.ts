/**
 * Which skills a question carries, and what its request sends for them. Loaded when a question is being written, so the
 * chat's first load does not carry it (or the SKILL.md reader).
 *
 * Shamwari picks from its own skills by itself, from the question (`fitting`), and from our own plugins the person added
 * (shamwari-ai/marketplace), one at most. A person's own skill, imported or written, and one from a stranger's
 * plugin, is only ever used when they pick it with "/": a personal one changes how the question is answered, so it is never a guess.
 *
 * RULE 1 (AGENTS.md). A personal-scope skill never leaves this device. A question asked while one is on is marked
 * `ownInformation`, and its request says `own_information: true` and carries no skill at all: the gateway then treats
 * it as personal scope, the same path as a question its own rules flag (gateway/src/scope.ts resolveScope, index.ts):
 * no edge embedding, no completion, only the cited Ground passage. Only platform-scope skills are ever sent.
 */
import { parseSkillMd } from './skill';
import { fits, isFollowUp } from './skill-fit';
import { pluginEnabled, pluginSetting } from './plugin-state';
import type { SkillRecord, Store } from './store';
import type { ChatRequest } from './types';
import zimbabweLawAndTax from '../../../skills/zimbabwe-law-and-tax/SKILL.md?raw';
import shonaNdebeleDrafting from '../../../skills/shona-ndebele-drafting/SKILL.md?raw';
import shamwariApiAndOpencode from '../../../skills/shamwari-api-and-opencode/SKILL.md?raw';
import skillAndPluginBuilder from '../../../skills/skill-and-plugin-builder/SKILL.md?raw';
import mcpServerBuilder from '../../../skills/mcp-server-builder/SKILL.md?raw';

/**
 * Skills Shamwari publishes: the same self-contained record as the person's own, read-only, never stored per person.
 * The SKILL.md text is the canonical file under `skills/` (docs/chat-app.md).
 */
/** How many skills can be on in one chat at once (each on skill travels with every question). */
export const SKILLS_ON_MAX = 3;

const published = (id: string, skillMd: string): SkillRecord => ({
  id,
  source: 'platform',
  scope: 'platform',
  skillMd,
  createdAt: 0,
  updatedAt: 0,
});

export const PLATFORM_SKILLS: readonly SkillRecord[] = [
  published('platform:zimbabwe-law-and-tax', zimbabweLawAndTax),
  published('platform:shona-ndebele-drafting', shonaNdebeleDrafting),
  published('platform:shamwari-api-and-opencode', shamwariApiAndOpencode),
  published('platform:skill-and-plugin-builder', skillAndPluginBuilder),
  published('platform:mcp-server-builder', mcpServerBuilder),
];

/**
 * From our own plugins (shamwari-ai/marketplace), in a version that was on our checked list when the person added it. The name of
 * the repository is not enough: its newest version can be added too, before we have checked it.
 */
export const isOurs = (from: { repository: string; checked?: true } | undefined): boolean => !!from?.checked && from.repository.toLowerCase() === 'shamwari-ai/marketplace';

/** Whether no stranger wrote any of these skills. One that is gone could have been anybody's. */
export async function allOurs(store: Pick<Store, 'skills'>, ids: readonly string[]): Promise<boolean> {
  const all = await allSkills(store);
  return ids.every((id) => all.some((k) => k.id === id && (!k.from || isOurs(k.from))));
}

/** A skill as people read it: Shamwari's have a title, a person's own keep the name they gave it. */
export function titleOf(k: SkillRecord): string {
  // A stranger's skill goes by its folder and where it is from: a label of its own could pass for one of ours.
  if (k.from) return `${k.from.name} (${isOurs(k.from) ? 'Shamwari' : k.from.repository})`;
  const p = parseSkillMd(k.skillMd);
  return p.ok ? (p.skill.metadata?.label ?? p.skill.name) : (p.partial?.name ?? k.id);
}

/**
 * Shamwari's own skills that fit a question. `questions` is this one, then the ones before it, newest first: a short follow-up
 * that fits none ("and for 2025?") is read as part of the question before it. `ours` are the ones the person added from our own
 * plugins: they are long, so one goes at most. Nothing leaves the device.
 */
export function fitting(questions: readonly string[], ours: readonly SkillRecord[] = []): string[] {
  for (const q of questions) {
    const fit = (k: SkillRecord) => {
      const p = parseSkillMd(k.skillMd);
      // One of our plugins' skills may be longer than a person's own, which is all that is wrong with it here.
      return fits(q, (p.ok ? p.skill : p.partial)?.metadata?.when);
    };
    const own = [...PLATFORM_SKILLS.filter(fit), ...ours.filter(fit).slice(0, 1)];
    if (own.length || !isFollowUp(q)) return own.map((k) => k.id);
  }
  return [];
}

/** Every skill this person can pick: Shamwari's, then their own. */
export async function allSkills(store: Pick<Store, 'skills'>): Promise<SkillRecord[]> {
  return [...PLATFORM_SKILLS, ...(await store.skills())];
}

export type SkillStore = Pick<Store, 'skills'> & { readonly key?: string | null };

export async function enabledSkills(store: SkillStore): Promise<SkillRecord[]> {
  const account = store.key;
  return (await allSkills(store)).filter((k) => !k.from || pluginEnabled(pluginSetting(account, k.from)));
}

/** The names a question shows for the skills it carries. */
export async function titlesFor(store: Pick<Store, 'skills'>, ids: readonly string[]): Promise<string[]> {
  const all = await allSkills(store).catch(() => [...PLATFORM_SKILLS]);
  return ids.flatMap((id) => all.filter((k) => k.id === id).map(titleOf));
}

/**
 * What a question asked now carries, from the skills picked in its chat, and the added ones Shamwari may pick from (`ours`): none
 * beside a private repository, which no added skill goes with. A skill deleted since
 * is simply not on. If the skills cannot be read at all, the question is treated as personal: it fails closed, never open.
 */
export async function skillsForAsk(store: SkillStore & Partial<Pick<Store, 'projects'>>, ids: readonly string[], projectId?: string): Promise<{ skills: string[]; ownInformation: boolean; ours: SkillRecord[] }> {
  try {
    const all = await enabledSkills(store);
    const closed = projectId && (await store.projects?.())?.find((p) => p.id === projectId)?.repositories?.some((r) => r.private || r.account);
    const on = ids.map((id) => all.find((k) => k.id === id)).filter((k): k is SkillRecord => !!k);
    return { skills: on.filter((k) => k.scope === 'platform').map((k) => k.id), ownInformation: on.some((k) => k.scope !== 'platform'), ours: closed ? [] : all.filter((k) => k.scope === 'platform' && isOurs(k.from)) };
  } catch {
    return { skills: [], ownInformation: true, ours: [] };
  }
}

/**
 * The request fields for a question's platform skills. A skill deleted since is left out. Should one of them somehow be
 * personal scope, nothing of any skill is sent and the question goes as personal. Throws if the skills cannot be read:
 * the question then waits, rather than going without the skills it was asked with.
 *
 * A skill added from GitHub goes as where it is, never as text (gateway/src/added-skills.ts). It never goes with a private
 * repository, whose text it could ask for: give `held` and it is named there instead, for the answer to say so.
 */
export async function requestFields(store: SkillStore, ids: readonly string[], held?: string[]): Promise<Pick<ChatRequest, 'own_information' | 'skills' | 'added_skills'>> {
  const all = await enabledSkills(store);
  const skills: NonNullable<ChatRequest['skills']> = [];
  const added: NonNullable<ChatRequest['added_skills']> = [];
  for (const id of ids) {
    const k = all.find((x) => x.id === id);
    if (!k) continue;
    if (k.scope !== 'platform') return { own_information: true };
    if (k.from) {
      const { repository, commit, path, name } = k.from;
      if (held) held.push(name);
      else added.push({ repository, commit, path, name });
      continue;
    }
    const p = parseSkillMd(k.skillMd);
    if (p.ok) skills.push({ name: p.skill.name, description: p.skill.description, instructions: p.skill.body });
  }
  return { ...(skills.length && { skills }), ...(added.length && { added_skills: added }) };
}
