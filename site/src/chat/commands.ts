/**
 * Two lists. Ctrl/Cmd+K opens the commands (issue #329) as a palette anywhere in the chat: every one is something the chat
 * could already do (a button somewhere in the drawer, the top bar or Settings), one keystroke away. "/" in the message box
 * opens what a question can be asked with, above the box: skills now, plugins and connectors once there are any (`picksFor`;
 * owner, 2026-12-28). Nothing here talks to the network. Loaded on first use, so the chat's first load does not carry it.
 *
 * Keyboard: Up and Down move, Enter runs, Escape closes (and leaves what was typed). Both lists are the WAI-ARIA listbox
 * pattern with aria-activedescendant, so focus stays in the field being typed in.
 */
import { appState } from './app-state';
import { chatText, saveText } from './chat-text';
import { h } from './render';
import { LANGUAGES, type Strings } from './strings';
import type { Store, Thread } from './store';
import type { Language } from './types';

export interface CommandHost {
  strings(): Strings;
  thread(): Thread;
  store: Pick<Store, 'skills'>;
  skillsOn(): string[];
  setSkillsOn(ids: string[]): Promise<void>;
  offlineMode(): boolean;
  /** Open a section of the session list (opening the slide-over on a phone). */
  openSection(name: 'chat' | 'projects' | 'tasks' | 'artifacts' | 'plugins' | 'profile' | 'settings', page?: string): void;
  toggleOfflineMode(): void;
  signedIn(): boolean;
  setLanguage(lang: Language): void;
  setTheme(theme: 'dark' | 'light' | null): void;
  say(text: string): void;
  input: HTMLTextAreaElement;
}

interface Command {
  label: string;
  hint?: string;
  /** A line under the label: what it is for. */
  about?: string;
  /** The heading it sits under. */
  group?: string;
  /** More words it is found by. */
  find?: string;
  run(): void | Promise<void>;
}

const el = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);
const press = (sel: string) => () => el(sel)?.click();

/** What "/" picks from: everything a question can be asked with, by kind. Picking one again puts it back. */
export async function picksFor(host: CommandHost): Promise<Command[]> {
  const s = host.strings();
  const out: Command[] = [];
  try {
    const [{ allSkills, titleOf, SKILLS_ON_MAX }, { parseSkillMd }] = await Promise.all([import('./skills'), import('./skill')]);
    const on = host.skillsOn();
    for (const k of await allSkills(host.store)) {
      const p = parseSkillMd(k.skillMd);
      const isOn = on.includes(k.id);
      out.push({
        label: titleOf(k),
        group: s.skillsTab,
        // The first sentence says what it does; the rest says when, which is for Shamwari.
        about: p.ok ? p.skill.description.split(/(?<=\.)\s/)[0] : undefined,
        find: p.ok ? p.skill.name : undefined,
        hint: isOn ? s.offlineModeOn : k.scope === 'platform' ? undefined : s.skillPersonal,
        run: async () => {
          if (!isOn && on.length >= SKILLS_ON_MAX) return host.say(s.skillsMax.replace('{max}', String(SKILLS_ON_MAX)));
          await host.setSkillsOn(isOn ? on.filter((id) => id !== k.id) : [...on, k.id]);
        },
      });
    }
  } catch {
    /* the skills could not be read: the way to their page still works */
  }
  if (el('[data-section="plugins"]')) out.push({ label: s.skillsAll, run: () => host.openSection('plugins') });
  return out;
}

