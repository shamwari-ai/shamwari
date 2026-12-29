import { bindRepositories, drawRepositories, type RepositoriesHost } from './repositories-ui';
import { PROJECT_ICONS, PROJECT_TONES, projectIcon } from '@bundu/ui/project-icons';
import { h } from './render';
import { iconOf, projectRow, type ProjectLook } from './project-icon';
import type { Project, Store, Thread } from './store';
import { groupOf, type Task } from './task';
import { taskRow, tasksOf, type TaskData } from './tasks-ui';
import { chatCount, fillRows, has, wordsIn, type Words } from './rows';

/**
 * The Projects pages: every project, one project with what is in it, and the form that makes or changes one. Drawn from the rows and
 * cards every page uses (rows.ts), and loaded with them. A project is a name around things that exist without it: its chats, tasks
 * and saved answers say which project they are in, so nothing here keeps a list of its own.
 */
export interface ProjectsHost extends RepositoriesHost {
  store: Pick<Store, 'projects'> & { generation: number };
  newId(): string;
  go(section: 'projects', item?: string): void;
  newChatIn(projectId: string): void;
  /** False when this device could not save it. The person has been told. */
  saveProject(p: Project): Promise<boolean>;
  /** Asks first. False when the person says no. */
  deleteProject(p: Project): Promise<boolean>;
}

let host: ProjectsHost;
let words: () => Words;
/** What follows `#projects/` in the address. */
let open = '';
/** What the form was filled for: once, so nothing that changes meanwhile wipes what is being typed. */
let filledFor = '';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const section = (page: string) => document.querySelector<HTMLElement>(`[data-page="${page}"] [data-slot="profile-section"]`)!;
const heading = (page: string, text: string) => (section(page).querySelector('h2')!.textContent = text);
const wordsOf = (id: string, max: number) => $<HTMLInputElement | HTMLTextAreaElement>(id).value.trim().slice(0, max).trim();
const addressOf = (id: string) => `#projects/${encodeURIComponent(id)}`;

function drawList({ tasks, chats, projects }: TaskData): void {
  const s = words();
  const search = $<HTMLInputElement>('projects-search');
  search.parentElement!.hidden = projects.length < 2;
  const query = projects.length < 2 ? '' : wordsIn(search);
  const about = (p: Project) => {
    const inside = chats.filter((t) => t.projectId === p.id).length;
    const left = tasksOf(tasks, { projectId: p.id }).filter((t) => groupOf(t) !== 'done').length;
    return [chatCount(inside, s), left && s.tasksLeft.replace('{n}', String(left))].filter(Boolean).join(' · ');
  };
  fillRows(
    'project-list',
    projects
      .filter((p) => has(query, p.name, p.purpose))
      .map((p) => projectRow(p, { description: about(p), note: p.pinned ? s.pinned : '' })),
    query ? s.noMatch : s.projectsEmpty,
    query ? undefined : 'project',
  );
}

function drawForm(item: string, projects: Project[]): void {
  const s = words();
  const id = item.split('/')[1]!;
  const project = projects.find((p) => p.id === id);
  heading('projects/edit/*', id === 'new' ? s.newProject : project ? s.editProject : s.projectGone);
  const form = $<HTMLFormElement>('project-form');
  form.hidden = id !== 'new' && !project;
  form.querySelector('[type="submit"]')!.textContent = id === 'new' ? s.createProject : s.saveProject;
  const key = `${host.store.generation} ${item}`;
  if (form.hidden || filledFor === key) return;
  filledFor = key;
  $<HTMLInputElement>('project-name').value = project?.name ?? '';
  $<HTMLTextAreaElement>('project-purpose').value = project?.purpose ?? '';
  $<HTMLAnchorElement>('project-cancel').href = project ? addressOf(project.id) : '#projects';
  kept = { icon: project?.icon, tone: project?.tone };
  toneChosen = !!project;
  drawPicks();
  preview();
}

/** What the project had when the form was filled. A name this version does not know is on no button, and is kept as it was. */
let kept: ProjectLook = {};
/** An icon brings its own colour until the person has chosen one. */
let toneChosen = false;
const picked = (name: 'icon' | 'tone') => $('project-form').querySelector<HTMLInputElement>(`[name="project-${name}"]:checked`);
const look = (): ProjectLook => {
  const icon = picked('icon');
  const tone = picked('tone');
  return { icon: icon ? icon.value || undefined : kept.icon, tone: tone ? tone.value || undefined : kept.tone };
};
const choice = (name: 'icon' | 'tone', value: string, label: string, shown: ProjectLook, checked: boolean) => {
  const input = h('input', { type: 'radio', name: `project-${name}`, value, 'aria-label': label });
  input.checked = checked;
  return h('label', { class: 'page-pick', title: label }, input, iconOf(shown), name === 'tone' && h('span', {}, label));
};
function drawPicks(): void {
  const s = words();
  const fill = (id: string, all: HTMLElement[]) => $(id).replaceChildren($(id).querySelector('legend')!, ...all);
  fill('project-icons', [choice('icon', '', s.projectIconNone, {}, !kept.icon), ...PROJECT_ICONS.map((i) => choice('icon', i.id, i.name, { icon: i.id }, i.id === kept.icon))]);
  fill('project-tones', [
    choice('tone', '', s.projectToneNone, {}, !kept.tone),
    ...PROJECT_TONES.map((t) => choice('tone', t, t[0]!.toUpperCase() + t.slice(1), { tone: t }, t === kept.tone)),
  ]);
}
/** The row as it will stand in every list. */
function preview(): void {
  const s = words();
  const { icon, tone } = look();
  $('project-preview').replaceChildren(
    projectRow({ id: 'new', name: wordsOf('project-name', 60) || s.newProject, icon, tone, updatedAt: 0 }, { description: projectIcon(icon)?.name ?? s.projectIconNone }),
  );
}

