import look from '@bundu/ui/styles/pattern/mzizi-profile.css?inline';
import workLook from '@bundu/ui/styles/pattern/mzizi-workspace.css?inline';
import { cleanName, profileInitials } from '@bundu/ui/app/identity';
import pageLook from '@bundu/ui/styles/pattern/mzizi-page.css?inline';
import ownLook from './pages.css?inline';
import { appState, onAppState } from './app-state';
import { chatText, saveText } from './chat-text';
import { applyStrings, lookup } from './i18n';
import { PAGE_STRINGS, type PageStrings } from './page-strings';
import { forgetGithubAccount } from './github-account-ui';
import type { Store } from './store';
import type { Sync } from './sync';
import { LANGUAGES, type Strings } from './strings';
import { applyTheme, savedTheme } from './theme';
import type { Language } from './types';
import { showUsage } from './usage';
import * as beside from './panel';
import type { PanelHost } from './panel';
import { readEach } from './rows';
import { bindWork, isWork, refreshWork, showWork, WORK, type WorkHost } from './work';

/**
 * Every page but the chat itself: Projects, Tasks, Artifacts and Plugins (work.ts opens them), Profile and Settings (drawn here),
 * and a page for each thing they list. Loaded when one is first opened (or once the chat is
 * idle), together with their markup (app-src/pages/chat/pages) and their look, so none of it is part of the first load.
 *
 * An address is the part after the #: `profile/details`, `settings/privacy`. Every link on these pages is an ordinary link to
 * one, so Back works, and app.ts calls `show` when the address changes. A chat that is being answered carries on meanwhile.
 */
export interface PagesHost extends Omit<PanelHost, 'store'> {
  /** The gateway, for the usage page. */
  apiBase: string;
  strings(): Strings;
  lang(): Language;
  store: Pick<Store, 'list'> & PanelHost['store'];
  /** Signed in with a Mukoko account, connected, and not in offline mode: the only time anything here asks the network. */
  canAsk(): boolean;
  /** The sign-in, renewed if it has lapsed; null when it cannot be. */
  renew(): Promise<string | null>;
  offlineMode(): boolean;
  toggleOfflineMode(): void;
  setLanguage(lang: Language): void;
  deleteHistory(): Promise<void>;
  signOut(alsoDelete: boolean): Promise<void>;
  /** Chats that follow the account. Null without a Mukoko account, or when that part could not be loaded. */
  sync(): Promise<Sync | null> | null;
}

const SECTIONS = [...WORK, 'profile', 'settings'] as const;
export type PageSection = (typeof SECTIONS)[number];
type Words = Strings & PageStrings;
interface Device {
  id: string;
  browser: string | null;
  os: string | null;
  form: string;
  current: boolean;
  lastActiveAt: string;
}

let host: PagesHost;
let person = { name: '', email: '' };
/** Counts the people this page has been opened for, so an answer about the one before is dropped. */
let asked = 0;
let shown = '';
/** What the usage being fetched is for: who, in which language, and whether it may be asked for. */
let drawingUsage = '';
let filled: Promise<void> | null = null;

const panel = (name: PageSection) => document.querySelector<HTMLElement>(`main > [data-panel="${name}"]`)!;
const side = () => document.getElementById('side-panel') as HTMLDialogElement;
const find = <T extends HTMLElement>(sel: string) => document.querySelector<T>(`main > :is([data-panel="profile"], [data-panel="settings"]) ${sel}`);
const all = (sel: string) => [panel('profile'), panel('settings')].flatMap((p) => [...p.querySelectorAll<HTMLElement>(sel)]);
const words = (): Words => ({ ...host.strings(), ...PAGE_STRINGS[host.lang()] });
/** The quiet line of the row that opens a page: what it is set to now. */
const setLine = (href: string, text: string) => {
  const line = find(`a[href="${href}"] [data-slot="settings-row-description"]`);
  if (line) line.textContent = text;
};

