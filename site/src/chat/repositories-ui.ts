import type { Project, ProjectRepository, Store } from './store';
import type { PageStrings } from './page-strings';
import { bindGithubAccount, drawGithubAccount } from './github-account-ui';

/**
 * The GitHub repositories of a project, on its page: up to three, selected from the person's linked GitHub account. The gateway
 * checks access again for every question asked in the project's chats. This device keeps only
 * which ones were chosen, with GitHub's own number, so a repository that later takes the same name is not read in its place.
 * Each newly selected repository is read with the person's own GitHub account (github-account-ui.ts). Names and descriptions were written by the repository's owner: they are only ever set as text.
 */
export interface RepositoriesHost {
  apiBase: string;
  store: Pick<Store, 'projects'> & { generation: number };
  canAsk(): boolean;
  renew(): Promise<string | null>;
  saveProject(p: Project): Promise<boolean>;
}
export const REPOSITORIES_MAX = 3;

let host: RepositoriesHost;
let words: () => PageStrings;
let project = '';
let changing = false;
let focusAfterRemove: { project: string; gen: number; removed: number; at: number; route: string } | null = null;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const tell = (text: string) => void ($('repository-note').textContent = text);
/** Change the list of the project it was asked for, as that project is now: another tab may have changed it meanwhile. */
async function change(id: string, gen: number, next: (now: ProjectRepository[]) => ProjectRepository[]): Promise<boolean> {
  if (changing) return false;
  changing = true;
  try {
    const p = (await host.store.projects()).find((x) => x.id === id);
    if (!p || gen !== host.store.generation) return false;
    const { repositories = [], ...rest } = p;
    const list = next(repositories).slice(0, REPOSITORIES_MAX);
    return await host.saveProject({ ...rest, ...(list.length && { repositories: list }) });
  } finally {
    changing = false;
  }
}

function row(r: ProjectRepository, id: string, gen: number): HTMLElement {
  const s = words();
  const el = $<HTMLTemplateElement>('project-repository-row').content.firstElementChild!.cloneNode(true) as HTMLElement;
  el.setAttribute('aria-label', r.name);
  el.querySelector('[data-slot="settings-row-label"]')!.textContent = r.name;
  const about = el.querySelector('[data-slot="settings-row-description"]')!;
  if (r.description || r.private) about.textContent = r.description ?? s.repositoryPrivate;
  else about.remove();
  const remove = el.querySelector('button')!;
  const label = s.repositoryRemove.replace('{name}', r.name);
  remove.setAttribute('aria-label', label);
  remove.title = label;
  remove.addEventListener('click', async () => {
    if (changing) return;
    remove.disabled = true;
    const buttons = [...$('project-repositories').querySelectorAll('button')];
    const at = buttons.indexOf(remove);
    focusAfterRemove = { project: id, gen, removed: r.id, at, route: location.hash };
    if (await change(id, gen, (now) => now.filter((x) => x.id !== r.id))) {
      if (id !== project || gen !== host.store.generation) return;
      tell(s.repositoryRemoved.replace('{name}', r.name));
    } else {
      focusAfterRemove = null;
      remove.disabled = false;
      if (id === project && gen === host.store.generation) tell(s.repositoryFailed);
    }
  });
  return el;
}

export function drawRepositories(p: Project): void {
  if (project !== p.id) {
    project = p.id;
    tell('');
  }
  const list = p.repositories ?? [];
  const rows = $('project-repositories');
  const at = document.activeElement;
  const held = rows.contains(at) && at!.getAttribute('aria-label');
  rows.replaceChildren(...list.map((r) => row(r, p.id, host.store.generation)));
  drawGithubAccount(p.id, Math.max(0, REPOSITORIES_MAX - list.length), list.map((repo) => repo.id));
  // The save schedules a redraw, so move focus on that redraw, not while the removed row is still in the DOM.
  const buttons = [...rows.querySelectorAll('button')];
  const pending = focusAfterRemove;
  if (pending && (pending.project !== p.id || pending.gen !== host.store.generation || pending.route !== location.hash)) focusAfterRemove = null;
  if (focusAfterRemove && !list.some((r) => r.id === focusAfterRemove!.removed)) {
    const next = buttons[Math.min(focusAfterRemove.at, buttons.length - 1)] ?? $('github-account').querySelector('button');
    focusAfterRemove = null;
    next?.focus();
  } else if (held) buttons.find((b) => b.getAttribute('aria-label') === held)?.focus();
}

/** Adds the selected repositories to a project, unless the person has gone elsewhere meanwhile. True when it was saved. */
async function add(asked: string, gen: number, found: ProjectRepository[]): Promise<boolean> {
  const saved = await change(asked, gen, (now) => [...now, ...found.filter((repo) => !now.some((item) => item.id === repo.id))]);
  if (asked === project && gen === host.store.generation) tell(saved ? words().repositoryAdded.replace('{name}', found.map((repo) => repo.name).join(', ')) : '');
  return saved;
}

/** Once, when the markup is in the page. */
export function bindRepositories(theHost: RepositoriesHost, theWords: () => PageStrings): void {
  host = theHost;
  words = theWords;
  // `host` itself, not a copy: `store.generation` is read as it is now.
  bindGithubAccount(Object.assign(Object.create(theHost) as RepositoriesHost, { tell, add: (list: ProjectRepository[]) => add(project, host.store.generation, list) }), theWords);
}
