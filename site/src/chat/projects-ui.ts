import { bindRepositories, drawRepositories, type RepositoriesHost } from './repositories-ui';
import { projectIcon, projectIcons } from './project-icons-catalog';
import { h } from './render';
import { iconOf, projectPalettes, projectRow, type ProjectLook } from './project-icon';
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
  attachChat(chatId: string, projectId: string): Promise<void>;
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
  $<HTMLTextAreaElement>('project-instructions').value = project?.instructions ?? '';
  $<HTMLAnchorElement>('project-cancel').href = project ? addressOf(project.id) : '#projects';
  kept = { icon: project?.icon, tone: project?.tone };
  toneChosen = !!project;
  drawPicks();
  preview();
}

/** Unknown saved choices are kept until the person picks a replacement. */
let kept: ProjectLook = {};
let toneChosen = false;

function drawPicks(): void {
  const s = words();
  const labelOf = (tone: string) => tone[0]!.toUpperCase() + tone.slice(1);
  const fill = (id: string, all: HTMLElement[]) => $(id).replaceChildren($(id).querySelector('legend')!, ...all);
  const choose = (name: keyof ProjectLook, value: string | undefined, label: string, mark: SVGElement | HTMLElement) => {
    const button = h('button', { type: 'button', class: 'page-pick', 'aria-label': label, 'aria-pressed': String(kept[name] === value), 'data-choice': value ?? '', title: label }, mark);
    button.addEventListener('click', () => {
      kept[name] = value;
      if (name === 'tone') toneChosen = true;
      else if (!toneChosen) kept.tone = projectIcon(value)?.tone;
      for (const group of ['icon', 'tone'] as const) {
        $(group === 'icon' ? 'project-icons' : 'project-tones').querySelectorAll<HTMLButtonElement>('button').forEach((option) => {
          option.setAttribute('aria-pressed', String(option.dataset.choice === (kept[group] ?? '')));
        });
      }
      preview();
    });
    return button;
  };
  const swatch = (tone?: string) => h('span', { class: 'project-swatch', 'data-tone': tone, 'aria-hidden': 'true' });
  fill('project-icons', [
    choose('icon', undefined, s.projectIconNone, iconOf({})),
    ...projectIcons.map((icon) => choose('icon', icon.id, icon.name, iconOf({ icon: icon.id }))),
  ]);
  fill('project-tones', [
    choose('tone', undefined, s.projectToneNone, swatch()),
    ...projectPalettes.map((palette, index) => h('div', { class: 'project-palette', role: 'group', 'aria-label': s.projectPalettes[index] },
      h('p', {}, s.projectPalettes[index]),
      ...palette.map((tone) => choose('tone', tone, labelOf(tone), swatch(tone))),
    )),
  ]);
}
/** The row as it will stand in every list. */
function preview(): void {
  const s = words();
  const { icon, tone } = kept;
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
  $('project-instructions-text').textContent = project?.instructions ?? '';
  $('project-instructions-card').closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!.hidden = !project?.instructions;
  $('project-chats').closest<HTMLElement>('.page-groups')!.hidden = !project;
  if (!project) return;
  const mine = tasksOf(tasks, { projectId: item });
  const row = (t: Task) => taskRow(t, projects, { chats });
  // What waits for the person first, then what they have begun, then the rest: the order of the Tasks page.
  const left = (['needs_you', 'doing', 'todo'] as const).flatMap((g) => mine.filter((t) => groupOf(t) === g));
  fillRows('project-tasks', left.map(row), mine.length ? s.tasksAllDone : s.projectNoTasks);
  const done = mine.filter((t) => groupOf(t) === 'done');
  fillRows('project-done', done.map(row), '');
  $('project-done').closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!.hidden = !done.length;
  $<HTMLAnchorElement>('project-board').href = `#tasks/board/${encodeURIComponent(item)}`;
  $<HTMLAnchorElement>('project-task-new').href = `#tasks/edit/new/project/${encodeURIComponent(item)}`;
  fillRows('project-chats', chats.filter((t) => t.projectId === item).map((t) => extras.chatRow(t)), s.projectEmpty);
  const attach = $<HTMLSelectElement>('project-chat-select');
  const selected = attach.value;
  const candidates = chats.filter((chat) => !chat.projectId && chat.messages.length);
  attach.replaceChildren(h('option', { value: '' }, s.chooseExistingChat), ...candidates.map((chat) => h('option', { value: chat.id }, chat.title || '…')));
  attach.value = candidates.some((chat) => chat.id === selected) ? selected : '';
  $('project-chat-attach').hidden = !candidates.length;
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
  if (open !== item) {
    $<HTMLDetailsElement>('project-chat-attach').open = false;
    $('project-instructions-note').textContent = '';
  }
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
  $('project-name').addEventListener('input', preview);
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
      const { purpose: _, icon: __, tone: ___, instructions: ____, ...rest } = before as Project;
      const { icon, tone } = kept;
      const purpose = wordsOf('project-purpose', 300);
      const instructions = wordsOf('project-instructions', 4000);
      // Not saved: the words stay in the form.
      if (await host.saveProject({ ...rest, name, ...(purpose && { purpose }), ...(instructions && { instructions }), ...(icon && { icon }), ...(tone && { tone }) })) host.go('projects', before.id);
    } finally {
      save.disabled = false;
    }
  });
  bindRepositories(host, words);
  $('project-instructions-copy').addEventListener('click', async () => {
    const [id, gen] = [open, host.store.generation];
    const instructions = $('project-instructions-text').textContent;
    if (!instructions) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(instructions);
      copied = true;
    } catch {
      // Clipboard permission may be unavailable. The instructions remain selectable.
    } finally {
      if (id === open && gen === host.store.generation) $('project-instructions-note').textContent = copied ? words().projectInstructionsCopied : words().projectInstructionsCopyFailed;
    }
  });
  $('project-chat-new').addEventListener('click', () => host.newChatIn(open));
  $('project-chat-attach-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const select = $<HTMLSelectElement>('project-chat-select');
    if (!select.value || !open) return;
    await host.attachChat(select.value, open);
  });
  $('project-pin').addEventListener('click', async () => {
    const p = await current(open);
    if (p) await host.saveProject({ ...p, pinned: !p.pinned });
  });
  $('project-delete').addEventListener('click', async () => {
    const p = await current(open);
    if (p && (await host.deleteProject(p))) host.go('projects');
  });
}
