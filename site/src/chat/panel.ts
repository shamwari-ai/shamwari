import { projectRow } from './project-icon';
import { h, plainText, sizeLabel } from './render';
import { allSkills, titleOf } from './skills';
import type { Artifact, AttachmentMeta, Store, Thread } from './store';
import { taskRow, tasksOf } from './tasks-ui';
import type { Citation } from './types';
import { artifactProjectId, artifactRow } from './artifacts-ui';
import { fillRows, readEach, rowOf, showFailed, type Words } from './rows';
import { beside, refreshWork, type WorkHost } from './work';

/**
 * The panel beside the chat: what this chat works with, its tasks, the answers kept from it, and one of those opened. On a wide
 * screen it is a column that stays while the chat goes on; on a smaller one it is a sheet from the bottom that a person opens. It
 * is made of the rows and cards every page uses (rows.ts) and shows only what is on this device: it asks nobody anything.
 */
export interface PanelHost extends Omit<WorkHost, 'store'> {
  store: WorkHost['store'] & Pick<Store, 'putArtifact' | 'removeArtifact'>;
  /** The chat on the screen. */
  thread(): Thread;
  /** Whether it is the chat that is on the screen, and not one of the pages. */
  inChat(): boolean;
  openFile(a: AttachmentMeta): void;
  /** A saved answer was changed or removed here. */
  changed(): void;
}
type Tab = 'context' | 'tasks' | 'artifacts' | 'artifact';

let host: PanelHost;
let words: () => Words;
let tab: Tab = 'context';
let shown: Artifact | null = null;
let shownFor = -1;
let drawn = 0;

const KEY = 'shamwari.panel';
const wide = matchMedia('(min-width: 64rem)');
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const panel = () => $<HTMLDialogElement>('side-panel');
const button = () => $('panel-open');
const fill = (id: string, rows: HTMLElement[]) => {
  fillRows(id, rows, '');
  $(id).closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!.hidden = !rows.length;
  return rows.length;
};
const wanted = () => {
  try {
    return localStorage.getItem(KEY) === 'open';
  } catch {
    return false; // no storage: it starts closed
  }
};
/** Only a column is remembered. A sheet over the chat never opens by itself. */
const remember = (open: boolean) => {
  if (!wide.matches) return;
  try {
    localStorage.setItem(KEY, open ? 'open' : 'closed');
  } catch {
    /* the choice holds for this visit only */
  }
};

/** Each source once, however many answers it stands behind. */
export function sourcesOf(messages: Thread['messages']): Citation[] {
  const seen = new Map<string, Citation>();
  for (const m of messages) for (const c of m.answer?.citations ?? []) seen.set(`${c.title}\n${c.heading ?? ''}`, c);
  return [...seen.values()];
}
const sourceRow = (c: Citation): HTMLElement => {
  const row = rowOf('source', { label: c.heading || c.title, description: [c.heading && c.title, c.authority].filter(Boolean).join(' · '), href: c.url ?? '' });
  if (c.url) Object.assign(row, { target: '_blank', rel: 'noopener noreferrer' });
  else row.removeAttribute('href');
  return row;
};