/** Every command that applies right now. */
export function commandsFor(host: CommandHost): Command[] {
  const s = host.strings();
  const th = host.thread();
  const has = th.messages.length > 0;
  const out: Command[] = [
    { label: s.newChat, run: press('#new-chat button') },
    {
      label: s.searchChats,
      run: () => {
        host.openSection('chat');
        if (el('#side-search')?.getAttribute('aria-expanded') !== 'true') el('#side-search')?.click();
        el('#side-filter')?.focus();
      },
    },
    ...(el('[data-section="plugins"]') ? [{ label: s.navPlugins, hint: s.skillsTab, run: () => host.openSection('plugins') }] : []),
    { label: s.projects, run: () => host.openSection('projects') },
    { label: s.tasks, run: () => host.openSection('tasks') },
    { label: s.artifacts, run: () => host.openSection('artifacts') },
  ];
  if (has) {
    out.push(
      { label: th.pinned ? s.unpin : s.pin, run: press('#pin-chat') },
      { label: s.addTask, run: press('#chat-task') },
      { label: s.exportChat, hint: '.txt', run: () => exportChat(th, s) },
      { label: s.deleteChat, run: press('#delete-chat') },
    );
  }
  out.push({ label: s.offlineMode, hint: host.offlineMode() ? s.offlineModeOn : s.offlineModeOff, run: () => host.toggleOfflineMode() });
  for (const [code, { label }] of Object.entries(LANGUAGES)) out.push({ label, hint: s.language, run: () => host.setLanguage(code as Language) });
  out.push(
    { label: s.themeDark, run: () => host.setTheme('dark') },
    { label: s.themeLight, run: () => host.setTheme('light') },
    { label: s.themeDevice, run: () => host.setTheme(null) },
  );
  if (matchMedia('(min-width: 64rem)').matches) out.push({ label: s.collapseChats, run: press('#side-toggle') });
  const mukoko = document.documentElement.dataset.auth === 'mukoko';
  out.push({ label: s.settings, run: () => host.openSection('settings') });
  if (mukoko) out.push({ label: s.yourProfile, run: () => host.openSection('profile') });
  if (appState.install) out.push({ label: s.install, run: appState.install });
  if (host.signedIn()) out.push({ label: mukoko ? s.signOut : s.authDevClear, run: () => host.openSection('settings', 'sign-out') });
  out.push({ label: s.disclaimerLink, run: () => location.assign('/chat/disclaimer/') });
  return out;
}

/** The open chat as a text file, saved from this device. */
const exportChat = (th: Thread, s: Strings) =>
  saveText((th.title || 'shamwari').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 60) || 'shamwari', chatText(th, s));

/** A listbox of commands, narrowed by a query, with one active option. */
class List {
  readonly ul: HTMLUListElement;
  private all: Command[] = [];
  private shown: Command[] = [];
  private active = 0;
  constructor(
    id: string,
    label: string,
    private field: HTMLElement,
    private onRun: (c: Command) => void,
  ) {
    this.ul = h('ul', { id, class: 'cmd-list', role: 'listbox', 'aria-label': label });
    // A press on an option must not take focus from the field being typed in.
    this.ul.addEventListener('mousedown', (e) => e.preventDefault());
  }
  set(all: Command[]) {
    this.all = all;
  }
  get count() {
    return this.shown.length;
  }
  filter(q: string, empty: string) {
    const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
    this.shown = this.all.filter((c) => words.every((w) => `${c.label} ${c.hint ?? ''} ${c.group ?? ''} ${c.find ?? ''}`.toLowerCase().includes(w)));
    this.active = 0;
    this.ul.replaceChildren(
      ...(this.shown.length
        ? this.shown.flatMap((c, i) => {
            const words = h('span', {}, c.label, c.about ? h('small', {}, c.about) : null);
            const li = h('li', { id: `${this.ul.id}-${i}`, role: 'option', 'aria-selected': 'false' }, words, c.hint ? h('span', { class: 'cmd-hint' }, c.hint) : null);
            li.addEventListener('click', () => this.onRun(c));
            li.addEventListener('mousemove', () => this.select(i));
            return c.group && c.group !== this.shown[i - 1]?.group ? [h('li', { class: 'cmd-group', role: 'presentation' }, c.group), li] : [li];
          })
        : [h('li', { class: 'cmd-empty', role: 'presentation' }, empty)]),
    );
    this.select(0);
  }
  select(i: number) {
    if (!this.shown.length) {
      this.field.removeAttribute('aria-activedescendant');
      return;
    }
    this.active = (i + this.shown.length) % this.shown.length;
    const options = this.ul.querySelectorAll<HTMLElement>('[role="option"]');
    options.forEach((o, k) => o.setAttribute('aria-selected', String(k === this.active)));
    const on = options[this.active]!;
    this.field.setAttribute('aria-activedescendant', on.id);
    on.scrollIntoView({ block: 'nearest' });
  }
  /** Up, Down and Enter. True when the key was the list's. */
  key(e: KeyboardEvent): boolean {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      this.select(this.active + (e.key === 'ArrowDown' ? 1 : -1));
      return true;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && this.shown.length) {
      e.preventDefault();
      this.onRun(this.shown[this.active]!);
      return true;
    }
    return false;
  }
}

// ---- the palette (Ctrl/Cmd+K) --------------------------------------------------------------------------------------

let dialog: HTMLDialogElement | null = null;
let palette: List | null = null;
let field: HTMLInputElement | null = null;

