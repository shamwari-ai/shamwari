import type { PageStrings } from './page-strings';
import type { RepositoriesHost } from './repositories-ui';
import { GITHUB_FROM, githubReturn } from './github-return';
import { h } from './render';
import type { ProjectRepository } from './store';

/**
 * A person's own GitHub account, on a project's page: link it, choose a private repository, unlink it. Nothing shows until the gateway
 * says linking is switched on. GitHub decides what the account may open, every time; no token ever reaches this page. What Shamwari
 * does with a private repository is said beside the choice, before it is made. Names come from GitHub and are only set as text.
 */
export interface AccountHost extends RepositoriesHost {
  /** Adds the selection to the project in one save. */
  add(repositories: ProjectRepository[]): Promise<boolean>;
  tell(text: string): void;
}
type State = { linked: boolean; login: string };
/** GitHub is asked several things in turn; the gateway stops after 20 seconds. */
const TIMEOUT_MS = 25_000;
const AUTHORIZE = 'https://github.com/login/oauth/authorize?';

let host: AccountHost;
let words: () => PageStrings;
/** What is known, and for which signed-in time (`store.generation` changes when somebody signs out). */
let known: { gen: number; state: State | null } | null = null;
let project = { id: '', remaining: 0, repositories: [] as number[] };
/** The language it is drawn in. */
let spoken: PageStrings | null = null;
/** What the person may choose from, while the list is open. */
let choice: { repositories: ProjectRepository[]; more: boolean; url: string } | null = null;
const selected = new Set<number>();
let busy = false;
/** Goes up when everybody is forgotten: an answer asked for before that is dropped. */
let turn = 0;

const marketplace = () => project.id === '~';
const box = () => document.getElementById(marketplace() ? 'github-marketplace-account' : 'github-account')!;
const tell = (message: string) => {
  if (marketplace()) document.getElementById('github-marketplace-note')!.textContent = message;
  else host.tell(message);
};
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const onGithub = (v: unknown): string => (typeof v === 'string' && v.startsWith('https://github.com/') ? v : '');