/** Fetch the markup and put it in. A failure is thrown, so the next opening tries again. */
async function fill(): Promise<void> {
  const res = await fetch('/chat/pages/', { credentials: 'same-origin' });
  // Shamwari's own built file, never an answer or anything a person or a model wrote (test/app/markdown.test.ts holds it to that).
  const markup = res.ok ? await res.text() : '';
  const box = new DOMParser().parseFromString(markup, 'text/html');
  const parts = box.querySelectorAll<HTMLElement>('[data-into]');
  if (!parts.length) throw new Error('chat: the pages did not load');

  for (const css of [look, pageLook, workLook, ownLook]) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets.push(sheet);
  }
  box.querySelectorAll<HTMLElement>('[data-page]').forEach((p) => (p.hidden = true));
  box.querySelectorAll('h1, [data-slot="profile-section"] > h2').forEach((el) => el.setAttribute('tabindex', '-1'));
  parts.forEach((part) => (part.dataset.into === 'panel' ? side() : panel(part.dataset.into as PageSection)).replaceChildren(...part.childNodes));
  document.body.append(...box.querySelectorAll('template'));
  bind();
  bindWork(host, words);
  beside.bindPanel(host, words);
  onAppState(drawApp);
}

function bind(): void {
  const on = (sel: string, event: string, run: () => void) => find(sel)?.addEventListener(event, run);
  const chosen = (group: string) => find<HTMLInputElement>(`${group} input:checked`)?.value;
  on('#theme', 'change', () => {
    const theme = chosen('#theme');
    applyTheme(theme === 'light' || theme === 'dark' ? theme : null, true);
    sync();
  });
  on('#lang', 'change', () => host.setLanguage(chosen('#lang') as Language));
  on('#offline-mode', 'click', () => host.toggleOfflineMode());
  on('#install', 'click', () => appState.install?.());
  on('#check-update', 'click', () => appState.check?.());
  on('#delete-history', 'click', () => void host.deleteHistory());
  on('#signout-confirm', 'click', () => void host.signOut(find<HTMLInputElement>('#signout-delete')?.checked ?? false));
  on('#devices-retry', 'click', () => void drawDevices());
  on('#follow', 'click', () => void host.sync()?.then((k) => (k?.status().on ? k.turnOff() : k?.turnOn())));
  on('#follow-add', 'click', () => void host.sync()?.then((k) => k?.addAll()));
  on('#follow-delete', 'click', () => {
    if (confirm(words().followDeleteConfirm)) void host.sync()?.then((k) => k?.deleteFromAccount());
  });
  on('#save-chats', 'click', async () => {
    const s = words();
    const chats = (await host.store.list()).filter((t) => t.messages.length);
    saveText(`shamwari-${new Date().toISOString().slice(0, 10)}`, chats.map((t) => chatText(t, s)).join(`\n${'-'.repeat(40)}\n\n`));
  });
}

/** Show the page at an address, for example `settings/privacy`. An address that is not a page shows the first one. */
export async function show(theHost: PagesHost, section: PageSection, rest = ''): Promise<void> {
  host = theHost;
  await (filled ??= fill().catch((e: unknown) => {
    filled = null;
    throw e;
  }));
  const root = panel(section);
  const inside = root.contains(document.activeElement);
  const wanted = rest ? `${section}/${rest}` : section;
  const pages = [...root.querySelectorAll<HTMLElement>('[data-page]')];
  // `projects/*` is the page of any one project.
  const page = pages.find((p) => p.dataset.page === wanted) ?? pages.find((p) => p.dataset.page!.endsWith('/*') && wanted.startsWith(p.dataset.page!.slice(0, -1))) ?? pages[0]!;
  const before = shown;
  shown = page.dataset.page!.endsWith('/*') ? wanted : page.dataset.page!;
  const here = shown;
  if (isWork(section)) {
    await showWork(section, shown.slice(section.length + 1), page);
    if (here !== shown) return; // another page was opened while this one was read
  }
  pages.forEach((p) => (p.hidden = p !== page));
  root.toggleAttribute('data-inside', !!page.querySelector('[data-slot="profile-section"]'));
  const erase = find<HTMLInputElement>('#signout-delete');
  if (erase && shown === 'settings/sign-out') erase.checked = false; // keeping the messages is the default, every time
  sync();
  if (before === shown && inside) return; // the browser tells of one step twice (popstate, then hashchange)
  if (shown === 'settings/devices') void drawDevices();
  if (before !== shown) root.scrollTop = 0;
  // Focus follows: onto the title of a page a row opened, back onto that row, onto the tab, or onto the page's own title.
  const failed = page.querySelector<HTMLElement>(':scope > .part-failed button');
  const title = failed ?? (isWork(section) ? page.querySelector<HTMLElement>('form input, #search-all') : null) ?? page.querySelector<HTMLElement>('[data-slot="profile-section"] > h2');
  const row = page.querySelector<HTMLElement>(`a[data-slot="mzizi-settings-row"][href="#${before}"]`);
  const tab = inside ? page.querySelector<HTMLElement>('[data-slot="profile-tab"][aria-current]') : null;
  (title ?? row ?? tab ?? root.querySelector<HTMLElement>('h1'))?.focus({ preventScroll: !row });
}

