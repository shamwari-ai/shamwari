import { describe, expect, it } from 'vitest';
import { memoryStore } from '../../src/chat/store';
import { tasksForProject, transitionTask, type Task } from '../../src/chat/task';

const draft: Task = { id: 'a', title: 'Review release', status: 'draft', createdAt: 1, updatedAt: 1, projectId: 'engineering' };

describe('local task lifecycle', () => {
  it('does not turn creation into execution or skip approval', () => {
    expect(() => transitionTask(draft, 'running', 2)).toThrow();
    expect(() => transitionTask(draft, 'completed', 2)).toThrow();
    const queued = transitionTask(draft, 'queued', 2);
    const running = transitionTask(queued, 'running', 3);
    const review = transitionTask(running, 'ready_for_review', 4);
    expect(transitionTask(review, 'completed', 5).status).toBe('completed');
    expect(draft.status).toBe('draft');
  });

  it('supports input, retry and stop without reopening completed work', () => {
    const running = transitionTask(transitionTask(draft, 'queued', 2), 'running', 3);
    const input = transitionTask(running, 'needs_input', 4);
    expect(transitionTask(input, 'queued', 5).status).toBe('queued');
    const stopped = transitionTask(input, 'stopped', 5);
    expect(transitionTask(stopped, 'queued', 6).status).toBe('queued');
    const failed = transitionTask(running, 'failed', 4);
    expect(transitionTask(failed, 'queued', 5).status).toBe('queued');
    expect(() => transitionTask(transitionTask(running, 'completed', 4), 'queued', 5)).toThrow();
    expect(() => transitionTask(running, 'stopped', 2)).toThrow();
    expect(() => transitionTask(running, 'stopped', NaN)).toThrow();
  });

  it('filters a project and orders by last update without mutating input', () => {
    const second: Task = { ...draft, id: 'b', projectId: 'research', updatedAt: 2 };
    const tasks = [draft, second];
    expect(tasksForProject(tasks).map((t) => t.id)).toEqual(['b', 'a']);
    expect(tasksForProject(tasks, 'engineering')).toEqual([draft]);
    expect(tasksForProject(tasks, 'missing')).toEqual([]);
    expect(tasks.map((t) => t.id)).toEqual(['a', 'b']);
  });
});

describe('device-local task store', () => {
  it('keeps independent stores separate and deletes tasks on clear', async () => {
    const a = memoryStore();
    const b = memoryStore();
    await a.putTask(draft);
    expect(await b.tasks()).toEqual([]);
    const [copy] = await a.tasks();
    copy.title = 'mutated';
    expect((await a.tasks())[0].title).toBe(draft.title);
    await a.putTask({ ...draft, id: 'b', updatedAt: 2 });
    expect((await a.tasks()).map((t) => t.id)).toEqual(['b', 'a']);
    await a.removeTask('b');
    expect((await a.tasks()).map((t) => t.id)).toEqual(['a']);
    await a.clear();
    expect(await a.tasks()).toEqual([]);
  });
});
