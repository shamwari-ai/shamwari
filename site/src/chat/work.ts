import { h } from './render';
import type { initSkills, SkillsHost } from './skills-ui';
import type { Artifact, Project, Store, Thread } from './store';
import type { Strings } from './strings';
import type { PageStrings } from './page-strings';
import { tasksForProject, type TaskStatus } from './task';

/**
 * What a person has made, on the pages that list it: Projects, Tasks, Artifacts and Plugins. The pages themselves are markup
 * (app-src/pages/chat/pages), made of the same Mzizi parts as Profile and Settings. Every row here is a copy of Mzizi's own row
 * from the `work-rows` template there, so nothing on these pages has a look of its own. Loaded with pages.ts, not the first load.
 */
export interface WorkHost extends SkillsHost {
  store: Pick<Store, 'projects' | 'artifacts' | 'tasks' | 'skills' | 'putSkill' | 'removeSkill'> & { generation: number };
  /** Every chat with something in it, the open one included. */
  chats(): Promise<Thread[]>;
  /** "14:05", "Tue" or "3 Dec": when something was last touched. */
  whenOf(at: number): string;
  openChat(id: string): void;
  newChatIn(projectId: string): void;
  saveProject(p: Project): Promise<void>;
  /** Asks first. False when the person says no. */
  deleteProject(p: Project): Promise<boolean>;
  showArtifact(a: Artifact): void;
}
type Words = Strings & PageStrings;
export const WORK = ['projects', 'tasks', 'artifacts', 'plugins'] as const;
export type WorkSection = (typeof WORK)[number];
export const isWork = (name: string): name is WorkSection => (WORK as readonly string[]).includes(name);

let host: WorkHost;
let words: () => Words;
let skills: ReturnType<typeof initSkills> | null = null;
let drawn = 0;
let now: { section: WorkSection; item: string } | null = null;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const wordsIn = (field: HTMLInputElement) => field.value.trim().toLocaleLowerCase();
const has = (query: string, ...texts: (string | undefined)[]) => !query || texts.join(' ').toLocaleLowerCase().includes(query);

export interface RowWords {
  label: string;
  description?: string;
  note?: string;
  href: string;
  /** What a tap does, when the thing has no address of its own (a chat, a saved answer). */
  open?: () => void;
}
/** One row: Mzizi's, copied. */
export function rowOf(kind: 'project' | 'chat' | 'artifact' | 'task' | 'skill', w: RowWords): HTMLAnchorElement {
  const from = $<HTMLTemplateElement>('work-rows').content.querySelector(`[data-row="${kind}"] > a`)!;
  const row = document.importNode(from, true) as HTMLAnchorElement;
  row.setAttribute('href', w.href);
  for (const part of ['label', 'description', 'note'] as const) {
    const el = row.querySelector(`[data-slot="settings-row-${part}"]`)!;
    if (w[part]) el.textContent = w[part];
    else el.remove();
  }
  if (w.open) {
    const open = w.open;
    row.addEventListener('click', (e) => {
      e.preventDefault();
      open();
    });
  }
  return row;
}
/** Fill a card with rows, or with the line that says why it is empty. */
export const fillRows = (id: string, rows: HTMLElement[], empty: string): void =>
  $(id).replaceChildren(...(rows.length ? rows : [h('p', { class: 'page-empty' }, empty)]));

const chatRow = (t: Thread) => rowOf('chat', { label: t.title || '…', description: host.whenOf(t.updatedAt), href: '#chat', open: () => host.openChat(t.id) });
const artifactRow = (a: Artifact, projects: Project[], s: Words) => {
  const count = (a.versions?.length ?? 0) + 1;
  const project = projects.find((p) => p.id === a.projectId)?.name;
  const about = [host.whenOf(a.savedAt), project, count > 1 && s.versions.replace('{n}', String(count))].filter(Boolean).join(' · ');
  return rowOf('artifact', { label: a.title || '…', description: about, href: '#artifacts', open: () => host.showArtifact(a) });
};
const chatCount = (n: number, s: Words) => (n === 1 ? s.oneChat : s.manyChats.replace('{n}', String(n)));
const titleOf = (page: string) => document.querySelector<HTMLElement>(`[data-page="${page}"] [data-slot="profile-section"] > h2`)!;

