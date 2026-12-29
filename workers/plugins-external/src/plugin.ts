import { hides, line } from './hidden';
import type { Plugin, Reading } from './types';

/** One SKILL.md, header and all. The app's own limit on instructions is 12,000 (gateway/src/skills.ts). */
export const SKILL_MAX = 14_000;
export const SKILLS_MAX = 30;
const CHOICES_MAX = 30;
/** The Agent Skills format's own rule for a name, and so for its folder. */
const SKILL_NAME = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A folder that can be asked for: nothing that climbs, and nothing that could be shown as something else. */
const FOLDER = /^(?![\s\S]*(?:^|\/)\.{1,2}(?:\/|$))[^\\\s](?:[^\\\p{Cc}]{0,198}[^\\\s])?$/u;
export const isFolder = (path: string): boolean => path === '' || (FOLDER.test(path) && !hides(path));

const MANIFESTS = ['plugin.json', '.claude-plugin/plugin.json'];
const under = (root: string, path: string) => (root ? `${root}/${path}` : path);
const cut = (path: string, end: string) => path.slice(0, -end.length).replace(/\/$/, '');

function object(text: string | undefined): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text ?? '') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The folders that hold a plugin: one with a manifest, or with `skills/<name>/SKILL.md`. The nearest to the root first. */
export function pluginFolders(r: Reading): string[] {
  const found = new Set<string>();
  for (const path of [...Object.keys(r.files), ...Object.keys(r.leftOut)]) {
    const skill = /^(.*?)\/?skills\/[^/]+\/SKILL\.md$/.exec(path);
    if (skill) found.add(skill[1]!);
    // The Claude Code folder first: its path ends in the other name too.
    else if (/(?:^|\/)\.claude-plugin\/plugin\.json$/.test(path)) found.add(cut(path, '.claude-plugin/plugin.json'));
    else if (/(?:^|\/)plugin\.json$/.test(path) && typeof object(r.files[path])?.name === 'string') found.add(cut(path, 'plugin.json'));
  }
  return [...found].filter(isFolder).sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1));
}

/** The one folder meant: the one asked for, the root, or the only one there is. Otherwise the list to choose from. */
export function choose(r: Reading, path: string | undefined): { path: string } | { choices: string[] } {
  const all = pluginFolders(r);
  if (path !== undefined) return all.includes(path) ? { path } : { choices: all.slice(0, CHOICES_MAX) };
  if (all.includes('')) return { path: '' };
  return all.length === 1 ? { path: all[0]! } : { choices: all.slice(0, CHOICES_MAX) };
}

function servers(manifest: Record<string, unknown> | null, r: Reading, root: string): Pick<Plugin['also'], 'mcp_hosts' | 'local_servers'> {
  const file = object(r.files[under(root, 'mcp.json')]) ?? object(r.files[under(root, '.mcp.json')]);
  const listed = [file?.mcpServers ?? file, manifest?.mcpServers].filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && !Array.isArray(s));
  const hosts = new Set<string>();
  let local = 0;
  for (const s of listed.flatMap((l) => Object.values(l)).slice(0, 50)) {
    const { url, command } = (s && typeof s === 'object' ? s : {}) as { url?: unknown; command?: unknown };
    const at = typeof url === 'string' ? URL.parse(url) : null;
    if (at && /^https?:$/.test(at.protocol)) hosts.add(line(at.host, 100));
    else if (command) local++;
  }
  return { mcp_hosts: [...hosts], local_servers: local };
}

/** A plugin as a person sees it before adding it. Nothing in it is run, and a skill that cannot be used is named with the reason. */
export function pluginAt(repository: string, r: Reading, root: string): Plugin {
  const manifest = MANIFESTS.map((m) => object(r.files[under(root, m)])).find((m) => m !== null) ?? null;
  const skills: Plugin['skills'] = [];
  const left_out: Plugin['left_out'] = [];
  const folder = under(root, 'skills/');
  const nameOf = (path: string) => path.slice(folder.length, -'/SKILL.md'.length);
  const mine = [...Object.keys(r.files), ...Object.keys(r.leftOut)].filter((p) => p.startsWith(folder) && p.endsWith('/SKILL.md') && !nameOf(p).includes('/')).sort();
  for (const path of mine.slice(0, SKILLS_MAX)) {
    const name = nameOf(path);
    const text = r.files[path] ?? '';
    const why = !SKILL_NAME.test(name) ? 'bad_name' : (r.leftOut[path] ?? ([...text].length > SKILL_MAX ? 'too_long' : null));
    if (why) left_out.push({ name: line(name, 64) || '?', why });
    else skills.push({ name, text });
  }
  const others = Object.hasOwn(r.others, root) ? r.others[root]! : { commands: 0, agents: 0, hooks: 0 };
  return {
    repository,
    commit: r.commit,
    path: root,
    name: line(manifest?.displayName, 80) || line(manifest?.name, 80) || line((root || repository).split('/').at(-1), 80),
    description: line(manifest?.description, 300),
    version: line(manifest?.version, 40),
    license: line(manifest?.license, 60),
    skills,
    left_out,
    more: Math.max(0, mine.length - SKILLS_MAX),
    also: { ...servers(manifest, r, root), commands: others.commands, agents: others.agents, hooks: others.hooks > 0 || !!manifest?.hooks },
  };
}