/** Load it all ahead of time, so the first opening is at once and works offline. */
export const prepare = (theHost: PagesHost): Promise<void> => {
  host = theHost;
  return (filled ??= fill()
    .then(() => {
      translate();
      beside.moved();
    })
    .catch(() => {
      filled = null;
    }));
};

/** Every word of the pages and the panel, in the language chosen now. */
function translate(): void {
  const s = words();
  const lang = host.lang();
  for (const root of [...SECTIONS.map(panel), side(), ...document.querySelectorAll<HTMLTemplateElement>('template:is([id^="device-"], #repository-row, #work-rows)')].map((r) => (r instanceof HTMLTemplateElement ? r.content : r))) {
    applyStrings(root, lang);
    root.querySelectorAll<HTMLElement>('[data-t]').forEach((el) => (el.textContent = lookup(s, el.dataset.t!)));
    root.querySelectorAll<HTMLElement>('[data-t-attr]').forEach((el) => {
      for (const pair of el.dataset.tAttr!.split(',')) {
        const [attr, key] = pair.split(':') as [string, string];
        el.setAttribute(attr, lookup(s, key));
      }
    });
  }
}

/** Draw what is set now, in the language chosen now. */
export function sync(): void {
  if (!host) return;
  translate();
  const s = words();
  const lang = host.lang();
  const theme = savedTheme() ?? 'device';
  setLine('#settings/theme', s[theme]);
  all('input[name="theme"]').forEach((i) => ((i as HTMLInputElement).checked = (i as HTMLInputElement).value === theme));
  setLine('#settings/language', LANGUAGES[lang].label);
  all('input[name="lang"]').forEach((i) => ((i as HTMLInputElement).checked = (i as HTMLInputElement).value === lang));

  const off = host.offlineMode();
  const state = off ? s.offlineModeOn : s.offlineModeOff;
  setLine('#settings/offline', state);
  const toggle = find('#offline-mode');
  toggle?.setAttribute('aria-checked', String(off));
  if (toggle) toggle.querySelector('.offline-state')!.textContent = state;

  void refreshWork();
  drawPerson();
  drawApp();
  drawUsage();
  void drawCounts();
  void drawSaved();
  if (host.canAsk() && !person.email && !person.name) void readPerson();
}

function drawApp(): void {
  const s = words();
  setLine('#settings/version', appState.version ?? '…');
  const line = find('.version-line');
  if (line) {
    line.hidden = !appState.version;
    line.querySelector('[data-current-version]')!.textContent = appState.version;
  }
  const check = find<HTMLButtonElement>('#check-update');
  if (check) {
    check.hidden = !appState.check;
    check.disabled = appState.update === 'checking';
  }
  // Without a service worker there is no version to show and nothing to update.
  const about = line?.closest<HTMLElement>('[data-slot="mzizi-settings-group"]');
  if (about) about.hidden = !appState.version && !appState.check;
  const status = find('#update-status');
  const said = { checking: s.checkingUpdates, latest: s.upToDate, updating: s.updating, waiting: s.updateWait, failed: s.updateFailed };
  if (status) status.textContent = appState.update ? said[appState.update] : '';

  const installed = matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  setLine('#settings/install', installed ? s.installed : s.installLine);
  const offer = find('#install');
  if (offer) offer.hidden = installed || !appState.install;
  all('[data-install="done"]').forEach((p) => (p.hidden = !installed));
  // How to do it by hand: only where the browser has no button of its own to offer.
  all('[data-install="how"]').forEach((p) => (p.hidden = installed || !!appState.install));
}

async function drawCounts(): Promise<void> {
  const s = words();
  const { chats, failed, ...rest } = await readEach({ chats: host.store.list(), projects: host.store.projects(), artifacts: host.store.artifacts(), tasks: host.store.tasks() });
  // One that could not be read has no number, not a wrong one.
  for (const name of ['projects', 'artifacts', 'tasks'] as const) setLine(`#${name}`, failed.includes(name) ? '…' : String(rest[name].length));
  if (failed.includes('chats')) return; // the chat itself says so
  const n = chats.filter((t) => t.messages.length).length;
  setLine('#chat', String(n));
  all('[data-fill="chats-here"]').forEach((p) => (p.textContent = n ? s.chatsSaved.replace('{n}', String(n)) : s.noChats));
  const save = find<HTMLButtonElement>('#save-chats');
  if (save) save.disabled = !n;
}

