import type { Project, ProjectRepository, Store } from './store';
import type { PageStrings } from './page-strings';
import { bindGithubAccount, drawGithubAccount } from './github-account-ui';

/**
 * The GitHub repositories of a project, on its page: up to three, added by name or address. The gateway checks each one when it is
 * added (gateway/src/repositories.ts) and reads them again for every question asked in the project's chats. This device keeps only
 * which ones were chosen, with GitHub's own number, so a repository that later takes the same name is not read in its place.
 * A private one is read with the person's own GitHub account (github-account-ui.ts). Names and descriptions were written by the repository's owner: they are only ever set as text.
 */
export interface RepositoriesHost {
  apiBase: string;
  store: Pick<Store, 'projects'> & { generation: number };
  canAsk(): boolean;
  renew(): Promise<string | null>;
  saveProject(p: Project): Promise<boolean>;
}
export const REPOSITORIES_MAX = 3;
const TIMEOUT_MS = 15_000;

let host: RepositoriesHost;
let words: () => PageStrings;
let project = '';
let changing = false;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const tell = (text: string) => void ($('repository-note').textContent = text);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** What the gateway says about one repository, or the words for why it cannot be added. */
async function lookUp(name: string): Promise<ProjectRepository | string> {
  const s = words();
  if (!host.canAsk()) return s.repositoryOffline;
  try {
    const key = await host.renew();
    if (!key) return s.repositoryOffline;
    const res = await fetch(`${host.apiBase.replace(/\/+$/, '')}/v1/projects/repositories`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ repository: name }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 400) return s.repositoryInvalid;
    if (res.status === 404) return s.repositoryNotFound;
    if (res.status === 429) return s.repositoryTooMany;
    const { repository: r } = (await res.json()) as { repository?: { id?: unknown; full_name?: unknown; description?: unknown } };
    const full = text(r?.full_name, 140);
    if (!res.ok || !full || !Number.isSafeInteger(r?.id)) return s.repositoryFailed;
    const description = text(r?.description, 200);
    return { id: r!.id as number, name: full, ...(description && { description }) };
  } catch {
    return s.repositoryFailed;
  }
}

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

function row(r: ProjectRepository): HTMLElement {
  const s = words();
  const el = $<HTMLTemplateElement>('repository-row').content.firstElementChild!.cloneNode(true) as HTMLElement;
  el.setAttribute('aria-label', r.name);
  el.querySelector('[data-slot="settings-row-label"]')!.textContent = r.name;
  const about = el.querySelector('[data-slot="settings-row-description"]')!;
  if (r.description || r.private) about.textContent = r.description ?? s.repositoryPrivate;
  else about.remove();
  const remove = el.querySelector('button')!;
  remove.setAttribute('aria-label', s.repositoryRemove.replace('{name}', r.name));
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    if (await change(project, host.store.generation, (now) => now.filter((x) => x.id !== r.id))) {
      tell(s.repositoryRemoved.replace('{name}', r.name));
      $('repository-form').hidden = false; // the page is drawn again a moment later; a hidden field cannot take the focus
      $('repository-name').focus();
    } else remove.disabled = false;
  });
  return el;
}

export function drawRepositories(p: Project): void {
  if (project !== p.id) {
    project = p.id;
    $<HTMLInputElement>('repository-name').value = '';
    tell('');
  }
  const list = p.repositories ?? [];
  const form = $('repository-form');
  const rows = $('project-repositories');
  const at = document.activeElement;
  const typing = form.contains(at);
  const held = rows.contains(at) && at!.getAttribute('aria-label');
  rows.replaceChildren(...list.map(row));
  form.hidden = list.length >= REPOSITORIES_MAX;
  drawGithubAccount(p.id, Math.max(0, REPOSITORIES_MAX - list.length), list.map((repo) => repo.id));
  // Drawing again must not drop the focus. When the field goes with the last one added, it moves to that row.
  const buttons = [...rows.querySelectorAll('button')];
  if (held) buttons.find((b) => b.getAttribute('aria-label') === held)?.focus();
  else if (typing && form.hidden) buttons.at(-1)?.focus();
}

/** Adds one to a project, unless the person has gone elsewhere meanwhile. True when it was saved. */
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
  let busy = false;
  $('repository-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const field = $<HTMLInputElement>('repository-name');
    const name = field.value.trim();
    if (busy || !name) return;
    const [asked, gen, s] = [project, host.store.generation, words()];
    busy = true; // not `disabled`, which would take the focus from the button
    tell(s.repositoryChecking);
    try {
      const found = await lookUp(name);
      const here = () => asked === project && gen === host.store.generation;
      if (typeof found === 'string') return void (here() && tell(found));
      if ((await add(asked, gen, [found])) && here()) field.value = '';
    } finally {
      busy = false;
    }
  });
}
