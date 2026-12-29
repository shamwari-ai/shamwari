import type { Store, Thread, Project } from './store';
import { createTask, editTask, findTasks, groupOf, movesFor, moveTask, tasksForProject, type Task, type TaskGroup, type TaskStatus } from './task';
import { bindBoard, drawBoard, leaveBoard } from './board-ui';
import type { TaskState } from '@bundu/ui/app/task-state';
import { h } from './render';
import { copyOf, fillRows, type Words } from './rows';

/**
 * The Tasks pages: what a person has to do, what is done, one task, and the form that writes one. Drawn from the rows and cards
 * every page uses (rows.ts), and loaded with them. A task is kept on this device like a chat, through the same store, and nothing
 * here sends it anywhere. What may follow what is in task.ts.
 */
export interface TasksHost {
  store: Pick<Store, 'tasks' | 'putTask' | 'removeTask' | 'durable'> & { generation: number };
  whenOf(at: number): string;
  say(text: string): void;
  newId(): string;
  go(section: 'tasks' | 'projects', item?: string): void;
}
export interface TaskData {
  tasks: Task[];
  chats: Thread[];
  projects: Project[];
}

let host: TasksHost;
let words: () => Words;
let redraw: () => Promise<void>;
/** The task whose page is open, or the address of the form. */
let open = '';
/** What the form was filled for. It is filled once, so a chat answered meanwhile does not wipe what is being typed. */
let filledFor = '';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const groupOn = (id: string, shown: boolean) => ($(id).closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!.hidden = !shown);
const heading = (page: string, text: string) => (document.querySelector(`[data-page="${page}"] [data-slot="profile-section"] > h2`)!.textContent = text);
const statusWord = (status: TaskStatus, s: Words): string =>
  ({ open: s.taskOpen, doing: s.taskDoing, draft: s.taskDraft, queued: s.taskQueued, running: s.taskRunning, needs_input: s.taskNeedsInput, ready_for_review: s.taskReady, completed: s.taskCompleted, failed: s.taskFailed, stopped: s.taskStopped })[status];

/** Read it again before changing it: another tab may have. Null when it is gone or was not saved. */
async function change(id: string, how: (t: Task) => Task): Promise<Task | null> {
  const gen = host.store.generation;
  try {
    const task = (await host.store.tasks()).find((t) => t.id === id);
    if (!task || gen !== host.store.generation) return null;
    return await keep(how(task));
  } catch {
    host.say(words().taskNotSaved);
    return null;
  }
}
async function keep(task: Task): Promise<Task> {
  await host.store.putTask(task);
  if (!host.store.durable) host.say(words().taskNotSaved);
  return task;
}

/** Mzizi's name for where a task stands. */
const stateOf: Record<TaskStatus, TaskState> = { open: 'todo', doing: 'running', draft: 'todo', queued: 'queued', running: 'running', needs_input: 'needs-input', ready_for_review: 'review', completed: 'done', failed: 'failed', stopped: 'stopped' };
/** Mzizi's task, copied and filled. `tick`: with a box in place of its picture. What is not given is not drawn. */
export function taskItem(task: Task, tick: boolean, about: { state?: string | false; project?: string | false; when?: string }): HTMLElement {
  const state = stateOf[task.status];
  const el = copyOf(tick ? 'task' : state);
  el.dataset.state = state;
  el.dataset.task = task.id;
  el.querySelector('a')!.setAttribute('href', `#tasks/${encodeURIComponent(task.id)}`);
  el.querySelector('[data-slot="task-title"]')!.textContent = task.title;
  for (const part of ['state', 'project', 'when'] as const) {
    const line = el.querySelector(`[data-slot="task-${part}"]`);
    if (about[part]) line!.textContent = `${about[part]} `;
    else line?.remove();
  }
  if (!Object.values(about).some(Boolean)) el.querySelector('[data-slot="task-about"]')!.remove();
  return el;
}