async function draw(): Promise<void> {
  if (!panel().open) return;
  const turn = ++drawn;
  const s = words();
  const t = host.thread();
  const gen = host.store.generation;
  // Each on its own: one that cannot be read says so in its own card and leaves the others as they are.
  const { projects, tasks, artifacts, skills, chats, failed } = await readEach({ projects: host.store.projects(), tasks: host.store.tasks(), artifacts: host.store.artifacts(), skills: allSkills(host.store), chats: host.chats() });
  if (turn !== drawn || gen !== host.store.generation) return; // drawn again, or somebody else's, meanwhile
  const project = projects.find((p) => p.id === t.projectId);
  fillRows('chat-in-project', [project ? projectRow(project) : h('p', { class: 'page-empty' }, `${s.notInProject}. ${s.notInProjectLine}`)], '');
  const picked = t.skills ?? [];
  const used = t.messages.flatMap((m) => m.skills ?? []);
  const files = t.messages.flatMap((m) => m.attachments ?? []);
  const found =
    fill('chat-skills', skills.filter((k) => picked.includes(k.id) || used.includes(k.id)).map((k) => rowOf('skill', { label: titleOf(k), description: picked.includes(k.id) ? s.skillPicked : s.skillUsed, href: `#plugins/skill/${k.id}` }))) +
    fill('chat-files', files.map((f) => rowOf('file', { label: f.name, description: `${sizeLabel(f.size)} · ${s.attachKept} ${s.attachLocalOnly}`, href: '#chat', open: () => host.openFile(f) }))) +
    fill('chat-sources', sourcesOf(t.messages).map(sourceRow));
  $('chat-context-empty').hidden = found > 0 || failed.includes('skills');
  fillRows('chat-tasks', tasksOf(tasks, { threadId: t.id }).map((task) => taskRow(task, projects, { project: true, chats })), s.chatNoTasks);
  $<HTMLAnchorElement>('chat-task-new').href = `#tasks/edit/new/chat/${encodeURIComponent(t.id)}`;
  $('chat-task-new').hidden = !t.messages.length; // a chat is kept once something is said in it
  fillRows('chat-artifacts', artifacts.filter((a) => a.threadId === t.id).map((a) => artifactRow(a, projects, artifactProjectId(a, [t]))), s.chatNoArtifacts);
  showFailed(panel(), failed, refreshWork);
  if (!shown) return;
  if (shownFor !== gen) return closePanel();
  const projectId = artifactProjectId(shown, chats);
  const sourceProject = projects.find((p) => p.id === projectId);
  fill('artifact-project', sourceProject ? [projectRow(sourceProject)] : []);
  const origin = tasks.find((x) => x.id === shown!.taskId);
  fill('artifact-task', origin ? [taskRow(origin, projects, { project: true, chats })] : []);
  // Its chat may be the one on the screen, or deleted since.
  $('artifact-open').hidden = (host.inChat() && shown.threadId === t.id) || !chats.some((c) => c.id === shown!.threadId);
}

