import { attentionKind } from './task-detail';
import { groupOf, movesFor, tasksForProject, type Task, type TaskGroup } from './task';
import type { TaskData } from './tasks-ui';
import { h } from './render';
import type { Words } from './rows';
import { partOf, taskItem } from './task-item';

/**
 * The board: the same tasks as the lists, side by side by where they stand. It keeps nothing of its own, so the two cannot disagree.
 * Each card has a menu that moves it, which works by touch, keyboard and screen reader; dragging is an extra for a mouse.
 */
export interface BoardHost {
  /** Move a task. False when it could not be moved or saved; the person has been told. */
  move(id: string, to: TaskGroup): Promise<boolean>;
  say(text: string): void;
  redraw(): Promise<void>;
}
const COLUMNS: readonly TaskGroup[] = ['todo', 'doing', 'needs_you', 'done'];
/** Finished work piles up. The board shows the latest, and the way to the rest. */
const DONE_SHOWN = 10;
const DRAGGED = 'application/x-shamwari-task';

let host: BoardHost;
let words: () => Words;
/** The address the board was opened at, the project chosen on it since, and the one shown: none while the chosen one is not here. */
let openedAt = '';
let wanted = '';
let projectId = '';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const nameOf = (g: TaskGroup, s: Words): string => ({ todo: s.taskOpen, doing: s.taskDoing, needs_you: s.tasksNeedYou, done: s.taskCompleted })[g];

/** `from` is the control it was moved with. */
async function move(id: string, to: TaskGroup, from: 'action-menu-button' | 'task-tick'): Promise<void> {
  const moved = await host.move(id, to);
  await host.redraw();
  if (moved) host.say(words().taskMoved.replace('{where}', nameOf(to, words())));
  // The card is in another column now: stay with it.
  document.querySelector<HTMLElement>(`#task-board [data-task="${CSS.escape(id)}"] :is(button[data-slot="${from}"], [data-slot="${from}"] > input)`)?.focus();
}

/** Mzizi's menu, with the columns this task may stand in and a mark on the one it is in. */
function moveMenu(task: Task, s: Words): HTMLElement {
  const menu = partOf('task-menu');
  const label = s.taskMove.replace('{title}', task.title);
  const [button, list] = menu.children as unknown as [HTMLElement, HTMLElement];
  list.id = `move-${task.id}`;
  for (const el of [button, list]) el.setAttribute('aria-label', label);
  list.querySelector('[data-slot="action-menu-title"]')!.textContent = label;
  for (const el of menu.querySelectorAll('button')) el.setAttribute('popovertarget', list.id);
  for (const item of list.querySelectorAll<HTMLElement>('[data-action]')) {
    const to = item.dataset.action as TaskGroup;
    const here = to === groupOf(task);
    item.querySelector('[data-slot="action-menu-text"]')!.textContent = nameOf(to, s);
    item.setAttribute('aria-pressed', String(here));
    if (here) continue;
    item.lastElementChild!.remove(); // the tick
    item.addEventListener('click', () => void move(task.id, to, 'action-menu-button'));
  }
  return h('div', { 'data-slot': 'task-control' }, menu);
}

function card(task: Task, { projects, chats }: TaskData, s: Words): HTMLElement {
  // An executor's task is moved by what the executor reports, never by hand.
  const mine = movesFor(task).length > 0;
  const kind = attentionKind(task, chats);
  const el = taskItem(task, 'card', {
    title: task.title,
    description: task.notes?.trim().replace(/\s+/g, ' '),
    project: projectId ? undefined : projects.find((p) => p.id === task.projectId)?.name,
    tick: mine && s.taskTick.replace('{title}', task.title),
    attention: kind ? { kind, label: kind === "unread" ? s.taskUnread : s.taskAttention } : undefined,
    tone: projects.find((p) => p.id === task.projectId)?.tone,
  });
  if (!mine) return el;
  const box = el.querySelector('input')!;
  box.addEventListener('change', () => {
    box.disabled = true;
    void move(task.id, box.checked ? 'done' : 'todo', 'task-tick');
  });
  el.append(moveMenu(task, s));
  el.querySelector('a')!.draggable = false; // the card is dragged, not its link
  el.draggable = true;
  el.addEventListener('dragstart', (e) => e.dataTransfer?.setData(DRAGGED, task.id));
  return el;
}

