/**
 * Two lists. Ctrl/Cmd+K opens the commands (issue #329) as a palette anywhere in the chat: every one is something the chat
 * could already do (a button somewhere in the drawer, the top bar or Settings), one keystroke away. "/" in the message box
 * opens what a question can be asked with, above the box: skills now, plugins and connectors once there are any (`picksFor`;
 * owner, 2026-12-28). Nothing here talks to the network. Loaded on first use, so the chat's first load does not carry it.
 *
 * Keyboard: Up and Down move, Enter runs, Escape closes (and leaves what was typed). Focus stays in the field being typed in.
 */
import { controlPicks, fillPicks, typedPick, type PickControl, type PickDetail } from '@bundu/ui/app/pick-list-control';
import { appState } from './app-state';
import { chatText, saveText } from './chat-text';
import { h } from './render';
import { LANGUAGES, type Strings } from './strings';
import type { Thread } from './store';
import type { SkillStore } from './skills';
import type { Language } from './types';

export interface CommandHost {
  strings(): Strings;
  thread(): Thread;
  store: SkillStore;
  skillsOn(): string[];
  setSkillsOn(ids: string[]): Promise<void>;
  offlineMode(): boolean;
  /** Open a section of the session list (opening the slide-over on a phone). */
  openSection(name: 'chat' | 'search' | 'projects' | 'tasks' | 'artifacts' | 'plugins' | 'profile' | 'settings', page?: string): void;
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
    const [{ enabledSkills, titleOf, SKILLS_ON_MAX }, { parseSkillMd }] = await Promise.all([import('./skills'), import('./skill')]);
    const available = await enabledSkills(host.store);
    const on = host.skillsOn().filter((id) => available.some((k) => k.id === id));
    for (const k of available) {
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
      label: s.search,
      run: () => host.openSection('search'),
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

// ---- both lists are Mzizi's pick list: its markup, its keys, its look (@bundu/ui app/PickList) -----------------------

/** An empty pick list, as PickList.astro draws one. */
const pickList = (id: string, more: Record<string, string>, ...inside: HTMLElement[]) => h('div', { id, role: 'listbox', 'data-slot': 'mzizi-pick-list', ...more }, ...inside);

/** Draw commands into a list. What is picked comes back by its place in them. */
const fill = (list: HTMLElement, all: Command[]) => fillPicks(list, all.map(({ run: _, ...words }, i) => ({ value: String(i), ...words })));
const picked = (e: Event) => Number((e as CustomEvent<PickDetail>).detail.value);

// ---- the palette (Ctrl/Cmd+K) --------------------------------------------------------------------------------------

let palette: { dialog: HTMLDialogElement; field: HTMLInputElement; list: HTMLElement; empty: HTMLElement; control: PickControl } | null = null;
let shown: Command[] = [];

function makePalette() {
  const field = h('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', autocomplete: 'off', spellcheck: 'false' });
  const empty = h('div', { 'data-slot': 'pick-empty', hidden: true });
  const list = pickList('cmd-list', {}, empty);
  const dialog = h('dialog', { 'data-slot': 'command-dialog' }, field, list);
  document.body.append(dialog);
  list.addEventListener('mzizi-pick', (e) => {
    dialog.close();
    void shown[picked(e)]?.run();
  });
  // A press on the dim edge closes it.
  dialog.addEventListener('click', (e) => e.target === dialog && dialog.close());
  return { dialog, field, list, empty, control: controlPicks(list, field) };
}

export function openPalette(host: CommandHost): void {
  slash?.control.close();
  const s = host.strings();
  const { dialog, field, list, empty, control } = (palette ??= makePalette());
  if (dialog.open) return;
  dialog.setAttribute('aria-label', s.commands);
  list.setAttribute('aria-label', s.commands);
  field.setAttribute('aria-label', s.commandPlaceholder);
  field.placeholder = s.commandPlaceholder;
  field.value = '';
  empty.textContent = s.commandsEmpty;
  shown = commandsFor(host);
  fill(list, shown);
  dialog.showModal();
  control.refresh();
  field.focus();
}

// ---- the "/" list (in the message box) -----------------------------------------------------------------------------

let slash: { list: HTMLElement; control: PickControl } | null = null;
let picks: Command[] = [];
/** The "/" the list was last filled for: its place, the chat, and what was on. Another one reads the skills again. */
let filledFor = '';

function makeSlash(host: CommandHost) {
  // tabindex: with enough skills the list scrolls, and a scrolling box must be reachable from a keyboard.
  const list = pickList('slash-list', { 'data-trigger': '/', hidden: '', tabindex: '0' });
  host.input.form!.prepend(list);
  list.addEventListener('mzizi-pick', (e) => void picks[picked(e)]?.run());
  return { list, control: controlPicks(list, host.input) };
}

/** Called on every change to the message box: a new "/" reads what can be picked. The list opens, narrows and closes by itself. */
export async function onSlashInput(host: CommandHost): Promise<void> {
  const { input } = host;
  const now = typedPick(input.value, input.selectionStart, '/');
  const key = now ? [now.at, host.thread().id, ...host.skillsOn()].join() : '';
  if (key === filledFor) return;
  filledFor = key;
  if (!now) return;
  const all = await picksFor(host);
  if (key !== filledFor) return; // the "/" went, or another one was typed, while the skills were read
  picks = all;
  slash ??= makeSlash(host);
  slash.list.setAttribute('aria-label', host.strings().skillsTab);
  fill(slash.list, picks);
  // Closed so far, as it had nothing to show: the same word is read again. Open already: the rows are new, the place is kept.
  if (slash.list.hidden) input.dispatchEvent(new Event('input', { bubbles: true }));
  else slash.control.refresh();
}

/** The Plugins row of the plus sheet: put the "/" there for the person, after what they have written. */
export function startSlash(host: CommandHost): void {
  const { input } = host;
  input.focus();
  const gap = input.value && !/\s$/.test(input.value) ? ' ' : '';
  input.setRangeText(`${gap}/`, input.value.length, input.value.length, 'end');
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
