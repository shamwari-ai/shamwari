/**
 * Which skills a question carries, matching the web chat (site/src/chat/skills.ts).
 *
 * RULE 1. A personal-scope skill never leaves this device. A question asked
 * while one is on is marked ownInformation; the request says own_information:
 * true and carries no skill text. Only platform-scope skills are sent.
 */
import { parseSkillMd } from './skill';
import type { ChatRequest } from './types';

export const SKILLS_ON_MAX = 3;

export interface SkillRecord {
  id: string;
  source: 'personal' | 'platform' | 'plugin';
  scope: 'personal' | 'platform';
  skillMd: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * Skills Shamwari publishes. Empty until the owner decides which to publish,
 * as on the web chat (PLATFORM_SKILLS in site/src/chat/skills.ts).
 */
export const PLATFORM_SKILLS: readonly SkillRecord[] = [];

export async function allSkills(store: { skills(): Promise<SkillRecord[]> }): Promise<SkillRecord[]> {
  return [...PLATFORM_SKILLS, ...(await store.skills())];
}

export async function skillsForAsk(
  store: { skills(): Promise<SkillRecord[]> },
  ids: readonly string[],
): Promise<{ skills: string[]; ownInformation: boolean }> {
  try {
    const all = await allSkills(store);
    const on = ids.map((id) => all.find((k) => k.id === id)).filter((k): k is SkillRecord => !!k);
    return { skills: on.filter((k) => k.scope === 'platform').map((k) => k.id), ownInformation: on.some((k) => k.scope !== 'platform') };
  } catch {
    return { skills: [], ownInformation: true };
  }
}

export async function requestFields(
  store: { skills(): Promise<SkillRecord[]> },
  ids: readonly string[],
): Promise<Pick<ChatRequest, 'own_information' | 'skills'>> {
  const all = await allSkills(store);
  const skills: NonNullable<ChatRequest['skills']> = [];
  for (const id of ids) {
    const k = all.find((x) => x.id === id);
    if (!k) continue;
    if (k.scope !== 'platform') return { own_information: true };
    const p = parseSkillMd(k.skillMd);
    if (p.ok) skills.push({ name: p.skill.name, description: p.skill.description, instructions: p.skill.body });
  }
  return skills.length ? { skills } : {};
}

/** Keep at most SKILLS_ON_MAX ids, dropping the oldest when a fourth is turned on. */
export function toggleSkill(on: readonly string[], id: string): string[] {
  if (on.includes(id)) return on.filter((x) => x !== id);
  const next = [...on, id];
  return next.length > SKILLS_ON_MAX ? next.slice(next.length - SKILLS_ON_MAX) : next;
}

export function parseSkillRecords(raw: string | null): SkillRecord[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((k): k is SkillRecord =>
      !!k && typeof k === 'object'
      && typeof (k as SkillRecord).id === 'string'
      && ((k as SkillRecord).scope === 'personal' || (k as SkillRecord).scope === 'platform')
      && typeof (k as SkillRecord).skillMd === 'string',
    );
  } catch {
    return [];
  }
}

export function parseSkillIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((id): id is string => typeof id === 'string').slice(0, SKILLS_ON_MAX);
  } catch {
    return [];
  }
}
