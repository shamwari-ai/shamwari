/**
 * A small SKILL.md reader for the mobile chat. The web chat's full reader is
 * site/src/chat/skill.ts; this one takes the name, description and body the
 * gateway needs (gateway/src/skills.ts) and refuses a file it cannot read.
 */

export interface SkillFields {
  name: string;
  description: string;
  body: string;
}

export type Parsed = { ok: true; skill: SkillFields } | { ok: false };

const NAME_MAX = 64;
const DESCRIPTION_MAX = 1024;
export const BODY_MAX = 12_000;

const chars = (s: string) => [...s].length;

/** Frontmatter `key: value` lines only: enough for a skill the person wrote here. */
export function parseSkillMd(text: string): Parsed {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!src.startsWith('---\n')) return { ok: false };
  const end = src.indexOf('\n---\n', 4);
  if (end < 0) return { ok: false };
  const header = src.slice(4, end);
  const body = src.slice(end + 5).replace(/^\n/, '');
  const fields: Record<string, string> = {};
  for (const line of header.split('\n')) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!m) return { ok: false };
    fields[m[1]!] = m[2]!.replace(/^["']|["']$/g, '').trim();
  }
  const name = (fields.name ?? '').trim().normalize('NFKC');
  const description = (fields.description ?? '').trim();
  if (!name || chars(name) > NAME_MAX) return { ok: false };
  if (!description || chars(description) > DESCRIPTION_MAX) return { ok: false };
  if (chars(body) > BODY_MAX) return { ok: false };
  return { ok: true, skill: { name, description, body } };
}

export function writeSkillMd(f: SkillFields): string {
  return `---\nname: ${f.name}\ndescription: ${f.description}\n---\n${f.body}`;
}