/** Whether chats are saved in the account, and what that changes in what these pages say. */
export async function drawSaved(): Promise<void> {
  if (!host || !filled) return;
  const it = (await host.sync())?.status();
  const s = words();
  const offered = !!it?.available || !!it?.on;
  const row = find('#follow-row');
  if (row) row.hidden = !offered;
  // The lines that say where chats are kept.
  for (const [here, both] of [['savedHere', 'savedBoth'], ['storedHere', 'keptBoth']] as const) {
    all(`:is([data-t="${here}"], [data-t="${both}"])`).forEach((el) => (el.textContent = s[(el.dataset.t = it?.on ? both : here)]));
  }
  find('#delete-both')!.hidden = !it?.on;
  const toggle = find<HTMLButtonElement>('#follow');
  if (!it || !toggle) return;
  setLine('#settings/saved-chats', it.on ? s.offlineModeOn : s.offlineModeOff);
  toggle.disabled = !offered;
  toggle.setAttribute('aria-checked', String(it.on));
  toggle.querySelector('.offline-state')!.textContent = it.on ? s.offlineModeOn : s.offlineModeOff;
  const state = find('#follow-state')!;
  const said = !offered ? s.notKnown : !it.on ? '' : it.needsFamily ? s.followNeedsFamily : it.state === 'busy' ? s.followBusy : it.state === 'waiting' || !host.canAsk() ? s.followWaiting : it.onlyHere ? '' : s.followDone;
  if (state.textContent !== said) state.textContent = said;
  const here = find('#follow-here')!;
  here.hidden = !it.on || !it.onlyHere;
  here.querySelector('p')!.textContent = it.onlyHere === 1 ? s.followHereOne : s.followHere.replace('{n}', String(it.onlyHere));
  find('#follow-left')!.hidden = it.on || !it.inAccount;
}

// ---- the person ------------------------------------------------------------------------------------------------------

/**
 * The name and email come from the session Worker (GET /auth/me) and are kept in the page only, never in storage. When they
 * cannot be read (offline, an older Worker) the card stays "Your profile": it never shows somebody else's name.
 */
function drawPerson(): void {
  const s = words();
  const known = person.name || person.email;
  for (const section of ['profile', 'settings'] as const) {
    const card = panel(section).querySelector<HTMLElement>('[data-slot="mzizi-profile-card"]');
    if (!card) continue;
    if (section === 'profile') {
      card.setAttribute('aria-label', s.yourProfile);
      card.querySelector('h1')!.textContent = known || s.yourProfile;
    }
    const photo = card.querySelector<HTMLElement>('[data-slot="profile-photo"]')!;
    photo.querySelector('span')?.remove();
    const icon = photo.querySelector('svg');
    if (icon) icon.style.display = known ? 'none' : '';
    if (known) {
      const initials = document.createElement('span');
      initials.setAttribute('aria-hidden', 'true');
      initials.textContent = profileInitials(known);
      photo.append(initials);
    }
    // The second line: the email under a name, or the person under the word Settings.
    const line = section === 'settings' ? known || s.yourProfile : person.name && person.email;
    card.querySelector('[data-slot="profile-card-note"]')?.remove();
    if (line) {
      const note = document.createElement('p');
      note.dataset.slot = 'profile-card-note';
      note.textContent = line;
      card.querySelector('[data-slot="profile-card-text"]')!.append(note);
    }
  }
  all('[data-fill="name"]').forEach((el) => (el.textContent = person.name || s.notKnown));
  all('[data-fill="email"]').forEach((el) => (el.textContent = person.email || s.notKnown));
}

