import type { Strings } from './strings';
import type { PageStrings } from './page-strings';
import { groupOf, movesFor, tasksForProject, type Task, type TaskGroup } from './task';
import type { TaskData } from './tasks-ui';
import { h } from './render';
import { fillRows, rowOf } from './work';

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
type Words = Strings & PageStrings;
const COLUMNS: readonly TaskGroup[] = ['todo', 'doing', 'needs_you', 'done'];
/** Finished work piles up. The board shows the latest, and the way to the rest. */
const DONE_SHOWN = 10;
const DRAGGED = 'application/x-shamwari-task';

let host: BoardHost;
let words: () => Words;
/** The address the board was opened at, and the project chosen on it since. */
let openedAt = '';
let projectId = '';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const listOf = (g: TaskGroup) => $(`board-${g}`);
const nameOf = (g: TaskGroup, s: Words): string => ({ todo: s.taskOpen, doing: s.taskDoing, needs_you: s.tasksNeedYou, done: s.taskCompleted })[g];

async function move(id: string, to: TaskGroup): Promise<void> {
  const moved = await host.move(id, to);
  await host.redraw();
  if (moved) host.say(words().taskMoved.replace('{where}', nameOf(to, words())));
  // The card is in another column now: stay with it.
  document.querySelector<HTMLElement>(`#task-board [data-task="${CSS.escape(id)}"] select`)?.focus();
}

function card(task: Task, { projects }: TaskData, s: Words): HTMLElement {
  const project = projectId ? '' : projects.find((p) => p.id === task.projectId)?.name;
  const row = rowOf('task', { label: task.title, description: project, href: `#tasks/${encodeURIComponent(task.id)}` });
  row.querySelector('[data-slot="settings-row-icon"]')?.remove();
  const to = movesFor(task);
  const el = h('div', { class: 'page-task', 'data-task': task.id }, row);
  // An executor's task is moved by what the executor reports, never by hand.
  if (!to.length) return el;
  const menu = h('select', { 'aria-label': s.taskMove.replace('{title}', task.title) }, ...to.map((g) => h('option', { value: g }, nameOf(g, s))));
  menu.value = groupOf(task);
  menu.addEventListener('change', () => {
    menu.disabled = true;
    void move(task.id, menu.value as TaskGroup);
  });
  el.append(menu);
  row.draggable = false; // the card is dragged, not its link
  el.draggable = true;
  el.addEventListener('dragstart', (e) => e.dataTransfer?.setData(DRAGGED, task.id));
  return el;
}

/** `item` is what follows `#tasks/board/`: a project's id, or `all`. */
export function drawBoard(item: string, data: TaskData): void {
  const s = words();
  if (openedAt !== item) {
    openedAt = item;
    projectId = item === 'all' ? '' : item;
  }
  if (!data.projects.some((p) => p.id === projectId)) projectId = '';
  const pick = $<HTMLSelectElement>('board-project');
  pick.parentElement!.hidden = !data.projects.length;
  pick.replaceChildren(h('option', { value: '' }, s.allProjects), ...data.projects.map((p) => h('option', { value: p.id }, p.name)));
  pick.value = projectId;
  const tasks = tasksForProject(data.tasks, projectId || undefined);
  for (const g of COLUMNS) {
    const mine = tasks.filter((t) => groupOf(t) === g);
    fillRows(`board-${g}`, (g === 'done' ? mine.slice(0, DONE_SHOWN) : mine).map((t) => card(t, data, s)), s.boardEmpty);
    const column = listOf(g).closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!;
    column.querySelector('h2')!.replaceChildren(`${nameOf(g, s)} `, h('span', { class: 'board-count' }, String(mine.length)));
    // Nothing of a person's own ever stands there, so it is shown only when something does.
    if (g === 'needs_you') column.hidden = !mine.length;
    if (g === 'done') $('board-more').hidden = mine.length <= DONE_SHOWN;
  }
}
/** Another page is open: the next opening starts from its address again. */
export const leaveBoard = (): void => void (openedAt = '');

/** Once, when the markup is in the page. */
export function bindBoard(theHost: BoardHost, theWords: () => Words): void {
  host = theHost;
  words = theWords;
  $('board-project').addEventListener('change', () => {
    projectId = $<HTMLSelectElement>('board-project').value;
    void host.redraw();
  });
  for (const g of COLUMNS.filter((x) => x !== 'needs_you')) {
    const column = listOf(g).closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!;
    const over = (on: boolean) => column.toggleAttribute('data-over', on);
    column.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes(DRAGGED)) return;
      e.preventDefault();
      over(true);
    });
    column.addEventListener('dragleave', (e) => over(column.contains(e.relatedTarget as Node | null)));
    column.addEventListener('drop', (e) => {
      over(false);
      const id = e.dataTransfer?.getData(DRAGGED);
      if (!id) return;
      e.preventDefault();
      if (!listOf(g).querySelector(`[data-task="${CSS.escape(id)}"]`)) void move(id, g);
    });
  }
}
