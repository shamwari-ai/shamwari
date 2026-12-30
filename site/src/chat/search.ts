import { projectRow } from './project-icon';
import { parseSkillMd } from './skill';
import { allSkills, titleOf } from './skills';
import type { Thread } from './store';
import { findTasks, tasksForProject } from './task';
import { taskRow } from './tasks-ui';
import { artifactRow } from './artifacts-ui';
import { chatCount, fillRows, has, readEach, rowOf, showFailed, wordsIn, type Words } from './rows';
import { chatRow, refreshWork, type WorkHost } from './work';

/**
 * One search for the whole app: chats (their names and everything said in them), projects, tasks, saved answers and skills. It reads
 * what is on this device and asks nobody: a search is never sent anywhere.
 */
const MOST = 30;
const ROOM = 40;

/** The words around the first match, on one line, or nothing. */
export function around(text: string, query: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const at = line.toLocaleLowerCase().indexOf(query);
  if (!query || at < 0) return '';
  const from = at <= ROOM ? 0 : line.indexOf(' ', at - ROOM) + 1;
  const to = Math.min(line.length, at + query.length + ROOM);
  return `${from ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`;
}

/** Where in a chat the words are: that message, and the part of it around them. Its first question is usually its name too, and is not said twice. */
const inChat = (t: Thread, query: string) => {
  const hits = t.messages.filter((m) => has(query, m.text.replace(/\s+/g, ' '))).map((m) => ({ id: m.id, said: around(m.text, query) }));
  return hits.find((x) => x.said !== t.title) ?? (hits[0] && { id: hits[0].id, said: '' });
};

/** Bring a message into view with the words marked in it. The mark is paint only (a CSS highlight), so nothing in the chat changes. */
function pointAt(id: string, query: string): void {
  const message = document.querySelector<HTMLElement>(`#thread [data-id="${CSS.escape(id)}"]`);
  if (!message) return;
  const marks: Range[] = [];
  const texts = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const node = texts.currentNode as Text;
    const text = node.data.toLowerCase();
    if (text.length !== node.data.length) continue; // a letter that changes length in lower case: its places would not match
    for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length)) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + query.length);
      marks.push(range);
    }
  }
  if ('highlights' in CSS) CSS.highlights.set('found', new Highlight(...marks));
  (marks.map((r) => r.startContainer.parentElement).find((el) => el?.checkVisibility()) ?? message).scrollIntoView({ block: 'center', behavior: 'instant' });
}

export async function drawSearch(host: WorkHost, s: Words, current: () => boolean): Promise<void> {
  const query = wordsIn(document.getElementById('search-all') as HTMLInputElement).replace(/\s+/g, ' ');
  const status = document.getElementById('search-status')!;
  const show = (id: string, rows: HTMLElement[]) => {
    fillRows(id, rows, '');
    document.getElementById(id)!.closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!.hidden = !rows.length;
    return rows.length;
  };
  const gen = host.store.generation;
  const nothing = Promise.resolve([]);
  const { chats, projects, tasks, artifacts, skills, failed } = await readEach({
    chats: query ? host.chats() : nothing,
    projects: query ? host.store.projects() : nothing,
    tasks: query ? host.store.tasks() : nothing,
    artifacts: query ? host.store.artifacts() : nothing,
    skills: query && document.getElementById('skill-list') ? allSkills(host.store) : nothing,
  });
  if (!current() || gen !== host.store.generation) return; // typed on, or somebody else's, meanwhile
  const about = (md: string) => {
    const p = parseSkillMd(md);
    return (p.ok ? p.skill.description : p.partial?.description) ?? '';
  };
  const found =
    show('found-chats', chats.map((t) => ({ t, hit: inChat(t, query) })).filter(({ t, hit }) => hit || has(query, t.title)).slice(0, MOST).map(({ t, hit }) => chatRow(t, hit?.said || undefined, hit && (() => void host.openChat(t.id).then(() => pointAt(hit.id, query)))))) +
    show('found-projects', projects.filter((p) => has(query, p.name, p.purpose)).map((p) => projectRow(p, { description: chatCount(chats.filter((t) => t.projectId === p.id).length, s) }))) +
    show('found-tasks', findTasks(tasksForProject(tasks), query).slice(0, MOST).map((t) => taskRow(t, projects, { project: true, chats }))) +
    show('found-artifacts', artifacts.filter((a) => has(query, a.title, a.text)).slice(0, MOST).map((a) => artifactRow(a, projects))) +
    show('found-skills', skills.map((k) => ({ label: titleOf(k), description: about(k.skillMd), href: `#plugins/skill/${k.id}` })).filter((k) => has(query, k.label, k.description)).map((k) => rowOf('skill', k)));
  showFailed(status.closest('[data-page]')!, failed, refreshWork);
  status.textContent = !query || (!found && failed.length) ? '' : found === 0 ? s.noMatch : found === 1 ? s.foundOne : s.foundMany.replace('{n}', String(found));
}
