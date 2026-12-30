import { describe, expect, it } from 'vitest';
import { attentionFor, attentionKind, taskNeighbours, swipeDirection } from '../../src/chat/task-detail';
import type { Task } from '../../src/chat/task';
import type { Thread } from '../../src/chat/store';

const task = (id: string, status: Task['status'] = 'open', updatedAt = 1, projectId?: string): Task =>
  ({ id, title: id, status, createdAt: 1, updatedAt, projectId });
const chat = (id: string, unreadReplyIds: string[] = []): Thread =>
  ({ id, title: id, updatedAt: 1, messages: [], unreadReplyIds });

describe('task detail projections', () => {
  it('only marks real attention states and unread replies in the task chat', () => {
    expect(attentionFor(task('a', 'running'), [chat('b', ['m'])])).toBe(false);
    expect(attentionFor(task('a'), [chat('a', ['m'])])).toBe(true);
    expect(attentionFor(task('a'), [chat('a')])).toBe(false);
    for (const status of ['needs_input', 'ready_for_review', 'failed'] as const)
      expect(attentionFor(task('a', status), [])).toBe(true);
    expect(attentionFor(task('a', 'completed'), [])).toBe(false);
  });

  it('uses one explicit marker, action before unread, and clears it after reading', () => {
    expect(attentionKind(task('a'), [chat('a', ['m'])])).toBe('unread');
    expect(attentionKind(task('a', 'needs_input'), [chat('a', ['m'])])).toBe('needs-attention');
    expect(attentionKind(task('a', 'running'), [chat('a')])).toBeUndefined();
  });

  it('moves within the selected project in list order without mutating the task list', () => {
    const a = task('a', 'open', 1, 'farm');
    const b = task('b', 'open', 2, 'farm');
    const c = task('c', 'open', 3, 'other');
    const all = [a, b, c];
    expect(taskNeighbours(all, a)).toEqual({ previous: b, next: undefined });
    expect(taskNeighbours(all, b)).toEqual({ previous: undefined, next: a });
    expect(taskNeighbours(all, task('gone'))).toEqual({});
    expect(all).toEqual([a, b, c]);
  });

  it('distinguishes swipes from vertical scrolling and small movements', () => {
    expect(swipeDirection(-100, 15)).toBe('next');
    expect(swipeDirection(100, 15)).toBe('previous');
    expect(swipeDirection(100, 90)).toBeUndefined();
    expect(swipeDirection(-20, 0)).toBeUndefined();
    expect(swipeDirection(0, 100)).toBeUndefined();
  });
});
