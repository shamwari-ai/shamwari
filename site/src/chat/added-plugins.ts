import { h } from './render';
import { pluginEnabled, pluginSetting, setPluginEnabled } from './plugin-state';
import { pluginSearchText, refreshPluginFilter } from './plugin-filter';
import { parseSkillMd } from './skill';
import type { RepositoriesHost } from './repositories-ui';
import { fillRows, type Words } from './rows';
import { isOurs } from './skills';
import type { SkillsHost } from './skills-ui';
import type { SkillRecord } from './store';

/**
 * Plugins a person adds from GitHub (shamwari-ai/shamwari#493), on the Plugins tab. The gateway reads the repository
 * (gateway/src/added-skills.ts) and the person sees every skill word for word before adding it. Strangers wrote all of it, so
 * nothing here is ever set as markup, and only the gateway's word makes one "checked": a version on our own marketplace. The
 * rest is the same for both.
 *
 * What is kept on this device is each skill as it was then, with the commit. A question sends only where the skill is; the gateway
 * holds the same text. A newer version is never taken by itself: the person looks inside and adds it again.
 */
export type AddedHost = SkillsHost & Pick<RepositoriesHost, 'apiBase' | 'canAsk' | 'renew'> & { store: { generation: number; readonly key: string | null } };

const TIMEOUT_MS = 20_000;
const SKILLS_SHOWN = 30;
const COMMIT = /^[0-9a-f]{40}$/;
const NAME = /^(?=.{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;

interface Found {
  /** With the gateway's word on whether we checked this version. The page asks our list again: a version can be taken off it later. */
  from: Omit<NonNullable<SkillRecord['from']>, 'name'>;
  description: string;
  license: string;
  skills: { name: string; text: string }[];
  leftOut: { name: string; why: string }[];
  more: number;
  notUsed: string[];
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const line = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const put = (t: string, v: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));

/** A plugin on our marketplace, as the gateway lists it. */
type Listed = Pick<Found['from'], 'repository' | 'path' | 'commit'> & { name: string; description: string };

let host: AddedHost;
let words: () => Words;
let bound = false;
/** Counts what was asked for: an answer to an older question, or for somebody who has signed out, is dropped. */
let turn = 0;
/** Whose page it was drawn for: what one person was looking at is not left open for the next. */
let drawnFor = -1;
/** Null until we have it, and when it cannot be had. */
let listed: Listed[] | null = null;
/** The list is on its way: the page is drawn more than once as it opens. */
let asking = false;
let listDraw = 0;
/** Where the person was, to go back to. */
let asker: HTMLElement;

const tell = (text: string) => void ($('plugin-note').textContent = text);
const sameOne = (a: Pick<Found['from'], 'repository' | 'path'>, b: Pick<Found['from'], 'repository' | 'path'>) => a.repository.toLowerCase() === b.repository.toLowerCase() && a.path === b.path;
/** A plugin goes by its address: the name it gives itself could pass for one of ours. One on our list goes by the name we gave it there. */
const nameOf = (f: Found['from']) => listed?.find((c) => sameOne(c, f) && (c.commit === f.commit || isOurs(f)))?.name ?? [f.repository, f.path].filter(Boolean).join('/');

function parse(body: unknown, s: Words): Found | null {
  const p = ((body as { plugin?: unknown } | null)?.plugin ?? {}) as Record<string, unknown>;
  const repository = line(p.repository, 140);
  const path = typeof p.path === 'string' ? p.path : null;
  if (!repository || path === null || typeof p.commit !== 'string' || !COMMIT.test(p.commit)) return null;
  const also = (p.also ?? {}) as Record<string, unknown>;
  const hosts = Array.isArray(also.mcp_hosts) ? also.mcp_hosts.map((x) => line(x, 100)).filter(Boolean) : [];
  return {
    from: { repository, path, commit: p.commit, ...(p.checked === true && { checked: true as const }) },
    description: line(p.description, 400),
    license: line(p.license, 60),
    skills: list(p.skills).flatMap((k) => (typeof k.name === 'string' && NAME.test(k.name) && typeof k.text === 'string' ? [{ name: k.name, text: k.text }] : [])).slice(0, SKILLS_SHOWN),
    leftOut: list(p.left_out).map((k) => ({ name: line(k.name, 64), why: line(k.why, 20) })).slice(0, SKILLS_SHOWN),
    more: typeof p.more === 'number' ? p.more : 0,
    notUsed: [
      ...(hosts.length ? [put(s.pluginHasServers, { hosts: hosts.join(', ') })] : []),
      ...(also.local_servers ? [s.pluginHasPrograms] : []),
      ...(also.commands ? [s.pluginHasCommands] : []),
      ...(also.agents ? [s.pluginHasAgents] : []),
      ...(also.hooks ? [s.pluginHasHooks] : []),
    ],
  };
}

/** Null when nobody is signed in, or there is no internet. */
async function call(what: 'read' | 'checked', body?: object): Promise<Response | null> {
  const key = host.canAsk() ? await host.renew() : null;
  if (!key) return null;
  return fetch(`${host.apiBase.replace(/\/+$/, '')}/v1/plugins/${what}`, {
    headers: { Authorization: `Bearer ${key}`, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** What is in a plugin, the folders to choose from, or the words for why it cannot be read. */
async function look(repository: string, path?: string, commit?: string): Promise<Found | { choices: string[] } | string> {
  const s = words();
  try {
    const res = await call('read', { repository, ...(path !== undefined && { path }), ...(commit && { commit }) });
    if (!res) return s.pluginOffline;
    const why: Record<number, string> = { 400: s.repositoryInvalid, 401: s.pluginOffline, 403: s.pluginOffline, 404: s.repositoryNotFound, 413: s.pluginTooLarge, 422: s.pluginNotOne, 429: s.repositoryTooMany };
    if (why[res.status]) return why[res.status]!;
    const body = (await res.json()) as { choices?: unknown };
    if (res.status === 409) return { choices: Array.isArray(body.choices) ? body.choices.filter((c) => typeof c === 'string') : [] };
    return (res.ok && parse(body, s)) || s.repositoryFailed;
  } catch {
    return s.repositoryFailed;
  }
}

const back = () => (asker.isConnected ? asker : $('plugin-note')).focus();
const shut = () => $('plugin-found').replaceChildren();
function open(...parts: (HTMLElement | null)[]) {
  $('plugin-found').replaceChildren(...parts.filter((p) => !!p));
  $('plugin-found').querySelector<HTMLElement>('h3')?.focus();
}

function show(f: Found) {
  const s = words();
  const why: Record<string, string> = { too_long: s.pluginTooLong, hidden_text: s.pluginHidden, bad_name: s.pluginBadName };
  const add = h('button', { type: 'button', class: 'btn primary' }, s.pluginAdd);
  const gen = host.store.generation;
  const cancel = h('button', { type: 'button', class: 'btn' }, s.cancel);
  add.addEventListener('click', () => void keep(f, add, gen));
  cancel.addEventListener('click', () => {
    shut();
    back();
  });
  tell('');
  open(
    h('h3', { tabindex: '-1' }, nameOf(f.from)),
    f.description ? h('p', {}, f.description) : null,
    h('p', {}, h('strong', {}, f.from.checked ? s.pluginChecked : s.pluginUnchecked)),
    f.license ? h('p', {}, put(s.pluginLicence, { licence: f.license })) : null,
    ...f.skills.map((k) => h('details', {}, h('summary', {}, k.name), h('p', { class: 'page-text' }, k.text))),
    f.skills.length ? null : h('p', {}, s.pluginNoSkills),
    f.leftOut.length ? h('p', {}, put(s.pluginLeftOut, { names: f.leftOut.map((k) => `${k.name} (${why[k.why] ?? s.pluginTooMany})`).join(', ') })) : null,
    f.more ? h('p', {}, put(s.pluginMore, { n: f.more })) : null,
    f.notUsed.length ? h('p', {}, put(s.pluginNotUsed, { things: f.notUsed.join(', ') })) : null,
    h('div', { class: 'page-actions' }, f.skills.length ? add : null, cancel),
  );
}

/** Keep its skills, in place of the ones an earlier look at the same plugin left. */
async function keep(f: Found, button: HTMLButtonElement, gen: number) {
  const s = words();
  button.disabled = true;
  try {
    const old = (await host.store.skills()).filter((k) => k.from && sameOne(k.from, f.from));
    if (gen !== host.store.generation) return;
    const now = Date.now();
    const next = f.skills.map(({ name, text }): SkillRecord => {
      // The same one keeps its id, so a chat it is picked in keeps it. One that was removed and is added again is new, so it is on nowhere.
      const was = old.find((k) => k.from!.name === name);
      return { id: was?.id ?? crypto.randomUUID(), source: 'plugin', scope: 'platform', skillMd: text, from: { ...f.from, name }, createdAt: was?.createdAt ?? now, updatedAt: now };
    });
    for (const k of next) {
      if (gen !== host.store.generation) return;
      await host.store.putSkill(k);
    }
    await forget(old.filter((k) => !next.some((n) => n.id === k.id)));
  } catch {
    button.disabled = false;
    return host.say(s.storageFailed);
  }
  shut();
  $<HTMLInputElement>('plugin-repository').value = '';
  tell(put(isOurs(f.from) ? s.pluginAddedOurs : s.pluginAdded, { name: nameOf(f.from) }));
  await drawAdded();
  back();
}

async function forget(gone: SkillRecord[]) {
  for (const k of gone) await host.store.removeSkill(k.id);
  const on = host.onInChat();
  const left = on.filter((id) => !gone.some((k) => k.id === id));
  if (left.length < on.length) await host.setOnInChat(left);
}

function blankRow(label: string, description: string): HTMLElement {
  const el = $<HTMLTemplateElement>('repository-row').content.firstElementChild!.cloneNode(true) as HTMLElement;
  el.setAttribute('aria-label', label);
  el.querySelector('[data-slot="settings-row-label"]')!.textContent = label;
  el.querySelector('[data-slot="settings-row-description"]')!.textContent = description;
  return el;
}

function pluginSwitch(from: Found['from'], name: string, skills: SkillRecord[]): HTMLButtonElement {
  const s = words();
  const setting = pluginSetting(host.store.key, from);
  const gen = host.store.generation;
  const b = h('button', { type: 'button', class: 'btn offline-switch', role: 'switch', 'aria-label': name, 'data-plugin-switch': setting }) as HTMLButtonElement;
  const show = (button: HTMLElement, enabled: boolean) => {
    button.setAttribute('aria-checked', String(enabled));
    button.textContent = enabled ? s.offlineModeOn : s.offlineModeOff;
  };
  show(b, pluginEnabled(setting));
  b.addEventListener('click', () => {
    if (gen !== host.store.generation) return;
    const enabled = !pluginEnabled(setting);
    try {
      setPluginEnabled(setting, enabled);
    } catch {
      return host.say(s.storageFailed);
    }
    for (const button of document.querySelectorAll<HTMLElement>('[data-plugin-switch]')) {
      if (button.dataset.pluginSwitch === setting) show(button, enabled);
    }
    if (enabled) return;
    const on = host.onInChat();
    const left = on.filter((id) => !skills.some((k) => k.id === id));
    if (left.length !== on.length) void host.setOnInChat(left).catch(() => host.say(s.storageFailed));
  });
  return b;
}

/** With this version already added, the checked row can manage it. Otherwise it offers a preview. */
function checkedRow(p: Listed, added?: SkillRecord[]): HTMLElement {
  const s = words();
  const el = blankRow(p.name, [p.description, added && s.pluginIsAdded].filter(Boolean).join(' · '));
  el.dataset.pluginSearch = pluginSearchText(p.name, p.description, p.repository, p.path, ...((added ?? []).map((k) => k.from?.name)));
  const button = el.querySelector('button')!;
  if (added) {
    button.replaceWith(pluginSwitch(p, p.name, added));
    return el;
  }
  button.textContent = s.pluginLook;
  button.setAttribute('aria-label', `${s.pluginLook}: ${p.name}`);
  button.addEventListener('click', () => void ask(p.repository, p.path, p.commit, button));
  return el;
}

/** Our own list. When it cannot be had, or has nothing on it, the page is as it was without it. */
async function drawListed() {
  const gen = host.store.generation;
  asking = true;
  $('checked-list')?.setAttribute('aria-busy', 'true');
  refreshPluginFilter(words().noMatch);
  const res = await call('checked').catch(() => null);
  const body = res?.ok ? ((await res.json().catch(() => null)) as { plugins?: unknown } | null) : null;
  if (gen !== host.store.generation) return;
  asking = false;
  $('checked-list')?.removeAttribute('aria-busy');
  listed = Array.isArray(body?.plugins) ? list(body.plugins).flatMap((p) => {
    const [repository, name] = [line(p.repository, 140), line(p.name, 80)];
    return repository && name && typeof p.path === 'string' && typeof p.commit === 'string' && COMMIT.test(p.commit) ? [{ repository, name, path: p.path, commit: p.commit, description: line(p.description, 300) }] : [];
  }) : null;
  await drawAdded();
}

function row(f: Found['from'], skills: SkillRecord[]): HTMLElement {
  const s = words();
  // Asked of our list as it is now, never of what this device keeps. Without the list, neither is said.
  const now = listed?.find((c) => sameOne(c, f));
  const known = listed ? [now && skills.every((k) => k.from!.commit === now.commit) ? s.skillChecked : now && isOurs(f) ? s.pluginNewer : s.skillUnchecked] : [];
  const el = blankRow(nameOf(f), `${[...known, ''].join(' · ')}${skills.map((k) => k.from!.name).join(', ')}`);
  const descriptions = skills.map((k) => {
    const parsed = parseSkillMd(k.skillMd);
    return parsed.ok ? parsed.skill.description : parsed.partial?.description;
  });
  el.dataset.pluginSearch = pluginSearchText(nameOf(f), f.repository, f.path, ...skills.map((k) => k.from?.name), ...descriptions);
  const remove = el.querySelector('button')!;
  remove.before(pluginSwitch(f, nameOf(f), skills));
  remove.setAttribute('aria-label', put(s.repositoryRemove, { name: nameOf(f) }));
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    try {
      await forget(skills);
    } catch {
      remove.disabled = false;
      return host.say(s.storageFailed);
    }
    tell(put(s.repositoryRemoved, { name: nameOf(f) }));
    await drawAdded();
    $('plugin-repository').focus();
  });
  return el;
}

async function drawAdded() {
  const gen = host.store.generation;
  const mine = ++listDraw;
  $('added-list').setAttribute('aria-busy', 'true');
  refreshPluginFilter(words().noMatch);
  const records = await host.store.skills().catch(() => null);
  const kept = records?.filter((k) => k.from) ?? [];
  if (gen !== host.store.generation || mine !== listDraw) return;
  $('added-list').removeAttribute('aria-busy');
  const plugins: { from: Found['from']; skills: SkillRecord[] }[] = [];
  for (const k of kept) {
    const p = plugins.find((x) => sameOne(x.from, k.from!));
    if (p) p.skills.push(k);
    else plugins.push({ from: k.from!, skills: [k] });
  }
  plugins.sort((a, b) => nameOf(a.from).localeCompare(nameOf(b.from)));
  fillRows('added-list', plugins.map((p) => row(p.from, p.skills.sort((a, b) => a.from!.name.localeCompare(b.from!.name)))), records === null ? words().storageFailed : words().addedEmpty);
  const ours = listed ?? [];
  // A page kept for offline use can be older than this script.
  if ($('checked-plugins')) {
    $('checked-plugins').hidden = !ours.length;
    fillRows('checked-list', ours.map((c) => checkedRow(c, plugins.find((p) => sameOne(p.from, c) && p.from.commit === c.commit)?.skills)), '');
  }
  refreshPluginFilter(words().noMatch);
}

async function ask(repository: string, path?: string, commit?: string, by: HTMLElement = $('plugin-repository')) {
  asker = by;
  // What is inside is shown under the list it was asked from.
  $(commit ? 'checked-look' : 'plugin-look').append($('plugin-note'), $('plugin-found'));
  const [mine, gen, s] = [++turn, host.store.generation, words()];
  shut();
  tell(s.repositoryChecking);
  const got = await look(repository, path, commit);
  if (mine !== turn || gen !== host.store.generation) return;
  if (typeof got === 'string') return tell(got);
  if ('from' in got) return show(got);
  tell('');
  const each = got.choices.map((c) => {
    const b = h('button', { type: 'button', class: 'btn' }, c || repository);
    b.addEventListener('click', () => void ask(repository, c));
    return b;
  });
  open(h('h3', { tabindex: '-1' }, s.pluginChoose), ...each);
}

export async function drawAddedPlugins(theHost: AddedHost, theWords: () => Words): Promise<void> {
  host = theHost;
  words = theWords;
  if (!bound) {
    bound = true;
    $('plugin-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $<HTMLInputElement>('plugin-repository').value.trim();
      const folder = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/tree\/(?:HEAD|main)\/([^?#]+?)\/?(?:[?#].*)?$/i.exec(name);
      if (folder) void ask(folder[1]!, folder[2]!);
      else if (name) void ask(name);
    });
  }
  if (drawnFor !== host.store.generation) {
    drawnFor = host.store.generation;
    listed = null;
    asking = false;
    // Remove account-specific rows before awaiting any new account reads.
    $('added-list').replaceChildren();
    $('checked-list')?.replaceChildren();
    $('checked-list')?.removeAttribute('aria-busy');
    if ($('checked-plugins')) $('checked-plugins').hidden = true;
    shut();
    tell('');
  }
  if (!listed && !asking) void drawListed();
  await drawAdded();
}
