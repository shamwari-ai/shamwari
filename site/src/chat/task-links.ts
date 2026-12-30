import { h } from './render';
import { attentionFor } from './task-detail';
import { tasksForProject, type Task } from './task';
import type { Project, Thread } from './store';

let request = 0;
let shown: string | undefined;
let nav: HTMLElement | undefined;
type LinkHost = {
  inChat(): boolean;
  thread(): Thread;
  chats(): Promise<Thread[]>;
  store: { generation: number; tasks(): Promise<Task[]>; projects(): Promise<Project[]> };
};

export function clearTaskLinks(): void {
  request += 1;
  shown = undefined;
  nav?.replaceChildren();
  if (nav) nav.hidden = true;
}

/** After the workspace chunk loads, project real, account-local task records into the chat feed. */
export async function refreshTaskLinks(host: LinkHost, label: string, attention: string): Promise<void> {
  const log = document.getElementById('log');
  if (!log) return;
  if (!nav) {
    nav = h('nav', { id: 'chat-task-links', hidden: true });
    log.after(nav);
  }
  const current = host.thread();
  if (shown !== current.id || !host.inChat()) clearTaskLinks();
  if (!host.inChat()) return;
  shown = current.id;
  const gen = host.store.generation;
  const mine = ++request;
  const valid = () => mine === request && gen === host.store.generation && current === host.thread() && host.inChat();
  try {
    const tasks = (await host.store.tasks()).filter((t) => t.threadId === current.id || t.id === current.id);
    if (!valid()) return;
    if (!tasks.length) { clearTaskLinks(); return; }
    const [chats, projects] = await Promise.all([host.chats(), host.store.projects()]);
    if (!valid()) return;
    const thread = log.parentElement!;
    const follow = thread.scrollHeight - thread.scrollTop - thread.clientHeight <= 64;
    const focused = document.activeElement instanceof HTMLAnchorElement && nav.contains(document.activeElement)
      ? document.activeElement.getAttribute('href') : null;
    const views = [current, ...chats.filter((chat) => chat.id !== current.id)];
    nav.setAttribute('aria-label', label);
    nav.replaceChildren(...tasksForProject(tasks).map((task) => {
      const tone = projects.find((p) => p.id === task.projectId)?.tone;
      const dot = attentionFor(task, views)
        ? h('span', { class: 'task-attention', 'data-tone': tone, role: 'img', 'aria-label': attention, title: attention })
        : null;
      return h('a', { href: `#tasks/${encodeURIComponent(task.id)}`, class: 'chat-task-link' }, h('span', {}, task.title), dot);
    }));
    nav.hidden = false;
    if (focused) [...nav.querySelectorAll('a')].find((a) => a.getAttribute('href') === focused)?.focus({ preventScroll: true });
    if (follow) thread.scrollTo({ top: thread.scrollHeight, behavior: 'instant' });
  } catch {
    if (valid()) clearTaskLinks();
  }
}