/** One task: a box to tick where a person may finish it, and the way to its page. */
export function taskRow(task: Task, projects: Project[], opts: { project?: boolean } = { project: true }): HTMLElement {
  const s = words();
  const mine = movesFor(task).length > 0;
  const row = taskItem(task, mine, {
    // `open`, `doing` and `completed` are the names of the lists they stand in.
    state: !mine && statusWord(task.status, s),
    project: opts.project && projects.find((p) => p.id === task.projectId)?.name,
    when: host.whenOf(task.completedAt ?? task.updatedAt),
  });
  if (!mine) return row;
  const box = row.querySelector('input')!;
  box.checked = groupOf(task) === 'done';
  box.setAttribute('aria-label', s.taskTick.replace('{title}', task.title));
  box.addEventListener('change', async () => {
    const near = ((row.nextElementSibling ?? row.previousElementSibling) as HTMLElement | null)?.dataset.task;
    const page = row.closest('[data-panel], #side-panel');
    box.disabled = true;
    const saved = await change(task.id, (t) => moveTask(t, box.checked ? 'done' : 'todo', Date.now()));
    if (saved && host.store.durable) host.say(box.checked ? s.taskNowDone : s.taskNowOpen);
    await redraw();
    // The row has gone to the other list: carry on from the one beside it, not from the top of the page.
    const next = near && page?.querySelector<HTMLElement>(`[data-page]:not([hidden]) [data-task="${CSS.escape(near)}"] input`);
    (next || page?.querySelector<HTMLElement>('h1, #panel-title'))?.focus({ preventScroll: true });
  });
  return row;
}

/** The tasks of one chat or one project, for a page or panel that shows them beside something else. */
export const tasksOf = (tasks: Task[], where: Pick<Task, 'projectId' | 'threadId'>): Task[] =>
  tasksForProject(tasks, where.projectId).filter((t) => !where.threadId || t.threadId === where.threadId);

function drawLists({ tasks, projects }: TaskData): void {
  const s = words();
  const all = tasksForProject(tasks);
  const search = $<HTMLInputElement>('tasks-search');
  search.parentElement!.hidden = all.length < 2;
  const query = all.length < 2 ? '' : search.value.trim();
  const found = findTasks(all, query);
  const of = (g: TaskGroup) => found.filter((t) => groupOf(t) === g);
  // A search looks through what is done as well: somebody looking for a task may not remember finishing it.
  const groups = (['needs_you', 'doing', 'todo', 'done'] as const).map((g) => [g, g === 'done' && !query ? [] : of(g)] as const);
  const none = groups.every(([, list]) => !list.length);
  for (const [g, list] of groups) {
    fillRows(`task-${g}`, list.map((t) => taskRow(t, projects)), query ? s.noMatch : all.length ? s.tasksAllDone : s.tasksEmpty, all.length ? undefined : 'done');
    groupOn(`task-${g}`, list.length > 0 || (none && g === 'todo'));
  }
  fillRows('task-finished', all.filter((t) => groupOf(t) === 'done').map((t) => taskRow(t, projects)), s.tasksNoneDone, 'done');
}

function drawForm(item: string, { tasks, chats, projects }: TaskData): void {
  const s = words();
  const [, id, kind, from = ''] = item.split('/') as [string, string, string?, string?];
  const isNew = id === 'new';
  const task = tasks.find((t) => t.id === id);
  heading('tasks/edit/*', isNew ? s.newTask : task ? s.editTask : s.taskGone);
  const form = $<HTMLFormElement>('task-form');
  form.hidden = !isNew && !task;
  const key = `${host.store.generation} ${item}`;
  if (form.hidden || filledFor === key) return;
  filledFor = key;
  const project = $<HTMLSelectElement>('task-project');
  project.replaceChildren(h('option', { value: '' }, s.noProject), ...projects.map((p) => h('option', { value: p.id }, p.name)));
  const wanted = isNew ? (kind === 'project' ? from : kind === 'chat' ? chats.find((c) => c.id === from)?.projectId : '') : task?.projectId;
  project.value = projects.some((p) => p.id === wanted) ? wanted! : '';
  for (const el of [project, form.querySelector<HTMLElement>('label[for="task-project"]')!]) el.hidden = !projects.length;
  $<HTMLInputElement>('task-title').value = task?.title ?? '';
  $<HTMLTextAreaElement>('task-notes').value = task?.notes ?? '';
}

