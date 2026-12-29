/**
 * Device-local task contract. A task is not a running cloud job: only a
 * trusted executor can report progress once one is connected. Creating,
 * listing and reviewing a task does not grant it permission to run a tool.
 * Keep task text and identifiers inside the current account's local store.
 *
 * `open` and `doing` are a person's own work, moved by hand. No step leads from them to an executor's states, so ticking or
 * moving a task can never look as if Shamwari had done something.
 */
export type TaskStatus =
  | 'open'
  | 'doing'
  | 'draft'
  | 'queued'
  | 'running'
  | 'needs_input'
  | 'ready_for_review'
  | 'completed'
  | 'failed'
  | 'stopped';

export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  createdAt: number;
  updatedAt: number;
  /** Existing project is the initial channel grouping; no shared membership implied. */
  projectId?: string;
  /** A local conversation, if the task was created there. */
  threadId?: string;
  notes?: string;
  /** Set while the task is completed. */
  completedAt?: number;
}

/** The columns of the board and the filters of the list: one grouping, so both always agree. */
export type TaskGroup = 'todo' | 'doing' | 'needs_you' | 'done';
export const TITLE_MAX = 200;
export const NOTES_MAX = 4000;

const next: Record<TaskStatus, readonly TaskStatus[]> = {
  open: ['doing', 'completed'],
  doing: ['open', 'completed'],
  draft: ['queued', 'stopped'],
  queued: ['running', 'stopped', 'failed'],
  running: ['needs_input', 'ready_for_review', 'completed', 'failed', 'stopped'],
  needs_input: ['queued', 'stopped'],
  ready_for_review: ['completed', 'queued', 'stopped'],
  completed: ['open', 'doing'],
  failed: ['queued', 'stopped'],
  stopped: ['queued'],
};

/** Invalid transitions fail closed; review, retry and actual execution are separate events. */
export function transitionTask(task: Task, status: TaskStatus, at: number): Task {
  if (!Number.isFinite(at) || at < task.updatedAt) throw new Error('Invalid task timestamp');
  if (task.status === status) return task;
  if (!next[task.status].includes(status)) throw new Error('Invalid task transition');
  const { completedAt: _, ...rest } = task;
  return { ...rest, status, updatedAt: at, ...(status === 'completed' && { completedAt: at }) };
}

const groups: Record<TaskStatus, TaskGroup> = {
  open: 'todo',
  draft: 'todo',
  queued: 'todo',
  doing: 'doing',
  running: 'doing',
  needs_input: 'needs_you',
  ready_for_review: 'needs_you',
  failed: 'needs_you',
  completed: 'done',
  stopped: 'done',
};
export const groupOf = (task: Pick<Task, 'status'>): TaskGroup => groups[task.status];

/** Where a person may move a task by hand. Empty while an executor holds it: only the executor reports on that. */
export function movesFor(task: Pick<Task, 'status'>): TaskGroup[] {
  return task.status === 'open' || task.status === 'doing' || task.status === 'completed' ? ['todo', 'doing', 'done'] : [];
}
const own = { todo: 'open', doing: 'doing', done: 'completed' } as const;

/** Move a task by hand. A clock that was set back must not lose the change. */
export function moveTask(task: Task, group: TaskGroup, at: number): Task {
  if (group === 'needs_you' || !movesFor(task).includes(group)) throw new Error('Invalid task move');
  return transitionTask(task, own[group], Math.max(at, task.updatedAt));
}

const line = (text: string) => text.trim().replace(/\s+/g, ' ').slice(0, TITLE_MAX);

/** A person's new task, or null when there are no words in it. */
export function createTask(id: string, title: string, at: number, where: Pick<Task, 'projectId' | 'threadId'> = {}): Task | null {
  const words = line(title);
  if (!words) return null;
  return {
    id, title: words, status: 'open', createdAt: at, updatedAt: at,
    ...(where.projectId && { projectId: where.projectId }),
    ...(where.threadId && { threadId: where.threadId }),
  };
}

/** Change a task's words or project. An empty title keeps the old one; empty notes or project are removed. */
export function editTask(task: Task, change: { title?: string; notes?: string; projectId?: string }, at: number): Task {
  const next: Task = { ...task, updatedAt: Math.max(at, task.updatedAt) };
  if (change.title !== undefined) next.title = line(change.title) || task.title;
  if (change.notes !== undefined) {
    const notes = change.notes.trim().slice(0, NOTES_MAX);
    if (notes) next.notes = notes;
    else delete next.notes;
  }
  if (change.projectId !== undefined) {
    if (change.projectId) next.projectId = change.projectId;
    else delete next.projectId;
  }
  return next;
}

/** Every word typed must be in the title or the notes, in any order. */
export function findTasks(tasks: readonly Task[], query: string, group?: TaskGroup): Task[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return tasks.filter((task) => {
    if (group && groupOf(task) !== group) return false;
    const text = `${task.title} ${task.notes ?? ''}`.toLocaleLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** An inbox view is a projection, not another source of task state. */
export function tasksForProject(tasks: readonly Task[], projectId?: string): Task[] {
  return tasks
    .filter((task) => projectId === undefined || task.projectId === projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}
