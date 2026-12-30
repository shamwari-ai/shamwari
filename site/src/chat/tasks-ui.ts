import type { Store, Thread, Project } from './store';
import { createTask, editTask, findTasks, groupOf, movesFor, moveTask, tasksForProject, type Task, type TaskGroup, type TaskStatus } from './task';
import { bindBoard, drawBoard, leaveBoard } from './board-ui';
import { h, plainText } from './render';
import { attentionKind, taskNeighbours, swipeDirection } from './task-detail';
import { fillRows, type Words } from './rows';
import { taskItem } from './task-item';

/**
 * The Tasks pages: what a person has to do, what is done, one task, and the form that writes one. Drawn from the rows and cards
 * every page uses (rows.ts), and loaded with them. The saved transcript is a read-only projection of the task chat; replies use the existing chat composer.
 * Task records remain device-local and do not imply cloud execution. What may follow what is in task.ts.
 */
export interface TasksHost {
  store: Pick<Store, 'tasks' | 'putTask' | 'removeTask' | 'durable'> & { generation: number };
  whenOf(at: number): string;
  say(text: string): void;
  newId(): string;
  openChat(id: string, initial?: Thread): Promise<void>;
  thread(): Thread;
  inChat(): boolean;
  go(section: 'chat' | 'tasks' | 'projects', item?: string): void;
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

/** One task: a box to tick where a person may finish it, and the way to its page. */
export function taskRow(task: Task, projects: Project[], opts: { project?: boolean; chats?: Thread[] } = { project: true }): HTMLElement {
  const s = words();
  const mine = movesFor(task).length > 0;
  const look = projects.find((p) => p.id === task.projectId);
  const project = opts.project ? look?.name : undefined;
  const summary = task.notes?.trim().replace(/\s+/g, ' ');
  const kind = attentionKind(task, opts.chats ?? []);
  const row = taskItem(task, 'row', {
    title: task.title,
    // `open`, `doing` and `completed` are the names of the lists they stand in.
    state: !mine && statusWord(task.status, s),
    project,
    description: summary,
    when: host.whenOf(task.completedAt ?? task.updatedAt),
    tick: mine && s.taskTick.replace('{title}', task.title),
    attention: kind ? { kind, label: kind === "unread" ? s.taskUnread : s.taskAttention } : undefined,
    tone: look?.tone,
  });
  const box = row.querySelector('input');
  box?.addEventListener('change', async () => {
    const near = (row.nextElementSibling ?? row.previousElementSibling)?.querySelector('a')?.getAttribute('href');
    const page = row.closest('[data-panel], #side-panel');
    box.disabled = true;
    const saved = await change(task.id, (t) => moveTask(t, box.checked ? 'done' : 'todo', Date.now()));
    if (saved && host.store.durable) host.say(box.checked ? s.taskNowDone : s.taskNowOpen);
    await redraw();
    // The row has gone to the other list: carry on from the one beside it, not from the top of the page.
    const next = near && page?.querySelector<HTMLElement>(`[data-page]:not([hidden]) [data-task]:has(a[href="${near}"]) input`);
    (next || page?.querySelector<HTMLElement>('h1, #panel-title'))?.focus({ preventScroll: true });
  });
  return row;
}

/** The tasks of one chat or one project, for a page or panel that shows them beside something else. */
export const tasksOf = (tasks: Task[], where: Pick<Task, 'projectId' | 'threadId'>): Task[] =>
  tasksForProject(tasks, where.projectId).filter((t) => !where.threadId || t.threadId === where.threadId);

function drawLists({ tasks, projects, chats }: TaskData): void {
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
    fillRows(`task-${g}`, list.map((t) => taskRow(t, projects, { project: true, chats })), query ? s.noMatch : all.length ? s.tasksAllDone : s.tasksEmpty, all.length ? undefined : 'mark-done');
    groupOn(`task-${g}`, list.length > 0 || (none && g === 'todo'));
  }
  fillRows('task-finished', all.filter((t) => groupOf(t) === 'done').map((t) => taskRow(t, projects, { project: true, chats })), s.tasksNoneDone, 'mark-done');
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
  $('task-transcript').replaceChildren();
  if (!task) return;
  const neighbours = taskNeighbours(tasks, task);
  for (const [id, next] of [['task-previous', neighbours.previous], ['task-next', neighbours.next]] as const) {
    const link = $<HTMLAnchorElement>(id);
    link.hidden = !next;
    if (next) link.href = `#tasks/${encodeURIComponent(next.id)}`;
    else link.removeAttribute('href');
  }
  $('task-navigation').hidden = !neighbours.previous && !neighbours.next;
  $('task-status').textContent = statusWord(task.status, s);
  $('task-in').textContent = projects.find((p) => p.id === task.projectId)?.name ?? s.noProject;
  $('task-words').textContent = task.notes ?? '';
  groupOn('task-words', !!task.notes);
  const conversation = chats.find((chat) => chat.id === task.id);
  // The chat may have a more recent saved reply than the task metadata itself.
  $('task-updated').textContent = s.taskUpdated.replace('{when}', host.whenOf(Math.max(task.updatedAt, conversation?.updatedAt ?? 0)));
  $('task-conversation').textContent = conversation ? s.taskContinueChat : s.taskOpenChat;
  // This is the task's saved conversation, not inferred execution events or the source chat.
  const transcript = $('task-transcript');
  if (conversation?.messages.length) {
    const messages = conversation.messages;
    const template = $<HTMLTemplateElement>('task-message-template');
    const row = (message: Thread['messages'][number]) => {
      const node = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
      const assistant = message.role === 'assistant';
      node.dataset.from = assistant ? 'assistant' : 'me';
      node.querySelector('[data-slot="message-name"]')!.textContent = assistant ? s.shamwari : s.you;
      node.querySelector('[data-slot="message-text"]')!.textContent = plainText(message.answer?.text ?? message.text);
      node.querySelector('time')!.textContent = host.whenOf(message.at);
      const attachments = node.querySelector('[data-slot="message-attachments"]')!;
      if (message.attachments?.length) attachments.replaceChildren(...message.attachments.map((attachment) => h('span', {}, attachment.name)));
      else attachments.remove();
      return node;
    };
    const earlier = messages.slice(0, -8);
    if (earlier.length) transcript.append(h('details', {}, h('summary', {}, s.taskEarlierMessages.replace('{n}', String(earlier.length))), ...earlier.map(row)));
    transcript.append(...messages.slice(-8).map(row));
  } else transcript.append(h('p', { class: 'page-empty' }, s.taskNoConversation));
  const chat = chats.find((c) => c.id === task.threadId);
  fillRows('task-chat', chat ? [extras.chatRow(chat)] : [], '');
  groupOn('task-chat', !!chat);
  const answers = extras.answers(task.id);
  fillRows('task-artifacts', answers, '');
  groupOn('task-artifacts', answers.length > 0);
  const group = groupOf(task);
  const mine = movesFor(task).length > 0;
  $('task-delete').hidden = !mine;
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
  // Horizontal task navigation is additive: keyboard and touch users have the same links.
  const detail = document.querySelector<HTMLElement>('[data-page="tasks/*"]')!;
  let swipe: { id: number; x: number; y: number; task: string; gen: number } | undefined;
  detail.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.pointerType !== 'touch' || !(event.target instanceof Element) ||
      event.target.closest('a,button,input,textarea,select,summary,[contenteditable]')) return;
    swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, task: open, gen: host.store.generation };
  });
  detail.addEventListener('pointercancel', () => { swipe = undefined; });
  detail.addEventListener('pointerup', (event) => {
    const start = swipe;
    swipe = undefined;
    if (!start || start.id !== event.pointerId || start.task !== open || start.gen !== host.store.generation) return;
    const direction = swipeDirection(event.clientX - start.x, event.clientY - start.y);
    if (!direction) return;
    const link = $<HTMLAnchorElement>(direction === 'next' ? 'task-next' : 'task-previous');
    if (!link.hidden && link.hasAttribute('href')) link.click();
  });
  const openConversation = async (useInstructions: boolean) => {
    const [id, gen, hash] = [open, host.store.generation, location.hash];
    try {
      const tasks = await host.store.tasks();
      const task = tasks.find((item) => item.id === id);
      if (!task || gen !== host.store.generation || id !== open || hash !== location.hash) return;
      const composer = $<HTMLTextAreaElement>('q');
      const source = host.thread();
      // A new, unsent standalone chat has no history entry to return to. Keep
      // its draft on screen rather than hide it in a thread the user cannot reopen.
      if (source.id !== id && !source.messages.length && composer.value.trim() && !tasks.some((item) => item.id === source.id)) {
        host.go('chat');
        host.say(words().taskDraftPending);
        composer.focus({ preventScroll: true });
        return;
      }
      // Use a stable ID within the active account's store, and start with no
      // project repository context, tools, or messages from the source chat.
      await host.openChat(id, { id, title: task.title, updatedAt: Date.now(), messages: [], place: 'device' });
      if (!useInstructions || gen !== host.store.generation || host.thread().id !== id || !host.inChat()) return;
      const brief = [task.title, task.notes?.trim()].filter(Boolean).join('\n\n');
      const draft = composer.value.trimEnd();
      // The person reviews the editable text and sends it through the normal composer.
      if (!draft.endsWith(brief)) composer.value = draft ? `${draft}\n\n${brief}` : brief;
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      composer.focus({ preventScroll: true });
    } catch {
      host.say(words().taskChatUnavailable);
    }
  };
  $('task-conversation').addEventListener('click', () => void openConversation(false));
  $('task-use-instructions').addEventListener('click', () => void openConversation(true));
  $('task-delete').addEventListener('click', async () => {
    const [id, gen] = [open, host.store.generation];
    if (!confirm(words().deleteTaskConfirm)) return;
    try {
      const task = (await host.store.tasks()).find((item) => item.id === id);
      if (!task || gen !== host.store.generation || id !== open || !movesFor(task).length) return;
      await host.store.removeTask(id);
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