async function readPerson(): Promise<void> {
  const mine = asked;
  try {
    const res = await fetch('/auth/me', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const body = (await res.json()) as { name?: unknown; email?: unknown } | null;
    if (mine !== asked) return;
    const text = (v: unknown) => (typeof v === 'string' ? cleanName(v) : '');
    person = { name: text(body?.name), email: text(body?.email) };
    drawPerson();
  } catch {
    /* offline: what the card already shows stays */
  }
}

/** Nobody is known: after a sign-out, or when another person's chats are opened. An answer still on its way is dropped. */
export function forget(): void {
  asked += 1;
  person = { name: '', email: '' };
  find('#devices')?.replaceChildren();
  find('#usage')?.replaceChildren();
  if (filled) beside.closePanel();
  forgetGithubAccount();
  document.querySelectorAll(':is(main > [data-panel], #side-panel) .page-rows').forEach((el) => el.replaceChildren());
  document.querySelectorAll<HTMLInputElement>('main > [data-panel] input[type="search"]').forEach((el) => (el.value = ''));
  if (host) drawPerson();
  if (filled) void refreshWork();
}

/** What they have used of their plan: asked for again each time the page is shown, and only then. */
function drawUsage(): void {
  const el = find('#usage');
  if (!el || shown !== 'profile/usage' || panel('profile').hidden) return;
  const now = `${asked} ${host.lang()} ${host.canAsk()}`;
  if (drawingUsage === now) return; // one step is told twice: one request
  drawingUsage = now;
  void showUsage(el, { apiBase: host.apiBase, ensureKey: () => host.renew(), online: () => host.canAsk(), lang: host.lang() }).finally(() => {
    if (drawingUsage === now) drawingUsage = '';
  });
}

// ---- where they are signed in ----------------------------------------------------------------------------------------

async function drawDevices(said = ''): Promise<void> {
  const list = find('#devices');
  const note = find('#devices-note');
  if (!list || !note) return;
  const tell = (text: string, retry = false) => {
    note.hidden = !text;
    note.querySelector('p')!.textContent = text;
    find('#devices-retry')!.hidden = !retry;
  };
  const s = words();
  if (!host.canAsk()) {
    list.replaceChildren();
    return tell(s.devicesOffline, true);
  }
  const mine = asked;
  try {
    await host.renew(); // the list needs a sign-in that has not lapsed
    const res = await fetch('/auth/devices', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(String(res.status));
    const { devices } = (await res.json()) as { devices: Device[] };
    if (mine !== asked) return; // signed out meanwhile
    list.replaceChildren(...devices.map(deviceRow));
    tell(said);
  } catch {
    if (mine !== asked) return;
    list.replaceChildren();
    tell(s.devicesFailed, true);
  }
}

function deviceRow(d: Device): HTMLElement {
  const s = words();
  const from = document.querySelector<HTMLTemplateElement>(d.form === 'desktop' ? '#device-desktop' : '#device-phone')!;
  const row = from.content.firstElementChild!.cloneNode(true) as HTMLElement;
  const name = d.browser && d.os ? s.browserOnSystem.replace('{browser}', d.browser).replace('{os}', d.os) : (d.browser ?? d.os ?? s.unknownDevice);
  const when = new Date(d.lastActiveAt);
  row.setAttribute('aria-label', name);
  row.querySelector('[data-slot="settings-row-label"]')!.textContent = name;
  row.querySelector('[data-slot="settings-row-description"]')!.textContent = d.current
    ? s.thisDevice
    : Number.isNaN(when.getTime()) ? '' : s.lastActive.replace('{when}', when.toLocaleString(host.lang(), { dateStyle: 'medium', timeStyle: 'short' }));
  const out = row.querySelector('button')!;
  if (d.current) {
    out.parentElement!.remove(); // this one leaves through Sign out, which also asks about the messages
    return row;
  }
  out.setAttribute('aria-label', s.signOutOf.replace('{device}', name));
  out.addEventListener('click', async () => {
    out.disabled = true;
    const ok = await fetch('/auth/devices', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ end: d.id }),
    }).then((r) => r.status === 204 || r.status === 404, () => false); // 404: it had already gone
    await drawDevices(ok ? words().deviceEnded : words().deviceNotEnded);
  });
  return row;
}

/** A chat, project or saved answer has changed: draw the page that lists it again. */
export const refresh = (): void => void (host && filled && refreshWork());

/** The panel beside the chat, from the top bar's button or a saved answer (panel.ts). */
export async function besideChat(theHost: PagesHost, run: (p: typeof beside) => void): Promise<void> {
  host = theHost;
  await (filled ??= fill().catch((e: unknown) => {
    filled = null;
    throw e;
  }));
  translate();
  run(beside);
}
/** The chat has come on the screen, or one of the pages has. */
export const moved = (): void => void filled?.then(() => filled && beside.moved());
