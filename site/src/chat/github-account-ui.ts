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
  /** Adds one to the project on the page and says so. */
  add(r: ProjectRepository): Promise<void>;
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
let project = { id: '', full: false };
/** The language it is drawn in. */
let spoken: PageStrings | null = null;
/** What the person may choose from, while the list is open. */
let choice: { repositories: ProjectRepository[]; more: boolean; url: string } | null = null;
let busy = false;
/** Goes up when everybody is forgotten: an answer asked for before that is dropped. */
let turn = 0;

const box = () => document.getElementById('github-account')!;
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
  const [gen, at, mine] = [host.store.generation, project.id, turn];
  try {
    await work(() => mine === turn && gen === host.store.generation && at === project.id);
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
  host.tell(sorry(why));
}

const link = () =>
  run(async (here) => {
    host.tell(words().repositoryChecking);
    const got = await ask('start');
    if (!here()) return;
    const url = got.ok ? text(got.body.url, 2_000) : '';
    if (!url.startsWith(AUTHORIZE)) return host.tell(sorry(got.ok ? '' : got.why));
    try {
      sessionStorage.setItem(GITHUB_FROM, project.id);
    } catch {
      /* the person comes back to the list of projects instead */
    }
    location.assign(url);
  });

const choose = () =>
  run(async (here) => {
    host.tell(words().repositoryChecking);
    const got = await ask('repositories');
    if (!here()) return;
    if (!got.ok) return refused(got.why);
    const list = Array.isArray(got.body.repositories) ? (got.body.repositories as Record<string, unknown>[]) : [];
    const repositories = list.flatMap((r) => {
      const name = text(r?.full_name, 140);
      // Public ones are added by name, above, and are read without the account.
      return name && Number.isSafeInteger(r.id) && r.private === true ? [{ id: r.id as number, name, private: true as const }] : [];
    });
    choice = { repositories, more: got.body.more === true, url: onGithub(got.body.choose_url) };
    host.tell('');
    render();
    box().querySelector<HTMLElement>('select, a')?.focus();
  });

const unlink = () =>
  run(async (here) => {
    const got = await ask('remove');
    if (!here()) return;
    if (!got.ok) return refused(got.why);
    learn({ linked: false, login: '' });
    choice = null;
    render();
    box().querySelector('button')?.focus();
    host.tell(words().githubUnlinked);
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
  // What it lists is about to change on GitHub, so the list is asked for again after that.
  others[0]?.addEventListener('click', () => setTimeout(() => ((choice = null), render())));
  if (!repositories.length) return [h('p', {}, s.githubNone), ...others];
  const pick = h('select', { id: 'github-repository' }, ...repositories.map((r) => h('option', { value: String(r.id) }, r.name)));
  return [
    h('label', { for: 'github-repository' }, s.githubPrivate),
    pick,
    button(s.githubAdd, async () => {
      const r = repositories.find((x) => String(x.id) === pick.value);
      if (r) await host.add(r);
    }),
    ...(more ? [h('p', {}, s.githubNotAll)] : []),
    ...others,
  ];
}

function render(): void {
  const s = (spoken = words());
  const state = known?.gen === host.store.generation ? known.state : null;
  const el = box();
  el.hidden = !state;
  if (!state) return el.replaceChildren();
  if (!state.linked) return el.replaceChildren(h('p', {}, s.githubHelp), button(s.githubLink, link));
  el.replaceChildren(
    h('p', {}, s.githubLinkedAs.replace('{login}', state.login)),
    // Before anything private can be picked, always.
    h('p', {}, s.githubNotice),
    ...(project.full ? [] : choice ? chooser() : [button(s.githubChoose, choose)]),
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
    if (back) host.tell(back === 'refused' ? s.githubRefused : s.repositoryChecking);
    const done = back && back !== 'refused' ? await ask('finish', back) : null;
    const got = done?.ok ? done : await ask('status');
    if (mine !== turn || gen !== host.store.generation) return;
    // Not known today, so nothing is offered. The next opening asks again.
    if (!got.ok) return void (done && host.tell(sorry(done.ok ? '' : done.why)));
    const login = text(got.body.login, 60);
    learn(done?.ok || got.body.available === true ? { linked: got.body.linked === true, login } : null);
    render();
    if (done) host.tell(done.ok ? words().githubDone.replace('{login}', login) : sorry(done.why));
  });
}

/** After a sign-out: whose account it was, and the names of private repositories, leave the memory and the page. */
export function forgetGithubAccount(): void {
  turn += 1;
  known = choice = null;
  // The pages may not be drawn yet.
  const el = document.getElementById('github-account');
  el?.replaceChildren();
  if (el) el.hidden = true;
}

export function drawGithubAccount(id: string, full: boolean): void {
  if (project.id !== id) choice = null;
  // Drawn again only when something changed: what is being chosen must not be reset, nor the focus lost.
  const same = project.id === id && project.full === full && spoken?.githubLink === words().githubLink && spoken.name === words().name && known?.gen === host.store.generation && !!box().childElementCount;
  project = { id, full };
  if (!same) render();
  void look();
}

export function bindGithubAccount(theHost: AccountHost, theWords: () => PageStrings): void {
  host = theHost;
  words = theWords;
}
