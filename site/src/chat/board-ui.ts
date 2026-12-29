import { groupOf, movesFor, tasksForProject, type Task, type TaskGroup } from './task';
import { taskItem, type TaskData } from './tasks-ui';
import { h } from './render';
import { copyOf, type Words } from './rows';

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
const columnOf = (g: TaskGroup) => $(`board-${g}`);
const nameOf = (g: TaskGroup, s: Words): string => ({ todo: s.taskOpen, doing: s.taskDoing, needs_you: s.tasksNeedYou, done: s.taskCompleted })[g];

async function move(id: string, to: TaskGroup): Promise<void> {
  const moved = await host.move(id, to);
  await host.redraw();
  if (moved) host.say(words().taskMoved.replace('{where}', nameOf(to, words())));
  // The card is in another column now: stay with it.
  document.querySelector<HTMLElement>(`#task-board [data-task="${CSS.escape(id)}"] [data-slot="action-menu-button"]`)?.focus();
}

function card(task: Task, { projects }: TaskData, s: Words): HTMLElement {
  const to = movesFor(task);
  const el = taskItem(task, false, { project: projectId ? '' : projects.find((p) => p.id === task.projectId)?.name });
  el.dataset.look = 'card';
  // An executor's task is moved by what the executor reports, never by hand.
  if (!to.length) return el;
  const control = copyOf('move');
  const [button, list] = [control.querySelector('button')!, control.querySelector<HTMLElement>('[popover]')!];
  list.id = `move-${task.id}`;
  for (const part of [button, list]) part.setAttribute('aria-label', s.taskMove.replace('{title}', task.title));
  control.querySelectorAll('[popovertarget]').forEach((b) => b.setAttribute('popovertarget', list.id));
  list.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((b) => {
    const group = b.dataset.action as TaskGroup;
    if (group === groupOf(task) || !to.includes(group)) return b.remove();
    b.addEventListener('click', () => {
      button.disabled = true;
      void move(task.id, group);
    });
  });
  el.append(control);
  el.querySelector('a')!.draggable = false; // the card is dragged, not its link
  el.draggable = true;
  el.addEventListener('dragstart', (e) => e.dataTransfer?.setData(DRAGGED, task.id));
  return el;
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
  for (const g of COLUMNS) {
    const mine = tasks.filter((t) => groupOf(t) === g);
    const column = columnOf(g);
    const cards = (g === 'done' ? mine.slice(0, DONE_SHOWN) : mine).map((t) => card(t, data, s));
    column.querySelector('ul')!.replaceChildren(...(cards.length ? cards : [h('p', { 'data-slot': 'task-column-empty' }, s.boardEmpty)]).map((el) => h('li', {}, el)));
    column.querySelector('[data-slot="task-column-count"]')!.textContent = String(mine.length);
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
    wanted = $<HTMLSelectElement>('board-project').value;
    void host.redraw();
  });
  for (const g of COLUMNS.filter((x) => x !== 'needs_you')) {
    const column = columnOf(g);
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
      if (!column.querySelector(`[data-task="${CSS.escape(id)}"]`)) void move(id, g);
    });
  }
}