function columnOf(g: TaskGroup, tasks: Task[], data: TaskData, s: Words): HTMLElement {
  const column = partOf('task-column');
  column.id = `board-${g}`;
  column.dataset.group = g;
  const title = column.querySelector('h2')!;
  title.id = `board-${g}-name`;
  column.setAttribute('aria-labelledby', title.id);
  title.firstChild!.textContent = `${nameOf(g, s)} `; // the space keeps the number apart for a screen reader
  title.querySelector('[data-slot="task-column-count"]')!.textContent = String(tasks.length);
  const list = column.querySelector('ul')!;
  if (tasks.length) list.append(...(g === 'done' ? tasks.slice(0, DONE_SHOWN) : tasks).map((t) => h('li', {}, card(t, data, s))));
  else list.replaceWith(h('p', { 'data-slot': 'task-column-empty' }, s.boardEmpty));
  if (g === 'done' && tasks.length > DONE_SHOWN) column.append(h('a', { class: 'page-more', href: '#tasks/done' }, s.boardMore));
  return column;
}

/** `item` is what follows `#tasks/board/`: a project's id, or `all`. */
export function drawBoard(item: string, data: TaskData): void {
  const s = words();
  if (openedAt !== item) {
    openedAt = item;
    wanted = item === 'all' ? '' : item;
  }
  projectId = data.projects.some((p) => p.id === wanted) ? wanted : '';
  const pick = $<HTMLSelectElement>('board-project');
  pick.parentElement!.hidden = !data.projects.length;
  pick.replaceChildren(h('option', { value: '' }, s.allProjects), ...data.projects.map((p) => h('option', { value: p.id }, p.name)));
  pick.value = projectId;
  const tasks = tasksForProject(data.tasks, projectId || undefined);
  const columns = COLUMNS.map((g) => [g, tasks.filter((t) => groupOf(t) === g)] as const);
  // Nothing of a person's own ever needs them, so that column stands there only when something does.
  $('task-board').replaceChildren(...columns.filter(([g, list]) => g !== 'needs_you' || list.length).map(([g, list]) => columnOf(g, list, data, s)));
}
/** Another page is open: the next opening starts from its address again. */
export const leaveBoard = (): void => void (openedAt = '');

/** Once, when the markup is in the page. */
export function bindBoard(theHost: BoardHost, theWords: () => Words): void {
  host = theHost;
  words = theWords;
  $('board-project').addEventListener('change', () => {
    wanted = $<HTMLSelectElement>('board-project').value;
    void host.redraw();
  });
  const board = $('task-board');
  const over = (e: DragEvent): HTMLElement | null => (e.target as Element).closest<HTMLElement>('[data-group]:not([data-group="needs_you"])');
  const mark = (column: HTMLElement | null) => {
    for (const el of board.querySelectorAll('[data-group]')) el.toggleAttribute('data-over', el === column);
  };
  board.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes(DRAGGED)) return;
    const column = over(e);
    if (column) e.preventDefault();
    mark(column);
  });
  board.addEventListener('dragleave', (e) => {
    if (!board.contains(e.relatedTarget as Node | null)) mark(null);
  });
  board.addEventListener('drop', (e) => {
    const column = over(e);
    const id = e.dataTransfer?.getData(DRAGGED);
    mark(null);
    if (!id || !column) return;
    e.preventDefault();
    if (!column.querySelector(`[data-task="${CSS.escape(id)}"]`)) void move(id, column.dataset.group as TaskGroup, 'action-menu-button');
  });
}