function drawOne(item: string, { tasks, chats, projects }: TaskData, extras: { chatRow(t: Thread): HTMLElement; answers(taskId: string): HTMLElement[] }): void {
  const s = words();
  const task = tasks.find((t) => t.id === item);
  heading('tasks/*', task?.title ?? s.taskGone);
  $('task-status').closest<HTMLElement>('.page-groups')!.hidden = !task;
  if (!task) return;
  $('task-status').textContent = statusWord(task.status, s);
  $('task-in').textContent = projects.find((p) => p.id === task.projectId)?.name ?? s.noProject;
  $('task-words').textContent = task.notes ?? '';
  groupOn('task-words', !!task.notes);
  const chat = chats.find((c) => c.id === task.threadId);
  fillRows('task-chat', chat ? [extras.chatRow(chat)] : [], '');
  groupOn('task-chat', !!chat);
  const answers = extras.answers(task.id);
  fillRows('task-artifacts', answers, '');
  groupOn('task-artifacts', answers.length > 0);
  const group = groupOf(task);
  const mine = movesFor(task).length > 0;
  const finish = $('task-finish');
  finish.hidden = !mine;
  finish.textContent = group === 'done' ? s.taskReopen : s.taskFinish;
  const start = $('task-start');
  start.hidden = !mine || group === 'done';
  start.textContent = group === 'doing' ? s.taskPause : s.taskStart;
  $<HTMLAnchorElement>('task-edit').href = `#tasks/edit/${encodeURIComponent(task.id)}`;
}

/** Draw the page at an address: `''`, `board/all`, `board/<project>`, `done`, `edit/new`, `edit/<id>` or `<id>`. */
export function drawTasks(item: string, data: TaskData, extras: Parameters<typeof drawOne>[2]): void {
  open = item;
  const form = item.startsWith('edit/');
  if (!form) filledFor = '';
  const board = item.startsWith('board/');
  if (!board) leaveBoard();
  if (form) drawForm(item, data);
  else if (board) drawBoard(item.slice('board/'.length), data);
  else if (item && item !== 'done') drawOne(item, data, extras);
  else drawLists(data);
}

/** Once, when the markup is in the page. */
export function bindTasks(theHost: TasksHost, theWords: () => Words, theRedraw: () => Promise<void>): void {
  host = theHost;
  words = theWords;
  redraw = theRedraw;
  bindBoard({ say: (text) => host.say(text), redraw, move: async (id, to) => !!(await change(id, (t) => moveTask(t, to, Date.now()))) }, words);
  $('tasks-search').addEventListener('input', () => void redraw());
  const move = async (to: (t: Task) => TaskGroup) => {
    if (await change(open, (t) => moveTask(t, to(t), Date.now()))) await redraw();
  };
  $('task-finish').addEventListener('click', () => void move((t) => (groupOf(t) === 'done' ? 'todo' : 'done')));
  $('task-start').addEventListener('click', () => void move((t) => (groupOf(t) === 'doing' ? 'todo' : 'doing')));
  $('task-delete').addEventListener('click', async () => {
    if (!confirm(words().deleteTaskConfirm)) return;
    try {
      await host.store.removeTask(open);
      host.go('tasks');
    } catch {
      host.say(words().taskNotSaved);
    }
  });
  const form = $<HTMLFormElement>('task-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const save = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    const title = $<HTMLInputElement>('task-title').value;
    if (save.disabled || !title.trim()) return;
    save.disabled = true;
    const rest = { notes: $<HTMLTextAreaElement>('task-notes').value, projectId: $<HTMLSelectElement>('task-project').value };
    const [, id, kind, from] = open.split('/') as [string, string, string?, string?];
    const now = Date.now();
    try {
      if (id === 'new') {
        const made = createTask(host.newId(), title, now, { threadId: kind === 'chat' ? from : undefined });
        if (made) await keep(editTask(made, rest, now));
        // Back to where it was asked for.
        if (kind === 'project' && from) host.go('projects', from);
        else host.go('tasks');
      } else if (await change(id, (t) => editTask(t, { title, ...rest }, now))) host.go('tasks', id);
    } catch {
      host.say(words().taskNotSaved); // the words stay in the form
    } finally {
      save.disabled = false;
    }
  });
}
