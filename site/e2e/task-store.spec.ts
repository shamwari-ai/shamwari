import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, test } from '@playwright/test';

// Exercise the real store module in Chromium, without a test-only API in the app.
const source = ts.transpileModule(readFileSync(new URL('../src/chat/store.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;

test('v4 task-store migration, account adoption and durable writes are isolated', async ({ page }) => {
  await page.route('**/task-store-test', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Store test</title>' }));
  await page.goto('/task-store-test');
  const result = await page.evaluate(async (source) => {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const { openStore, openSwitchableStore } = (await import(url)) as typeof import('../src/chat/store');
    URL.revokeObjectURL(url);

    // A real v4 database created before the task table existed.
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('shamwari-chat', 4);
      request.onupgradeneeded = () => {
        for (const name of ['threads', 'projects', 'artifacts', 'files', 'skills']) {
          request.result.createObjectStore(name, { keyPath: 'id' });
        }
        request.transaction!.objectStore('threads').put({ id: 'legacy', title: 'Legacy chat', updatedAt: 1, messages: [] });
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });
    const unowned = await openStore();
    const legacy = (await unowned.list()).map((t) => t.id);
    const before = await unowned.tasks();
    const draft = { id: 'task-a', title: 'Local draft', status: 'draft' as const, createdAt: 1, updatedAt: 1 };
    await unowned.putTask(draft);

    // A request can succeed before its transaction aborts. The write must reject.
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      const request = put.apply(this, args);
      if (this.name === 'tasks') request.addEventListener('success', () => this.transaction.abort());
      return request;
    };
    let rejected = false;
    try {
      await unowned.putTask({ ...draft, id: 'aborted' });
    } catch {
      rejected = true;
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    unowned.close?.();

    const active = await openSwitchableStore(null);
    await active.switchTo('account-a', true);
    const adopted = (await active.tasks()).map((t) => t.id);
    const adoptedChats = (await active.list()).map((t) => t.id);
    await active.switchTo(null);
    const clearedUnowned = await active.tasks();
    await active.switchTo('account-b', true);
    const other = await active.tasks();
    await active.putTask({ ...draft, id: 'task-b' });
    await active.switchTo('account-a');
    const restored = (await active.tasks()).map((t) => t.id);
    await active.clear();
    await active.switchTo('account-b');
    const unaffected = (await active.tasks()).map((t) => t.id);
    await active.switchTo('account-a');
    const cleared = await active.tasks();
    return { legacy, before, rejected, adopted, adoptedChats, clearedUnowned, other, restored, unaffected, cleared };
  }, source);

  expect(result).toEqual({
    legacy: ['legacy'],
    before: [],
    rejected: true,
    adopted: ['task-a'],
    adoptedChats: ['legacy'],
    clearedUnowned: [],
    other: [],
    restored: ['task-a'],
    unaffected: ['task-b'],
    cleared: [],
  });
});
