/**
 * Device-local task contract. A task is not a running cloud job: only a
 * trusted executor can report progress once one is connected. Creating,
 * listing and reviewing a task does not grant it permission to run a tool.
 * Keep task text and identifiers inside the current account's local store.
 */
export type TaskStatus =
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
}

const next: Record<TaskStatus, readonly TaskStatus[]> = {
  draft: ['queued', 'stopped'],
  queued: ['running', 'stopped', 'failed'],
  running: ['needs_input', 'ready_for_review', 'completed', 'failed', 'stopped'],
  needs_input: ['queued', 'stopped'],
  ready_for_review: ['completed', 'queued', 'stopped'],
  completed: [],
  failed: ['queued', 'stopped'],
  stopped: ['queued'],
};

/** Invalid transitions fail closed; review, retry and actual execution are separate events. */
export function transitionTask(task: Task, status: TaskStatus, at: number): Task {
  if (!Number.isFinite(at) || at < task.updatedAt) throw new Error('Invalid task timestamp');
  if (task.status === status) return task;
  if (!next[task.status].includes(status)) throw new Error('Invalid task transition');
  return { ...task, status, updatedAt: at };
}

/** An inbox view is a projection, not another source of task state. */
export function tasksForProject(tasks: readonly Task[], projectId?: string): Task[] {
  return tasks
    .filter((task) => projectId === undefined || task.projectId === projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}
