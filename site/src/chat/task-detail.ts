import type { Thread } from './store';
import { groupOf, tasksForProject, type Task } from './task';

/** Only the executor's real attention states and unread replies from this task's own chat. */
export function attentionKind(task: Task, chats: readonly Thread[]): 'needs-attention' | 'unread' | undefined {
  return groupOf(task) === 'needs_you' ? 'needs-attention' : chats.find((chat) => chat.id === task.id)?.unreadReplyIds?.length ? 'unread' : undefined;
}
export function attentionFor(task: Task, chats: readonly Thread[]): boolean {
  return !!attentionKind(task, chats);
}

/** Move within a project (or the global list for a standalone task), never across accounts. */
export function taskNeighbours(tasks: readonly Task[], task: Task): { previous?: Task; next?: Task } {
  const ordered = tasksForProject(tasks, task.projectId);
  const i = ordered.findIndex((item) => item.id === task.id);
  return i < 0 ? {} : { previous: ordered[i - 1], next: ordered[i + 1] };
}

/** Do not mistake a vertical scroll for a horizontal swipe. */
export function swipeDirection(dx: number, dy: number): 'previous' | 'next' | undefined {
  return Math.abs(dx) >= 72 && Math.abs(dx) > 1.5 * Math.abs(dy) ? (dx < 0 ? 'next' : 'previous') : undefined;
}