function drawOne(item: string, { tasks, chats, projects }: TaskData, extras: Extras): void {
  const s = words();
  const project = projects.find((p) => p.id === item);
  heading('projects/*', project?.name ?? s.projectGone);
  if (project) section('projects/*').querySelector('h2')!.prepend(iconOf(project));
  const about = section('projects/*').querySelector<HTMLElement>('[data-slot="profile-section-description"]')!;
  about.textContent = project?.purpose ?? '';
  about.hidden = !project?.purpose;
  $('project-chats').closest<HTMLElement>('.page-groups')!.hidden = !project;
  if (!project) return;
  const mine = tasksOf(tasks, { projectId: item });
  const row = (t: Task) => taskRow(t, projects, {});
  // What waits for the person first, then what they have begun, then the rest: the order of the Tasks page.
  const left = (['needs_you', 'doing', 'todo'] as const).flatMap((g) => mine.filter((t) => groupOf(t) === g));
  fillRows('project-tasks', left.map(row), mine.length ? s.tasksAllDone : s.projectNoTasks);
  const done = mine.filter((t) => groupOf(t) === 'done');
  fillRows('project-done', done.map(row), '');
  $('project-done').closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!.hidden = !done.length;
  $<HTMLAnchorElement>('project-board').href = `#tasks/board/${encodeURIComponent(item)}`;
  $<HTMLAnchorElement>('project-task-new').href = `#tasks/edit/new/project/${encodeURIComponent(item)}`;
  fillRows('project-chats', chats.filter((t) => t.projectId === item).map((t) => extras.chatRow(t)), s.projectEmpty);
  fillRows('project-artifacts', extras.answers(item), s.projectNoArtifacts);
  drawRepositories(project);
  $<HTMLAnchorElement>('project-edit').href = `#projects/edit/${encodeURIComponent(item)}`;
  const pin = $('project-pin');
  pin.setAttribute('aria-pressed', String(!!project.pinned));
  pin.textContent = project.pinned ? s.unpinProject : s.pinProject;
}

interface Extras {
  chatRow(t: Thread): HTMLElement;
  /** The saved answers of a project, as rows. */
  answers(projectId: string): HTMLElement[];
}
/** Draw the page at an address: `''`, `edit/new`, `edit/<id>` or `<id>`. */
export function drawProjects(item: string, data: TaskData, extras: Extras): void {
  open = item;
  const form = item.startsWith('edit/');
  if (!form) filledFor = '';
  if (form) drawForm(item, data.projects);
  else if (item) drawOne(item, data, extras);
  else drawList(data);
}

/** Once, when the markup is in the page. */
export function bindProjects(theHost: ProjectsHost, theWords: () => Words, redraw: () => Promise<void>): void {
  host = theHost;
  words = theWords;
  /** Read again before it is changed: another tab may have changed it. */
  const current = async (id: string) => (await host.store.projects()).find((p) => p.id === id);
  $('projects-search').addEventListener('input', () => void redraw());
  const form = $<HTMLFormElement>('project-form');
  form.addEventListener('input', (e) => {
    const field = e.target as HTMLInputElement;
    if (field.name === 'project-tone') toneChosen = true;
    if (field.name === 'project-icon' && !toneChosen) {
      const own = projectIcon(field.value)?.tone ?? '';
      form.querySelector<HTMLInputElement>(`[name="project-tone"][value="${own}"]`)!.checked = true;
    }
    preview();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const save = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    const name = wordsOf('project-name', 60).replace(/\s+/g, ' ');
    if (save.disabled || !name) return;
    save.disabled = true;
    try {
      const asked = open.split('/')[1]!;
      const gen = host.store.generation;
      const before = asked === 'new' ? { id: host.newId() } : await current(asked);
      if (!before || gen !== host.store.generation) return;
      const { purpose: _, icon: __, tone: ___, ...rest } = before as Project;
      const { icon, tone } = look();
      const purpose = wordsOf('project-purpose', 300);
      // Not saved: the words stay in the form.
      if (await host.saveProject({ ...rest, name, ...(purpose && { purpose }), ...(icon && { icon }), ...(tone && { tone }) })) host.go('projects', before.id);
    } finally {
      save.disabled = false;
    }
  });
  bindRepositories(host, words);
  $('project-chat-new').addEventListener('click', () => host.newChatIn(open));
  $('project-pin').addEventListener('click', async () => {
    const p = await current(open);
    if (p) await host.saveProject({ ...p, pinned: !p.pinned });
  });
  $('project-delete').addEventListener('click', async () => {
    const p = await current(open);
    if (p && (await host.deleteProject(p))) host.go('projects');
  });
}
