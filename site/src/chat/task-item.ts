import type { TaskAttention, TaskState } from '@bundu/ui/app/task-state';
import type { Task, TaskStatus } from './task';

/**
 * One task as Mzizi draws it (@bundu/ui TaskItem), a row in a list or a card on the board: copied from the `work-rows` template and
 * filled. What is not given is taken out.
 */
export interface TaskWords {
  title: string;
  /** Only where the list it stands in does not say it already. */
  state?: string | false;
  project?: string;
  when?: string;
  /** Names the box to tick. Without it, a picture of the state stands there. */
  tick?: string | false;
  description?: string;
  attention?: TaskAttention;
  tone?: string;
}
const STATES: Record<TaskStatus, TaskState> = {
  open: 'todo', doing: 'running', draft: 'todo', queued: 'queued', running: 'running', needs_input: 'needs-input',
  ready_for_review: 'review', completed: 'done', failed: 'failed', stopped: 'stopped',
};
/** A part of the `work-rows` template, copied. */
export const partOf = (kind: string): HTMLElement =>
  document.importNode(document.querySelector<HTMLTemplateElement>('#work-rows')!.content.querySelector(`[data-row="${kind}"] > *`)!, true) as HTMLElement;

export function taskItem(task: Pick<Task, 'id' | 'status'>, look: 'row' | 'card', w: TaskWords): HTMLElement {
  const el = partOf('task');
  const state = STATES[task.status];
  Object.assign(el.dataset, { look, state, task: task.id });
  const slot = (name: string) => el.querySelector<HTMLElement>(`[data-slot="task-${name}"]`)!;
  slot('text').setAttribute('href', `#tasks/${encodeURIComponent(task.id)}`);
  const title = slot('title');
  const dot = slot('attention');
  title.textContent = w.title;
  if (w.attention) {
    dot.dataset.attention = w.attention.kind;
    if (w.tone) dot.dataset.tone = w.tone;
    dot.setAttribute('aria-label', w.attention.label);
    title.append(dot);
  }
  if (w.description) slot('description').textContent = w.description;
  else slot('description').remove();
  for (const part of ['state', 'project', 'when'] as const) {
    // The space keeps two facts apart for a screen reader.
    if (w[part]) slot(part).textContent = `${w[part]} `;
    else slot(part).remove();
  }
  if (!slot('about').childElementCount) slot('about').remove();
  if (w.tick) {
    const box = el.querySelector('input')!;
    box.setAttribute('aria-label', w.tick);
    box.checked = state === 'done';
  } else slot('tick').replaceWith(partOf(`mark-${state}`));
  return el;
}