async function draw(): Promise<void> {
  if (!now) return;
  const { section, item } = now;
  const turn = ++drawn;
  const s = words();
  if (section === 'plugins') {
    skills ??= $('skill-list') && (await import('./skills-ui')).initSkills(document, host, words);
    await skills?.show(item);
    // The official servers (plugin-catalog.ts): a fixed list of our own, written with textContent like every row.
    const { OFFICIAL_PLUGINS, pluginPage } = await import('./plugin-catalog');
    const outside = (row: HTMLAnchorElement) => (row.setAttribute('target', '_blank'), row.setAttribute('rel', 'noopener noreferrer'), row);
    const state = (auth: string) => (auth === 'mukoko' ? s.pluginSignIn : s.pluginPublic);
    fillRows('plugin-list', OFFICIAL_PLUGINS.map((p) => outside(rowOf('skill', { label: p.name, description: p.summary, note: state(p.auth), href: pluginPage(p) }))), s.pluginsEmpty);
    fillRows('mcp-list', OFFICIAL_PLUGINS.map((p) => outside(rowOf('skill', { label: p.name, description: p.url, note: state(p.auth), href: pluginPage(p) }))), s.mcpEmpty);
    return;
  }
  const gen = host.store.generation;
  const [chats, projects, artifacts, tasks] = await Promise.all([host.chats(), host.store.projects(), host.store.artifacts(), section === 'tasks' ? host.store.tasks() : []]);
  if (turn !== drawn || gen !== host.store.generation) return; // drawn again, or somebody else's, meanwhile
  // A saved answer belongs to the project its chat is in, unless it was filed in one itself.
  const answers = artifacts.map((a) => ({ ...a, projectId: a.projectId ?? chats.find((t) => t.id === a.threadId)?.projectId }));
  const original = (a: Artifact) => artifacts.find((x) => x.id === a.id)!;
  const answerRow = (a: Artifact) => artifactRow({ ...a, ...original(a), projectId: a.projectId }, projects, s);
  if (section === 'projects') {
    const search = $<HTMLInputElement>('projects-search');
    search.parentElement!.hidden = projects.length < 2;
    const query = projects.length < 2 ? '' : wordsIn(search);
    fillRows(
      'project-list',
      projects.filter((p) => has(query, p.name)).map((p) => rowOf('project', { label: p.name, description: chatCount(chats.filter((t) => t.projectId === p.id).length, s), note: p.pinned ? s.pinned : '', href: `#projects/${encodeURIComponent(p.id)}` })),
      query ? s.noMatch : s.projectsEmpty,
    );
    const project = projects.find((p) => p.id === item);
    titleOf('projects/*').textContent = project?.name ?? s.projectGone;
    $('project-chats').closest<HTMLElement>('.page-groups')!.hidden = !project;
    if (!project) return;
    fillRows('project-chats', chats.filter((t) => t.projectId === item).map(chatRow), s.projectEmpty);
    fillRows('project-artifacts', answers.filter((a) => a.projectId === item).map(answerRow), s.projectNoArtifacts);
    const pin = $('project-pin');
    pin.setAttribute('aria-pressed', String(!!project.pinned));
    pin.textContent = project.pinned ? s.unpinProject : s.pinProject;
  } else if (section === 'artifacts') {
    const search = $<HTMLInputElement>('artifact-search');
    search.parentElement!.hidden = answers.length < 2;
    const query = answers.length < 2 ? '' : wordsIn(search);
    fillRows('artifact-list', answers.filter((a) => has(query, a.title, a.text)).map(answerRow), query ? s.noMatch : s.artifactsEmpty);
  } else {
    const status: Record<TaskStatus, string> = { draft: s.taskDraft, queued: s.taskQueued, running: s.taskRunning, needs_input: s.taskNeedsInput, ready_for_review: s.taskReady, completed: s.taskCompleted, failed: s.taskFailed, stopped: s.taskStopped };
    const listed = tasksForProject(tasks);
    fillRows('task-list', listed.map((t) => rowOf('task', { label: t.title, description: status[t.status], href: `#tasks/${encodeURIComponent(t.id)}` })), s.tasksEmpty);
    if (!item) return;
    const task = listed.find((t) => t.id === item);
    titleOf('tasks/*').textContent = task?.title ?? s.taskGone;
    $('task-status').textContent = task ? status[task.status] : '';
    $('task-status').closest<HTMLElement>('.page-groups')!.hidden = !task;
    if (task) fillRows('task-artifacts', answers.filter((a) => a.taskId === task.id).map(answerRow), s.taskNoArtifacts);
  }
}

/** Once, when the markup is in the page. */
export function bindWork(theHost: WorkHost, theWords: () => Words): void {
  host = theHost;
  words = theWords;
  const current = async () => (await host.store.projects()).find((p) => p.id === now?.item);
  for (const id of ['projects-search', 'artifact-search']) $(id).addEventListener('input', () => void refreshWork());
  $<HTMLFormElement>('project-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const field = $<HTMLInputElement>('project-name');
    const name = field.value.trim().replace(/\s+/g, ' ').slice(0, 60);
    if (!name) return;
    const id = host.newId();
    await host.saveProject({ id, name, updatedAt: Date.now() });
    field.value = '';
    host.go('projects', id);
  });
  $('project-chat-new').addEventListener('click', () => now && host.newChatIn(now.item));
  $('project-pin').addEventListener('click', async () => {
    const p = await current();
    if (p) await host.saveProject({ ...p, pinned: !p.pinned });
  });
  $('project-delete').addEventListener('click', async () => {
    const p = await current();
    if (p && (await host.deleteProject(p))) host.go('projects');
  });
}

/** Draw a page of one section. `item` is what follows the section in the address: a project's id, `edit/new`. */
export async function showWork(section: WorkSection, item: string): Promise<void> {
  now = { section, item };
  await draw().catch(() => host.say(words().storageFailed));
}
/** Something these pages list has changed, or the language has. */
export const refreshWork = (): Promise<void> => draw().catch(() => undefined);