function turnTo(next: Tab): void {
  tab = next;
  if (next !== 'artifact') shown = null;
  panel().toggleAttribute('data-alone', next === 'artifact' && !host.inChat());
  panel().querySelectorAll<HTMLElement>('[data-page]').forEach((p) => (p.hidden = p.dataset.page !== `panel/${next}`));
  $('panel-tabs').hidden = next === 'artifact';
  panel().querySelectorAll('[data-slot="profile-tab"]').forEach((a) => {
    const on = a.getAttribute('href') === `#panel/${next}`;
    a.setAttribute('data-state', on ? 'active' : 'inactive');
    if (on) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

/** `quiet`: it comes back by itself, so what a person is typing in keeps the focus. */
function openPanel(next: Tab, quiet = false): void {
  const el = panel();
  const at = document.activeElement as HTMLElement | null;
  turnTo(next);
  if (!el.open) {
    if (wide.matches) {
      document.documentElement.dataset.beside = 'normal';
      el.show();
    } else el.showModal();
    button().setAttribute('aria-expanded', 'true');
  }
  if (quiet) at?.focus({ preventScroll: true });
  else (next === 'artifact' ? el.querySelector<HTMLElement>('[data-page="panel/artifact"] [data-slot="profile-section"] > h2') : $('panel-title'))?.focus({ preventScroll: true });
  el.querySelector('[data-slot="side-panel-body"]')!.scrollTop = 0;
  void draw().catch(() => undefined);
}
export function closePanel(): void {
  if (panel().open) panel().close();
}
export function togglePanel(): void {
  const open = !panel().open;
  remember(open);
  if (open) openPanel('context');
  else closePanel();
}

/** The chat or a page has come on the screen. Beside a page only a saved answer opened from it stays. */
export function moved(): void {
  const alone = !host.inChat();
  if (alone) {
    if (tab !== 'artifact' || !panel().hasAttribute('data-alone')) closePanel();
  } else if (panel().open) panel().removeAttribute('data-alone');
  else if (wide.matches && wanted()) openPanel('context', true);
}

// ---- one saved answer ------------------------------------------------------------------------------------------------

function drawVersion(): void {
  if (!shown) return;
  const record = [shown, ...(shown.versions ?? [])][Number($<HTMLSelectElement>('artifact-version').value)] ?? shown;
  $('artifact-text').textContent = plainText(record.text);
  fill('artifact-cites', record.citations.map(sourceRow));
}
export function showArtifact(a: Artifact): void {
  shown = a;
  shownFor = host.store.generation;
  fill('artifact-project', []);
  fill('artifact-task', []);
  $('artifact-open').hidden = true;
  openPanel('artifact');
  panel().querySelector('[data-page="panel/artifact"] [data-slot="profile-section"] > h2')!.textContent = a.title;
  const count = (a.versions?.length ?? 0) + 1;
  const version = $<HTMLSelectElement>('artifact-version');
  version.replaceChildren(...Array.from({ length: count }, (_, i) => h('option', { value: String(i) }, String(count - i))));
  version.value = '0';
  $<HTMLTextAreaElement>('artifact-edit').value = a.text;
  drawVersion();
}
async function saveVersion(): Promise<void> {
  const a = shown;
  const text = $<HTMLTextAreaElement>('artifact-edit').value.trim();
  if (!a || shownFor !== host.store.generation || !text || text === a.text) return;
  const next = { ...a, text, citations: [], savedAt: Date.now(), versions: [{ text: a.text, citations: a.citations, savedAt: a.savedAt }, ...(a.versions ?? [])] };
  const gen = host.store.generation;
  try {
    await host.store.putArtifact(next);
    if (gen === host.store.generation && shown === a) showArtifact(next);
    host.changed();
  } catch {
    host.say(words().storageFailed);
  }
}

/** Once, when the markup is in the page. */
export function bindPanel(theHost: PanelHost, theWords: typeof words): void {
  host = theHost;
  words = theWords;
  beside.draw = draw;
  const el = panel();
  el.addEventListener('close', () => {
    if (el.open) return; // opened again before this was told
    shown = null;
    drawn += 1;
    delete document.documentElement.dataset.beside;
    el.removeAttribute('data-wide');
    $('panel-widen').setAttribute('aria-pressed', 'false');
    button().setAttribute('aria-expanded', 'false');
    $('artifact-text').textContent = '';
    $<HTMLTextAreaElement>('artifact-edit').value = '';
    el.querySelectorAll('.page-rows').forEach((r) => r.replaceChildren());
  });
  const close = () => {
    const inside = el.contains(document.activeElement);
    remember(false);
    closePanel();
    if (inside && host.inChat()) (button().offsetParent ? button() : $('q')).focus({ preventScroll: true });
  };
  $('panel-close').addEventListener('click', close);
  // A column is no modal dialog, so the browser does not close it on Escape.
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || el.matches(':modal')) return;
    e.preventDefault();
    close();
  });
  // A sheet closes on a press outside it.
  el.addEventListener('click', (e) => {
    if (e.target === el && el.matches(':modal')) return closePanel();
    const link = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    if (link.hash.startsWith('#panel/')) {
      e.preventDefault();
      const next = link.hash.slice(7) as Tab;
      turnTo(next);
      el.querySelector<HTMLElement>('[aria-current]')?.focus({ preventScroll: true });
      void draw().catch(() => undefined);
    } else if (el.matches(':modal') && !e.defaultPrevented) closePanel(); // a way to one of the pages
  });
  wide.addEventListener('change', closePanel);
  $('panel-widen').addEventListener('click', () => {
    const on = el.toggleAttribute('data-wide');
    document.documentElement.dataset.beside = on ? 'wide' : 'normal';
    $('panel-widen').setAttribute('aria-pressed', String(on));
  });
  $('artifact-version').addEventListener('change', drawVersion);
  $('artifact-save-version').addEventListener('click', () => void saveVersion());
  $('artifact-open').addEventListener('click', () => {
    const id = shown?.threadId;
    closePanel();
    if (id) host.openChat(id);
  });
  $('artifact-remove').addEventListener('click', async () => {
    if (shown) await host.store.removeArtifact(shown.id).catch(() => undefined);
    if (host.inChat()) openPanel('artifacts');
    else closePanel();
    host.changed();
  });
}
