import { answerRows, bindArtifacts, drawArtifacts, type ArtifactsHost } from './artifacts-ui';
import { drawPlugins } from './plugins-ui';
import { bindProjects, drawProjects, type ProjectsHost } from './projects-ui';
import { pageFailed, readEach, rowOf, showFailed, type Words } from './rows';
import type { SkillsHost } from './skills-ui';
import type { Store, SwitchableStore, Thread } from './store';
import { bindTasks, drawTasks, type TasksHost } from './tasks-ui';

/**
 * What a person has made, on the pages that list it: Search, Projects, Tasks, Artifacts and Plugins. The pages themselves are markup
 * (app-src/pages/chat/pages), made of the same Mzizi parts as Profile and Settings. Each is a module with a file of its own
 * (owner, 2026-12-28: the app must not depend on any of them), and this file only opens the one that is asked for, reads what it
 * shows, and keeps a failure where it happened. Loaded with pages.ts, not the first load.
 */
export interface WorkHost extends SkillsHost, Omit<TasksHost & ProjectsHost & ArtifactsHost, 'store' | 'go' | 'newId'> {
  go(section: 'chat' | 'projects' | 'tasks' | 'plugins', item?: string): void;
  store: Pick<Store, 'skills' | 'putSkill' | 'removeSkill'> & Pick<SwitchableStore, 'key'> & TasksHost['store'] & ProjectsHost['store'] & ArtifactsHost['store'];
  /** Every chat with something in it, the open one included. */
  chats(): Promise<Thread[]>;
}
export const WORK = ['search', 'projects', 'tasks', 'artifacts', 'plugins'] as const;
export type WorkSection = (typeof WORK)[number];
export const isWork = (name: string): name is WorkSection => (WORK as readonly string[]).includes(name);

let host: WorkHost;
let words: () => Words;
let drawn = 0;
let now: { section: WorkSection; item: string } | null = null;
/** The modules whose controls could not be set up: their pages say so, the others work. */
const broken = new Set<WorkSection>();

export const chatRow = (t: Thread, about = host.whenOf(t.updatedAt), open = () => void host.openChat(t.id)) => rowOf('chat', { label: t.title || '…', description: about, href: '#chat', open });

let latest: Promise<void> = Promise.resolve();
/** Draw what is open. It is done when the newest drawing is: one that a newer one overtook has drawn nothing. */
async function draw(): Promise<void> {
  const mine = (latest = drawNow());
  await mine;
  if (mine !== latest) await latest;
}
async function drawNow(): Promise<void> {
  if (!now) return;
  const { section, item } = now;
  const turn = ++drawn;
  if (broken.has(section)) throw new Error(`chat: ${section} did not start`);
  if (section === 'plugins') return drawPlugins(item, host, words);
  if (section === 'search') return (await import('./search')).drawSearch(host, words(), () => turn === drawn);
  const gen = host.store.generation;
  const { store } = host;
  const data = await readEach({ chats: host.chats(), projects: store.projects(), artifacts: store.artifacts(), tasks: section === 'artifacts' ? Promise.resolve([]) : store.tasks() });
  if (turn !== drawn || gen !== store.generation) return; // drawn again, or somebody else's, meanwhile
  // Without its own things a page has nothing true to say about one of them. A form also needs the projects it offers: saved
  // without them, a task would lose the one it is in.
  if (item && (data.failed.includes(section) || (item.startsWith('edit/') && data.failed.includes('projects')))) throw new Error(`chat: ${section} could not be read`);
  if (section === 'projects') drawProjects(item, data, { chatRow, answers: (id) => answerRows(data, (_, projectId) => projectId === id) });
  else if (section === 'artifacts') drawArtifacts(data);
  else drawTasks(item, data, { chatRow, answers: (id) => answerRows(data, (a) => a.taskId === id || a.threadId === id) });
  showFailed(panelOf(section), data.failed, refreshWork);
}
const panelOf = (section: WorkSection) => document.querySelector<HTMLElement>(`main > [data-panel="${section}"]`)!;

/** Once, when the markup is in the page. */
export function bindWork(theHost: WorkHost, theWords: () => Words): void {
  host = theHost;
  words = theWords;
  const start = { tasks: bindTasks, projects: bindProjects, artifacts: bindArtifacts };
  for (const name of Object.keys(start) as (keyof typeof start)[]) {
    try {
      start[name](host, words, refreshWork);
    } catch {
      broken.add(name);
    }
  }
  document.getElementById('search-all')?.addEventListener('input', () => void refreshWork());
}

/**
 * Draw a page of one section. `item` is what follows the section in the address: a project's id, `edit/new`. When it cannot be
 * drawn it says so itself, with a way to try again, and the rest of the app is as it was.
 */
export async function showWork(section: WorkSection, item: string, page: HTMLElement): Promise<void> {
  now = { section, item };
  const same = () => now?.section === section && now.item === item;
  const again = () => (same() ? showWork(section, item, page) : Promise.resolve());
  const ok = await draw().then(() => true, () => false);
  if (same()) pageFailed(page, ok ? null : again);
}
/** Something these pages list has changed, or the language has. What cannot be read now stays as it was drawn. */
export const refreshWork = async (): Promise<void> => {
  await Promise.all([draw(), beside.draw()].map((p) => p.catch(() => undefined)));
};
/** The panel beside the chat shows some of the same things; panel.ts puts its own drawing here. */
export const beside = { draw: async (): Promise<void> => undefined };