export function openPalette(host: CommandHost): void {
  closeSlash(host);
  const s = host.strings();
  if (!dialog) {
    field = h('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'cmd-list', 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false' });
    palette = new List('cmd-list', '', field, (c) => {
      dialog!.close();
      void c.run();
    });
    dialog = h('dialog', { class: 'palette' }, field, palette.ul);
    field.addEventListener('input', () => palette!.filter(field!.value, host.strings().commandsEmpty));
    field.addEventListener('keydown', (e) => palette!.key(e));
    // A press on the dim edge closes it.
    dialog.addEventListener('click', (e) => e.target === dialog && dialog!.close());
    document.body.append(dialog);
  }
  if (dialog.open) return;
  dialog.setAttribute('aria-label', s.commands);
  palette!.ul.setAttribute('aria-label', s.commands);
  field!.setAttribute('aria-label', s.commandPlaceholder);
  field!.placeholder = s.commandPlaceholder;
  field!.value = '';
  palette!.set(commandsFor(host));
  palette!.filter('', s.commandsEmpty);
  dialog.showModal();
  field!.focus();
}

// ---- the "/" list (in the message box) -----------------------------------------------------------------------------

let slashBox: HTMLElement | null = null;
let slash: List | null = null;
/** Where the "/" that was closed with Escape sits: it stays closed until that "/" is gone. */
let dismissed = -1;
let loading = 0;

const slashOpen = () => !!slashBox && !slashBox.hidden;

/** The "/word" the person is typing: at the start of the message or after a space, up to the cursor. */
function typed(input: HTMLTextAreaElement): { at: number; end: number; word: string } | null {
  const end = input.selectionStart;
  const m = /(?:^|\s)\/([\p{L}\p{N}-]*)$/u.exec(input.value.slice(0, end));
  return m ? { at: end - m[1]!.length - 1, end, word: m[1]! } : null;
}

export function closeSlash(host: CommandHost): void {
  loading++;
  if (!slashOpen()) return;
  slashBox!.hidden = true;
  for (const a of ['aria-controls', 'aria-activedescendant', 'aria-autocomplete', 'aria-expanded']) host.input.removeAttribute(a);
}

/** Called on every change to the message box. With nothing that matches, the list goes: "/" is then only a character. */
export async function onSlashInput(host: CommandHost): Promise<void> {
  const now = typed(host.input);
  if (now?.at !== dismissed) dismissed = -1;
  if (!now || dismissed >= 0) return closeSlash(host);
  const s = host.strings();
  if (!slashBox) {
    slash = new List('slash-list', '', host.input, (c) => {
      const t = typed(host.input);
      closeSlash(host);
      // Only the "/word" goes: what else was written stays.
      if (t) host.input.setRangeText('', t.at, t.end, 'end');
      host.input.dispatchEvent(new Event('input', { bubbles: true }));
      void c.run();
    });
    slashBox = h('div', { class: 'slash-menu', hidden: true }, slash.ul);
    document.querySelector('.dock')?.append(slashBox);
  }
  slash!.ul.setAttribute('aria-label', s.skillsTab);
  if (!slashOpen()) {
    const ticket = ++loading;
    const list = await picksFor(host);
    if (ticket !== loading) return;
    slash!.set(list);
  }
  slash!.filter(typed(host.input)?.word ?? '', s.commandsEmpty);
  if (!slash!.count) return closeSlash(host);
  if (slashOpen()) return;
  slashBox.hidden = false;
  // All of it between the top of what can be seen (the keyboard may be up) and the message box.
  const room = document.querySelector('.dock')!.getBoundingClientRect().top - (window.visualViewport?.offsetTop ?? 0);
  slashBox.style.maxHeight = `${Math.round(Math.max(room * 0.9, 120))}px`;
  host.input.setAttribute('aria-controls', 'slash-list');
  host.input.setAttribute('aria-autocomplete', 'list');
}

/** The Plugins row of the plus sheet: put the "/" there for the person, after what they have written. */
export function startSlash(host: CommandHost): void {
  const { input } = host;
  input.focus();
  dismissed = -1;
  const gap = input.value && !/\s$/.test(input.value) ? ' ' : '';
  input.setRangeText(`${gap}/`, input.value.length, input.value.length, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The message box's keys while the list is open. True when the list took the key (Enter then does not send). */
export function onSlashKey(host: CommandHost, e: KeyboardEvent): boolean {
  if (!slashOpen()) return false;
  if (e.key === 'Escape') {
    e.preventDefault();
    dismissed = typed(host.input)?.at ?? -1;
    closeSlash(host);
    return true;
  }
  return slash!.key(e);
}