type Reply = { ok: true; body: Record<string, unknown> } | { ok: false; why: string };
async function ask(action: string, sent: object = {}): Promise<Reply> {
  const failed = (why: string): Reply => ({ ok: false, why });
  if (!host.canAsk()) return failed('offline');
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const key = await host.renew();
    if (!key) return failed('offline');
    const res = await fetch(`${host.apiBase.replace(/\/+$/, '')}/v1/projects/github/${action}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(sent),
      cache: 'no-store',
      signal: stop.signal,
    });
    const body = (await res.json()) as Record<string, unknown>;
    return res.ok ? { ok: true, body } : failed(text(body.error, 60));
  } catch {
    return failed('');
  } finally {
    clearTimeout(timer);
  }
}

function sorry(why: string): string {
  const s = words();
  if (why === 'offline') return s.repositoryOffline;
  if (why === 'rate_limited') return s.repositoryTooMany;
  if (why === 'organisation_sign_in_required') return s.githubOrganisation;
  return why === 'not_linked' || why === 'link_expired' ? s.githubLinkAgain : s.repositoryFailed;
}

/** One thing at a time, and nothing is shown to somebody who signed in while it was under way. */
async function run(work: (stillHere: () => boolean) => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  const [gen, at, mine, route] = [host.store.generation, project.id, turn, location.hash];
  try {
    await work(() => mine === turn && gen === host.store.generation && at === project.id && route === location.hash);
  } finally {
    busy = false;
  }
}
const learn = (state: State | null) => (known = { gen: host.store.generation, state });
/** A refusal that means the link is gone is believed, so the page offers to link again. */
function refused(why: string): void {
  if (why === 'not_linked') learn({ linked: false, login: '' });
  choice = null;
  render();
  tell(sorry(why));
}

const link = () =>
  run(async (here) => {
    tell(words().repositoryChecking);
    const got = await ask('start');
    if (!here()) return;
    const url = got.ok ? text(got.body.url, 2_000) : '';
    if (!url.startsWith(AUTHORIZE)) return tell(sorry(got.ok ? '' : got.why));
    try {
      sessionStorage.setItem(GITHUB_FROM, project.id);
    } catch {
      /* the person comes back to the list of projects instead */
    }
    location.assign(url);
  });

const choose = () =>
  run(async (here) => {
    tell(words().repositoryChecking);
    const got = await ask('repositories');
    if (!here()) return;
    if (!got.ok) return refused(got.why);
    const list = Array.isArray(got.body.repositories) ? (got.body.repositories as Record<string, unknown>[]) : [];
    const repositories = new Map<number, ProjectRepository>();
    for (const r of list) {
      const name = text(r?.full_name, 140);
      if (!name || typeof r?.id !== 'number' || !Number.isSafeInteger(r.id) || r.id <= 0) continue;
      repositories.set(r.id, { id: r.id, name, ...(r.private !== false && { private: true }) });
    }
    selected.clear();
    choice = { repositories: [...repositories.values()], more: got.body.more === true, url: onGithub(got.body.choose_url) };
    tell('');
    render();
    box().querySelector<HTMLElement>('input, a')?.focus();
  });

const unlink = () =>
  run(async (here) => {
    const [gen, mine] = [host.store.generation, turn];
    const got = await ask('remove');
    if (gen !== host.store.generation || mine !== turn) return;
    if (!got.ok) {
      if (here()) refused(got.why);
      return;
    }
    // Revocation is account-wide even if the person moved to another page.
    learn({ linked: false, login: '' });
    choice = null;
    selected.clear();
    render();
    if (!here()) return;
    box().querySelector('button')?.focus();
    tell(words().githubUnlinked);
    const settings = onGithub(got.body.settings_url);
    // GitHub did not confirm it, so the person is shown where to do it themselves.
    if (got.body.revoked !== true && settings) box().append(outside(words().githubUnlinkThere, settings));
  });

const button = (label: string, act: () => unknown) => {
  const b = h('button', { type: 'button', class: 'btn' }, label);
  b.addEventListener('click', () => void act());
  return b;
};
const outside = (label: string, href: string) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label);

function chooser(): HTMLElement[] {
  const s = words();
  const { repositories, more, url } = choice!;
  const others = url ? [outside(s.githubMore, url)] : [];
  others[0]?.addEventListener('click', () => setTimeout(() => ((choice = null), render())));
  const available = repositories.filter((repo) => !project.repositories.includes(repo.id));
  if (!available.length) return [h('p', {}, s.githubNone), ...others];
  const search = h('input', { id: 'github-repository-search', type: 'search', autocomplete: 'off' });
  const list = h('div', { id: 'github-repository', class: 'project-repository-list', role: 'group', 'aria-label': s.repositories });
  const add = button(s.githubAdd, () => run(async (here) => {
    add.disabled = true;
    try {
      if (await host.add(available.filter((repo) => selected.has(repo.id))) && here()) {
        selected.clear();
        choice = null;
        render();
        box().querySelector('button')?.focus();
      }
    } finally {
      update();
    }
  }));
  add.classList.add('primary');
  const rows = available.map((repo) => {
    const row = button(repo.name, () => {
      if (selected.has(repo.id)) selected.delete(repo.id);
      else if (selected.size < project.remaining) selected.add(repo.id);
      update();
    });
    if (repo.private) row.append(h('span', { class: 'project-repository-private' }, s.githubPrivate));
    return { repo, row };
  });
  const update = () => {
    const query = search.value.trim().toLowerCase();
    for (const { repo, row } of rows) {
      const pressed = selected.has(repo.id);
      row.hidden = !repo.name.toLowerCase().includes(query);
      row.setAttribute('aria-pressed', String(pressed));
      row.setAttribute('aria-disabled', String(!pressed && selected.size >= project.remaining));
    }
    add.disabled = !selected.size || selected.size > project.remaining;
  };
  search.addEventListener('input', update);
  list.append(...rows.map(({ row }) => row));
  update();
  return [
    h('label', { for: search.id }, s.githubSearch),
    search,
    list,
    add,
    ...(more ? [h('p', {}, s.githubNotAll)] : []),
    ...others,
  ];
}

function render(): void {
  const s = (spoken = words());
  const state = known?.gen === host.store.generation ? known.state : null;
  const el = box();
  el.hidden = !state && !marketplace();
  if (!state) return el.replaceChildren(...(marketplace() ? [h('p', {}, host.canAsk() ? s.githubPluginUnavailable : s.repositoryOffline)] : []));
  if (!state.linked) return el.replaceChildren(h('p', {}, s.githubHelp), button(s.githubLink, link));
  el.replaceChildren(
    h('p', {}, s.githubLinkedAs.replace('{login}', state.login)),
    // Before anything private can be picked, always.
    h('p', {}, s.githubNotice),
    ...(!project.remaining ? [] : choice ? chooser() : [button(s.githubChoose, choose)]),
    button(s.githubUnlink, unlink),
  );
}

/** What GitHub sent back is finished once the person is known to be signed in; until then it waits. */
async function look(): Promise<void> {
  if (!host.canAsk()) return;
  const [gen, mine] = [host.store.generation, turn];
  if (known?.gen === gen || busy) return;
  await run(async () => {
    const back = githubReturn();
    const s = words();
    if (back) tell(back === 'refused' ? s.githubRefused : s.repositoryChecking);
    const done = back && back !== 'refused' ? await ask('finish', back) : null;
    const got = done?.ok ? done : await ask('status');
    if (mine !== turn || gen !== host.store.generation) return;
    // Not known today, so nothing is offered. The next opening asks again.
    if (!got.ok) return void (done && tell(sorry(done.ok ? '' : done.why)));
    const login = text(got.body.login, 60);
    learn(done?.ok || got.body.available === true ? { linked: got.body.linked === true, login } : null);
    render();
    if (done) tell(done.ok ? words().githubDone.replace('{login}', login) : sorry(done.why));
  });
}

/** After a sign-out: whose account it was, and the names of private repositories, leave the memory and the page. */
export function forgetGithubAccount(): void {
  turn += 1;
  known = choice = null;
  selected.clear();
  // The pages may not be drawn yet.
  for (const id of ['github-account', 'github-marketplace-account', 'github-marketplace-note']) {
    const el = document.getElementById(id);
    el?.replaceChildren();
    if (el && id === 'github-account') el.hidden = true;
  }
}

export function drawGithubAccount(id: string, remaining: number, repositories: number[]): void {
  if (project.id !== id) {
    choice = null;
    selected.clear();
    // An old surface must not retain another view's account/repository details.
    box()?.replaceChildren();
    if (marketplace()) document.getElementById('github-marketplace-note')?.replaceChildren();
  }
  for (const repo of repositories) selected.delete(repo);
  const same = project.id === id && project.remaining === remaining && project.repositories.every((repo, index) => repo === repositories[index])
    && spoken?.githubLink === words().githubLink && spoken.name === words().name && known?.gen === host.store.generation && !!box().childElementCount;
  project = { id, remaining, repositories };
  if (!same) render();
  void look();
}

/** Included by default; this account panel does not select any repository.
 * Project pages remain the only place that selects repository context. */
export function drawMarketplaceGithubAccount(): void {
  drawGithubAccount('~', 0, []);
}

export function bindGithubAccount(theHost: AccountHost, theWords: () => PageStrings): void {
  host = theHost;
  words = theWords;
}
