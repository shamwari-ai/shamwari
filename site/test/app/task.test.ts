import { describe, expect, it } from 'vitest';
import { memoryStore } from '../../src/chat/store';
import { createTask, editTask, findTasks, groupOf, movesFor, moveTask, tasksForProject, transitionTask, type Task } from '../../src/chat/task';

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

describe("a person's own tasks", () => {
  const made = createTask('t', '  Buy \n seed ', 10, { projectId: 'farm' })!;

  it('makes an open task from words, and nothing from none', () => {
    expect(made).toEqual({ id: 't', title: 'Buy seed', status: 'open', createdAt: 10, updatedAt: 10, projectId: 'farm' });
    expect(createTask('t', '  \n ', 10)).toBeNull();
    expect(createTask('t', 'x'.repeat(500), 10)!.title).toHaveLength(200);
  });

  it('can be finished and opened again, and forgets when it was finished', () => {
    const done = moveTask(made, 'done', 20);
    expect(done).toMatchObject({ status: 'completed', completedAt: 20, updatedAt: 20 });
    const again = moveTask(done, 'todo', 30);
    expect(again.status).toBe('open');
    expect(again).not.toHaveProperty('completedAt');
  });

  it('keeps a change made after the clock was set back', () => {
    expect(moveTask(made, 'doing', 5)).toMatchObject({ status: 'doing', updatedAt: 10 });
  });

  it('never moves into, or out of, the states only an executor may report', () => {
    for (const status of ['queued', 'running', 'needs_input', 'ready_for_review', 'failed', 'stopped'] as const) {
      expect(() => transitionTask(made, status, 20)).toThrow();
      expect(movesFor({ status })).toEqual([]);
      expect(() => moveTask({ ...made, status }, 'done', 20)).toThrow();
    }
    expect(() => moveTask(made, 'needs_you', 20)).toThrow();
    expect(groupOf({ status: 'running' })).toBe('doing');
    expect(groupOf({ status: 'failed' })).toBe('needs_you');
  });

  it('edits words and project without losing the title', () => {
    const edited = editTask(made, { title: ' ', notes: ' two bags ', projectId: '' }, 20);
    expect(edited).toEqual({ id: 't', title: 'Buy seed', status: 'open', createdAt: 10, updatedAt: 20, notes: 'two bags' });
    expect(editTask(edited, { notes: '' }, 30)).not.toHaveProperty('notes');
  });

  it('finds by any word in the title or notes, within a group', () => {
    const noted = editTask(made, { notes: 'From Masvingo' }, 20);
    const done = moveTask({ ...made, id: 'u' }, 'done', 20);
    expect(findTasks([noted, done], 'masvingo SEED')).toEqual([noted]);
    expect(findTasks([noted, done], 'seed', 'done')).toEqual([done]);
    expect(findTasks([noted, done], '')).toHaveLength(2);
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
