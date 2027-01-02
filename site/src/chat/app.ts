import { developerKey } from './auth';
import type { Attach } from './attach';
import { mukokoAuth } from './auth-mukoko';
import { createClient } from './client';
import { createSignals, type Rating, type Reason } from './signals';
import { readStoredUser, rememberUser, subjectOf, userKeyOf } from './user';
import { applyStrings, currentLanguage, hasSavedLanguage, saveLanguage } from './i18n';
import {
  h,
  loadMarkdown,
  markdownReady,
  plainText,
  renderAnswer,
  renderError,
  renderPending,
  renderUser,
  updatePendingText,
  setMessageReceipt,
  updateUser,
  type ErrorActions,
  type QueueActions,
} from './render';
import { contextFor, memoryChars, newId, openSwitchableStore, titleOf, type Artifact, type AttachmentMeta, type Project, type StoredMessage, type Thread } from './store';
import { LANGUAGES, isLanguage, loadStrings } from './strings';
import type { Language, AskErrorKind, Scope } from './types';
import { setBusy } from './busy';
import { changeSaved, savedState } from './saved-state';
import type { Sync } from './sync';
import { answered, join, remember, writes } from './merge';
import { showMenuBeside } from './place-menu';
import { applyTheme } from './theme';
import type { AuthMode } from './auth-mode';

/**
 * The only scope this client asks with. There is no control for it anywhere: the person is never asked which kind of
 * knowledge they mean. (Deciding it from the person and the question is a server-side change.) It is a constant, so
 * `personal` can never be sent from here, and a question saved under any other scope is never sent by itself (see deliver).
 */
const GENERAL: Scope = 'platform';
const RETRY_FIRST_MS = 15_000;
const RETRY_MAX_MS = 5 * 60_000;
/** Unanswered tries, while the browser reports online, before it stops retrying quietly. */
const MAX_SILENT_ATTEMPTS = 3;
/** Failures that say nothing about the question itself, so it waits and is sent again by itself. */
const TRANSIENT: AskErrorKind[] = ['offline', 'unavailable', 'busy', 'setting_up'];

/** How many earlier messages travel with a question. Fewer on Data Saver. */
const CONTEXT = 6;
const CONTEXT_SAVER = 2;
const SLOW_AFTER_MS = 10_000;

const $ = <T extends HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`chat: missing ${sel}`);
  return el;
};

const saveData = (): boolean =>
  (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

export async function startApp(opts: { apiBase: string; authMode?: AuthMode }): Promise<void> {
  // One store per signed-in person (see user.ts). A device that has not been told who is using it holds the unowned store.
  const store = await openSwitchableStore(opts.authMode === 'mukoko' ? readStoredUser() : null);
  // Mukoko sign-in is the default mode (chat/auth-mode.ts); the developer key is built only on request, for local work.
  const auth = opts.authMode === 'mukoko' ? mukokoAuth() : developerKey();
  const client = createClient({
    baseUrl: opts.apiBase,
    getKey: () => auth.ensureKey(),
    onUnauthorized: () => auth.refresh(),
  });
  document.documentElement.dataset.auth = auth.kind;

  let lang = currentLanguage();
  const firstLang = document.getElementById('first-lang')!; // the first-run language line (see below)
  let languageFailed = false;
  // Shona and Ndebele are separate files, kept out of the first load (English is always in the page). If the saved one cannot be fetched, show English.
  try {
    await loadStrings(lang);
  } catch {
    lang = 'en';
    languageFailed = true;
  }
  /** Messages with a request in flight. Replaces one global lock, so asking and the queue never block each other. */
  const inflight = new Set<string>();
  const stoppers = new Map<string, AbortController>();
  let flushing = false;
  let flushAgain = false;
  let retryMs = RETRY_FIRST_MS;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * OFFLINE MODE (the switch in the top bar). While it is on NOTHING goes to the network: a question is written to this
   * device and stays there, no queue is replayed, no timer retries, and the session is not renewed. It is remembered
   * across reloads. Turning it off sends nothing by itself either: a question written in the mode waits for the person's
   * own "Send now"; only a question that was already queued before the mode went on resumes its normal retry.
   */
  const OFFLINE_KEY = 'shamwari.offlineMode';
  const readOffline = (): boolean => {
    try {
      return localStorage.getItem(OFFLINE_KEY) === '1';
    } catch {
      return false;
    }
  };
  let offlineMode = readOffline();

  /**
   * One object per thread, however often the store is read. Without it, opening
   * a chat from history, or a background send, would work on a stale copy that a
   * later write then overwrites.
   */
  const live = new Map<string, Thread>();
  const fresh = (): Thread => {
    const t: Thread = { id: newId(), title: '', updatedAt: Date.now(), messages: [] };
    live.set(t.id, t);
    return t;
  };

  const log = $('#log');
  const threadEl = $('#thread');
  const input = $<HTMLTextAreaElement>('#q');
  const form = $<HTMLFormElement>('#composer');
  const strings = () => LANGUAGES[lang].strings;
  const nodes = new Map<string, HTMLElement>();
  const nearLatest = () => threadEl.scrollHeight - threadEl.scrollTop - threadEl.clientHeight <= 64;
  const scrollLatest = () => {
    readIntent = false;
    threadEl.scrollTo({ top: thread.messages.length ? threadEl.scrollHeight : 0, behavior: 'instant' });
  };
  let renderedThread: string | undefined;
  let readIntent = false;
  let unreadDivider: HTMLElement | null = null;
  const updateUnread = () => {
    unreadDivider?.remove();
    unreadDivider = null;
    const first = thread.messages.find((m) => thread.unreadReplyIds?.includes(m.id) && nodes.has(m.id));
    if (!first) return;
    unreadDivider = h('div', { class: 'unread-divider', role: 'separator', 'aria-label': strings().newMessages }, strings().newMessages);
    nodes.get(first.id)!.before(unreadDivider);
  };
  const restoreFeed = () => {
    if (document.documentElement.dataset.view !== 'app') return;
    readIntent = false;
    if (unreadDivider) unreadDivider.scrollIntoView({ block: 'start', behavior: 'instant' });
    else scrollLatest();
  };


  /**
   * The one place a thread is written. An empty thread is deleted, not skipped,
   * or a discarded question would come back from the store on reload. A failed
   * write (quota, a closed connection) must never leave the app stuck, so it does
   * not throw: the thread stays correct in memory for this tab, and the person is
   * told it will not survive closing it, because "your question is not lost" is
   * only true while the write works.
   */
  const save = async (th: Thread) => {
    th.updatedAt = Date.now();
    const had = th.messages.length;
    try {
      if (had) await store.put(th); // what another tab added to this chat joins it here (chat/merge.ts)
      else await store.remove(th.id);
      if (!store.durable) $('#toast').textContent = strings().storageFailed;
    } catch {
      $('#toast').textContent = strings().storageFailed;
    }
    if (th.messages.length > had) catchUp(th);
    if (store.key && savedState(store.key).on) void sync()?.then((k) => k?.soon());
  };

  /** Another tab added to the chat on screen: draw it again, but not under an answer that is still arriving. */
  let behind = false;
  const catchUp = (th?: Thread) => {
    if (th === thread) behind = true;
    if (!behind || thread.messages.some((m) => inflight.has(m.id))) return;
    behind = false;
    rebuild();
  };

  /**
   * A question marked `sent` with nothing after it was interrupted (tab closed,
   * phone died mid-request). It goes back in the queue under the same key, so the
   * gateway replays the answer if it was already given. Applied to every thread
   * read from the store, and written back, so it holds for threads that are not
   * the one on screen.
   */
  const recover = (t: Thread): boolean => {
    let changed = false;
    t.messages.forEach((m, i) => {
      if (m.role === 'user' && m.status === 'sent' && !inflight.has(m.id) && t.messages[i + 1]?.role !== 'assistant') {
        m.status = 'queued';
        changed = true;
      }
    });
    return changed;
  };

  let historyReadFailed = false;
  /** Every stored thread, newest first; distinguish a failed read from an empty history. */
  const listThreads = async (): Promise<Thread[]> => {
    const gen = store.generation;
    const before = writes;
    let failed = false;
    const stored = await store.list().catch(() => {
      failed = true;
      return [] as Thread[];
    });
    // The store was switched (to another person, or to nobody) while this read was out: what it returned belongs to the
    // store it began on, and must reach neither the screen nor the in-memory threads of whoever is there now.
    if (gen !== store.generation) return [];
    historyReadFailed = failed;
    const current = before === writes;
    return stored.map((t) => {
      const known = live.get(t.id);
      if (known) {
        if (current) {
          const noted = remember(known, t);
          if (join(known, t)) catchUp(known);
          noted();
        }
        return known;
      }
      live.set(t.id, t);
      remember(t)();
      if (recover(t)) void save(t); // only a thread seen for the first time can hold an interrupted send
      return t;
    });
  };

  const saved = await listThreads();
  let thread: Thread = saved.find((t) => t.messages.length) ?? fresh();
  /** Bumped by Delete history, so a request still in flight cannot write its thread back. */
  let epoch = 0;
  // Composer text is local to a chat and must never follow an account or history reset.
  const drafts = new Map<string, string>();
  const draftBusy = () => setBusy('draft', drafts.size > 0);
  const forgetChats = () => { live.clear(); drafts.clear(); input.value = ''; draftBusy(); };
  const forgetDraft = (id: string) => { drafts.delete(id); draftBusy(); };
  /** The start-up renewal while it is in flight (Mukoko only). A send in that window waits for it. */
  let startup: Promise<void> | null = null;

  // ---- rendering -----------------------------------------------------------
  const actionsFor = (m: StoredMessage): ErrorActions => ({
    retry: () => void deliver(thread, m),
    askGeneral: () => void ask(m.text),
    signIn: () => showAuth(),
  });

  const queueActionsFor = (m: StoredMessage): QueueActions | undefined =>
    // A question kept by offline mode offers "Send now" only once the mode is off (and never sends by itself).
    m.status === 'local' && offlineMode ? undefined : queueActions(m);
  const queueActions = (m: StoredMessage): QueueActions => ({
    sendNow: () => void deliver(thread, m),
    discard: async () => {
      for (const a of m.attachments ?? []) void store.removeFile(a.id).catch(() => undefined);
      await listThreads(); // what another tab added first, or a chat left empty here would be removed with it
      thread.messages = thread.messages.filter((x) => x !== m);
      nodes.get(m.id)?.remove();
      nodes.delete(m.id);
      syncEmpty();
      await save(thread);
    },
  });

  /** Put (or replace) one node under a stable key, so the live region only announces what changed. */
  const place = (key: string, el: HTMLElement, after?: string) => {
    const old = nodes.get(key);
    if (old) old.replaceWith(el);
    else if (after && nodes.get(after)) nodes.get(after)!.after(el);
    else log.append(el);
    nodes.set(key, el);
    return el;
  };

  /** Open an attachment from the copy on this device: a voice note plays, a file is offered as a download. No request is made. */
  let voice: HTMLAudioElement | null = null;
  let voiceUrl = '';
  const attachmentActions = {
    open: async (a: { id: string; kind: 'file' | 'voice'; name: string }) => {
      const f = await store.getFile(a.id).catch(() => undefined);
      if (!f) {
        $('#toast').textContent = strings().attachmentGone;
        return;
      }
      const url = URL.createObjectURL(f.blob);
      if (a.kind === 'voice') {
        // One player: a second tap stops the first, so nothing overlaps and no URL is left behind.
        voice?.pause();
        if (voiceUrl) URL.revokeObjectURL(voiceUrl);
        voiceUrl = url;
        voice = new Audio(url);
        void voice.play().catch(() => undefined);
      } else {
        const link = h('a', { href: url, download: a.name });
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    },
  };

  // Counts only, and only from the signed-in web chat (chat/signals.ts). Offline mode sends nothing, these included.
  const signals = createSignals({
    allowed: () => auth.kind === 'mukoko' && auth.signedIn() && navigator.onLine && !offlineMode,
    who: () => store.key,
  });
  /** An answer is rated only where the rating can be counted: never a button that does nothing. */
  const rateActionsFor = (m: StoredMessage, th: Thread) => {
    if (auth.kind !== 'mukoko') return undefined;
    const keep = (rating: StoredMessage['rating']) => {
      if (rating) m.rating = rating;
      else delete m.rating;
      void store.put(th).catch(() => undefined); // not save(): a rating is not a new message and must not reorder the chats
    };
    return {
      vote(v: Rating | undefined) {
        const was = m.rating;
        keep(v && { vote: v });
        if (was?.reason) signals.reason(m, was.reason, true, lang);
        if (was) signals.rating(m, was.vote, true, lang);
        if (v) signals.rating(m, v, false, lang);
      },
      reason(r: Reason | undefined) {
        const was = m.rating?.reason;
        keep({ vote: 'down', ...(r ? { reason: r } : {}) });
        if (was) signals.reason(m, was, true, lang);
        if (r) signals.reason(m, r, false, lang);
      },
    };
  };

  const mount = (m: StoredMessage) => {
    const s = strings();
    if (m.role === 'assistant' && m.answer) {
      place(m.id, renderAnswer(m, m.answer, s, lang, () => void saveAnswer(m), rateActionsFor(m, thread)));
      return;
    }
    const existing = nodes.get(m.id);
    const answered = thread.messages[thread.messages.indexOf(m) + 1]?.role === 'assistant';
    if (existing) updateUser(existing, m, s, queueActionsFor(m), answered);
    else place(m.id, renderUser(m, s, queueActionsFor(m), attachmentActions, answered));
    if (m.error) place(`${m.id}:error`, renderError(m.id, m.error, s, actionsFor(m)), m.id);
  };

  const syncEmpty = () => {
    $('#empty').hidden = thread.messages.length > 0;
    // The page's one heading. With no messages it is the app's name, for screen readers only; with messages it is the
    // chat's title, shown in the top bar. data-i18n is dropped while it shows a title so a language change leaves it alone.
    const heading = $('#chat-title');
    const titled = thread.messages.length > 0;
    heading.classList.toggle('sr-only', !titled);
    if (titled) {
      heading.removeAttribute('data-i18n');
      heading.textContent = thread.title || strings().appName; // never an empty heading
    } else {
      heading.setAttribute('data-i18n', 'appName');
      heading.textContent = strings().appName;
    }
  };

  // ---- skills on in this chat (chat/skills.ts; the Skills page is chat/skills-ui.ts) ----
  let personalOn = false;
  const SKILLS_WAIT_MS = 1500;
  const syncModel = () => {
    $('#selected-model').textContent = thread.model?.label ?? strings().modelAutomatic;
    $<HTMLButtonElement>('#choose-model').disabled = personalOn; // the personal-scope path never invokes a hosted model
  };
  /** The chip at the top of the box: the skills picked with "/" in this chat, and what a personal one means for the answer. */
  const syncSkills = () => {
    const note = $('#skills-note');
    const th = thread;
    const ids = th.skills ?? [];
    if (!ids.length) {
      note.hidden = true;
      personalOn = false;
      syncModel();
      return;
    }
    void import('./skills')
      .then(async (k) => ({ ...(await k.skillsForAsk(store, ids)), names: await k.titlesFor(store, ids) }))
      .catch(() => ({ skills: [] as string[], ownInformation: true, names: [] as string[] }))
      .then((on) => {
        if (th !== thread) return; // another chat is open now
        const s = strings();
        note.hidden = !on.ownInformation && !on.skills.length;
        personalOn = on.ownInformation;
        syncModel();
        $('#skills-note-text').textContent = on.ownInformation ? s.skillsOnPersonal : s.skillsUsed.replace('{names}', on.names.join(', '));
      });
  };
  const setSkillsOn = async (ids: string[]) => {
    if (ids.length) thread.skills = ids;
    else delete thread.skills;
    if (thread.messages.length) await save(thread); // a chat with no question yet is kept in memory until it has one
    syncSkills();
    refreshPages();
  };

  const rebuild = () => {
    const changed = renderedThread !== thread.id;
    const previousTop = threadEl.scrollTop;
    const wasLatest = nearLatest();
    if (changed) {
      input.value = drafts.get(thread.id) || '';
      readIntent = false;
    }
    renderedThread = thread.id;
    // Off while rebuilding: replacing the whole thread must not be read aloud again.
    log.setAttribute('aria-live', 'off');
    log.replaceChildren();
    nodes.clear();
    thread.messages.forEach(mount);
    updateUnread();
    log.setAttribute('aria-live', 'polite');
    syncEmpty();
    if (changed || wasLatest) restoreFeed();
    else threadEl.scrollTo({ top: previousTop, behavior: 'instant' });
    // Stored answers are drawn formatted by a part loaded on first use. Until it is here they show as plain words, and
    // once it is, the thread is drawn again (with the log not live, so nothing is read out twice).
    if (!markdownReady() && thread.messages.some((x) => x.role === 'assistant' && x.answer)) {
      void loadMarkdown().then(() => markdownReady() && rebuild());
    }
    syncSkills();
    autosize();
  };

  /** Close the chats drawer (a popover below 64rem) and the account menu: after an action they must not stay over the page. */
  const closeDrawer = () => (document.getElementById('chat-sidebar') as (HTMLElement & { hidePopover?: () => void }) | null)?.hidePopover?.();
  // Every page but the chat (Projects, Artifacts, Settings, ...), their look and their markup come in one lazy part (pages.ts), fetched
  // once the chat is up.
  let pagesCode: Promise<typeof import('./pages') | null> | null = null;
  const loadPages = () =>
    (pagesCode ??= import('./pages').catch(() => {
      pagesCode = null; // no network: the next opening tries again
      return null;
    }));
  // A standalone draft without a saved message has no history entry to reopen.
  // Return to it instead of hiding it behind a different chat or project's context.
  const holdNewDraft = () => {
    if (thread.messages.length || thread.title || !input.value.trim()) return false;
    showSection('chat');
    closeDrawer();
    $('#toast').textContent = strings().draftPending;
    input.focus({ preventScroll: true });
    return true;
  };
  const pagesHost = {
    apiBase: opts.apiBase,
    strings,
    lang: () => lang,
    store,
    // Offline mode makes no request at all.
    canAsk: () => auth.kind === 'mukoko' && auth.signedIn() && navigator.onLine && !offlineMode,
    renew: () => auth.ensureKey(),
    offlineMode: () => offlineMode,
    toggleOfflineMode: () => toggleOfflineMode(),
    setLanguage: (next: Language) => void setLanguage(next),
    deleteHistory: () => deleteHistory(),
    signOut: (alsoDelete: boolean) => signOut(alsoDelete),
    sync,
    chats: async () => (await listThreads()).filter((t) => t.messages.length),
    whenOf: (at: number) => whenOf(at),
    openChat: (id: string, initial?: Thread) => openThread(id, initial),
    newChatIn: (projectId: string) => {
      if (holdNewDraft()) return;
      $('#new-chat').click();
      thread.projectId = projectId;
      syncChatTools();
    },
    attachChat: async (chatId: string, projectId: string) => {
      const gen = store.generation;
      const chat = (await listThreads()).find((t) => t.id === chatId);
      if (gen === store.generation && chat?.messages.length && !chat.projectId) await moveToProject(chat, projectId);
    },
    saveProject: async (p: Project) => {
      const saved = await saveProject(p);
      await renderHistory();
      return saved;
    },
    deleteProject: (p: Project) => deleteProject(p),
    showArtifact: (a: Artifact) => showArtifact(a),
    thread: () => thread,
    inChat: () => !document.querySelector('main#main > [data-panel]:not([hidden])'),
    openFile: (a: AttachmentMeta) => void attachmentActions.open(a),
    changed: () => void renderHistory(),
    onInChat: () => thread.skills ?? [],
    setOnInChat: (ids: string[]) => setSkillsOn(ids),
    say: (text: string) => void ($('#toast').textContent = text),
    newId,
    go: (section: 'projects' | 'tasks' | 'plugins', item?: string) => showSection(section, true, item),
  };
  const showPage = async (name: Exclude<Section, 'chat'>, page?: string) => {
    const failed = document.querySelector<HTMLElement>(`#${name}-page > [data-page-failed]`);
    if (failed) {
      failed.hidden = true;
      failed.querySelector('button')!.onclick = () => void showPage(name, page);
    }
    try {
      const code = await loadPages();
      if (!code) throw new Error('pages unavailable');
      await code.show(pagesHost, name, page);
    } catch {
      if (failed) failed.hidden = false;
    }
  };
  /** What a page shows has changed: the language, offline mode, who is signed in. */
  const syncPages = () => void pagesCode?.then((p) => p?.sync());
  /** A chat, project or saved answer has changed. */
  const refreshPages = () => void pagesCode?.then((p) => p?.refresh());
  /** Another person, or nobody: the name on the card goes at once. */
  const forgetProfile = () => {
    void pagesCode?.then((p) => p?.forget());
    void syncCode?.then((k) => k?.forget());
  };
  // The badge in the top bar (shown only while offline mode is on) opens the page with the switch.
  document.getElementById('offline-badge')?.addEventListener('click', () => showSection('settings', true, 'offline'));
  /** The reveal drawer keeps the same top toggle reachable; the remaining page controls are inert. */
  const drawer = document.getElementById('chat-sidebar') as HTMLElement | null;
  const drawerToggle = document.querySelector<HTMLElement>('[data-slot="app-topbar"] > button[popovertarget]');
  const pageFrame = document.querySelector<HTMLElement>('[data-slot="app-main"]');
  const pageControls = [...(pageFrame?.children ?? [])].flatMap((el) =>
    el.matches('[data-slot="app-topbar"]') ? [...el.children].filter((child) => child !== drawerToggle) : [el],
  ).filter((el): el is HTMLElement => el instanceof HTMLElement);
  drawerToggle?.setAttribute('aria-expanded', 'false');
  drawer?.addEventListener('beforetoggle', (e) => {
    const open = (e as Event & { newState?: string }).newState === 'open';
    document.documentElement.toggleAttribute('data-drawer', open);
    if (open) document.documentElement.dataset.drawer = 'open';
    drawerToggle?.setAttribute('aria-expanded', String(open));
    drawerToggle?.setAttribute('aria-label', open ? strings().closeChats : strings().openChats);
    for (const el of pageControls) el.inert = open;
  });
  window.matchMedia('(min-width: 64rem)').addEventListener('change', (e) => {
    if (e.matches && drawer?.matches(':popover-open')) drawer.hidePopover();
  });
  drawer?.addEventListener('toggle', (e) => {
    if ((e as Event & { newState?: string }).newState === 'open') {
      drawer.querySelector<HTMLElement>('#side-search')?.focus();
    } else if (!document.activeElement || document.activeElement === document.body || drawer.contains(document.activeElement)) {
      drawerToggle?.focus();
    }
  });

  // Swipe the exposed page left to dismiss. Vertical scrolling and gestures
  // that start inside the sidebar (including the chat list) are not dismissal.
  let swipe: { pointer: number; x: number; y: number } | null = null;
  pageFrame?.addEventListener('pointerdown', (e) => {
    if (drawer?.matches(':popover-open') && e.isPrimary && e.pointerType === 'touch' && !(e.target instanceof Node && drawerToggle?.contains(e.target))) {
      swipe = { pointer: e.pointerId, x: e.clientX, y: e.clientY };
      pageFrame.setPointerCapture(e.pointerId);
    }
  });
  pageFrame?.addEventListener('pointercancel', () => { swipe = null; });
  pageFrame?.addEventListener('pointerup', (e) => {
    if (!swipe || e.pointerId !== swipe.pointer) return;
    const dx = swipe.x - e.clientX;
    const dy = Math.abs(swipe.y - e.clientY);
    swipe = null;
    if (dx >= 40 && dx > dy * 1.5) closeDrawer();
  });
  pageFrame?.addEventListener('click', (e) => {
    if (drawer?.matches(':popover-open') && !(e.target instanceof Node && drawerToggle?.contains(e.target))) closeDrawer();
  });

  const labelShell = () => {
    const s = strings();
    drawerToggle?.setAttribute('aria-label', drawer?.matches(':popover-open') ? s.closeChats : s.openChats);
    drawer?.setAttribute('aria-label', s.yourChats);
  };

  // ---- the drawer: pinned, projects, chats, artifacts ------------------------------------------------
  const openThread = async (id: string, initial?: Thread) => {
    // An async account read must not override a newer workspace navigation.
    const gen = store.generation + location.hash;
    const found = (await listThreads()).find((x) => x.id === id) ?? initial;
    if (!found || gen !== store.generation + location.hash || id !== thread.id && holdNewDraft()) return;
    live.set(id, found);
    thread = found;
    attach.clear(); // what was being added belongs to the chat it was added in
    showSection('chat'); // first: a hidden thread cannot be scrolled to where the reader left off
    rebuild();
    void renderHistory();
    closeDrawer();
    threadEl.focus({ preventScroll: true });
  };

  // ---- chats that follow the person's account (chat/sync.ts, loaded after the chat; off until they turn it on) ----------
  let syncCode: Promise<Sync | null> | null = null;
  function sync(): Promise<Sync | null> | null {
    if (auth.kind !== 'mukoko') return null;
    return (syncCode ??= import('./sync')
      .then((k) =>
        k.createSync({
          apiBase: opts.apiBase,
          canAsk: () => auth.signedIn() && navigator.onLine && !offlineMode,
          // The sign-in is shared by every tab: another person may have signed in beside this one since it opened.
          key: async (person) => {
            const token = await auth.ensureKey();
            const sub = subjectOf(token);
            return sub && (await userKeyOf(sub)) === person ? token : null;
          },
          renew: () => auth.refresh(),
          store,
          turn: () => `${epoch}.${store.generation}`,
          threads: listThreads,
          drop: async (t) => {
            t.messages = [];
            live.delete(t.id);
            void store.removeFilesOf(t.id).catch(() => undefined);
            await store.remove(t.id);
            forgetDraft(t.id);
            if (t === thread) thread = fresh();
          },
          changed: (ids) => {
            if (ids.has(thread.id) || ids.has(renderedThread!)) rebuild();
            void renderHistory();
          },
          told: () => void pagesCode?.then((p) => p?.drawSaved()),
        }),
      )
      .catch(() => {
        syncCode = null; // no network: the next chance tries again
        return null;
      }));
  }
  /** See what the person's other devices did. */
  const syncLook = (now = false) => void sync()?.then((k) => k?.look(now));

  // ---- the drawer's sections: Chat, Projects, Artifacts, Plugins ------------------------------------------
  type Section = 'chat' | 'search' | 'projects' | 'tasks' | 'artifacts' | 'plugins' | 'profile' | 'settings';
  /** `item` is one page inside a section: a project's or a task's id, `privacy` in Settings. */
  const showSection = (name: Section, updateHistory = true, item?: string) => {
    if (updateHistory && (name !== 'chat' || /^#(?:search|projects|artifacts|plugins|tasks|profile|settings)(?:\/|$)/.test(location.hash))) {
      const url = new URL(location.href);
      url.hash = name === 'chat' ? '' : item ? `${name}/${item}` : name;
      if (url.href !== location.href) history.pushState(null, '', url);
    }
    document.querySelectorAll<HTMLElement>('main#main > [data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== name));
    document.querySelectorAll<HTMLElement>('[data-section]').forEach((b) => {
      if (b.dataset.section === name) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    document.querySelectorAll<HTMLAnchorElement>('[data-slot="bottom-nav-item"]').forEach((link) => {
      const current = link.hash === '#' + name;
      if (current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    if (name !== 'chat') {
      closeDrawer();
      document.getElementById(name + '-heading')?.focus({ preventScroll: true });
    }
    if (name !== 'chat') void showPage(name, item);
    void pagesCode?.then((p) => p?.moved());
  };
  // Chat in the sidebar is the same independent, unsent conversation as New chat.
  // The existing new-chat handler protects drafts; only a Recent row resumes a saved thread.
  document.querySelectorAll<HTMLElement>('[data-section]').forEach((b) => b.addEventListener('click', () => b.dataset.section === 'chat' ? $('#side-new').click() : showSection(b.dataset.section as Section)));
  const syncWorkspaceLocation = () => {
    const [name, ...rest] = location.hash.slice(1).split('/');
    let item = rest.join('/');
    try { item = decodeURIComponent(item); } catch { /* a broken link opens the section's first page */ }
    if (name && name !== 'chat' && document.querySelector('main#main > [data-panel="' + CSS.escape(name) + '"]')) {
      showSection(name as Section, false, item);
    } else if (document.querySelector('main#main > [data-panel]:not([hidden])')) {
      showSection('chat', false);
    }
  };
  window.addEventListener('hashchange', syncWorkspaceLocation);
  window.addEventListener('popstate', syncWorkspaceLocation);
  const mobileNav = document.querySelector<HTMLElement>('[data-slot="mzizi-bottom-nav"]');
  mobileNav?.setAttribute('data-i18n-attr', 'aria-label:sections');
  const mobileLabels = { chat: 'navChat', projects: 'projects', artifacts: 'artifacts', plugins: 'navPlugins', settings: 'settings' };
  mobileNav?.querySelectorAll<HTMLAnchorElement>('a[data-slot="bottom-nav-item"]').forEach((link) => {
    const name = link.hash.slice(1) as keyof typeof mobileLabels;
    link.querySelector('[data-slot="bottom-nav-label"]')?.setAttribute('data-i18n', mobileLabels[name]);
    if (name !== 'chat') link.setAttribute('aria-controls', `${name}-page`);
    link.addEventListener('click', (event) => {
      event.preventDefault();
      input.blur();
      showSection(name);
      closeDrawer();
    });
  });


  /** The muted time at the right of a history row: the hour today, the weekday this week, else the day and month. */
  const whenOf = (at: number): string => {
    const d = new Date(at);
    const days = daysAgo(at);
    try {
      if (days <= 0) return d.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
      if (days < 7) return d.toLocaleDateString(lang, { weekday: 'short' });
      return d.toLocaleDateString(lang, { day: 'numeric', month: 'short' });
    } catch {
      return '';
    }
  };
  const startOfDay = (at: number): number => {
    const d = new Date(at);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  /** Whole calendar days from `at` to now. Rounded, not floored: a day with a clock change is 23 or 25 hours long. */
  const daysAgo = (at: number): number => Math.round((startOfDay(Date.now()) - startOfDay(at)) / 86_400_000);

  const threadButton = (t: Thread): HTMLElement => {
    const b = h(
      'button',
      { type: 'button', class: 'side-row chat-row', 'data-nav-row': '', title: t.title || '' },
      h('span', { 'data-slot': 'nav-label' }, t.title || '…'),
      h('span', { class: 'chat-row-when', 'aria-hidden': 'true' }, whenOf(t.updatedAt)),
    );
    if (t.id === thread.id) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => void openThread(t.id));
    // The row's own "...": shown on hover and on focus (always on touch), it opens the shared menu for THIS chat.
    const more = h(
      'button',
      { type: 'button', class: 'row-more', 'aria-haspopup': 'true', 'aria-label': `${strings().chatOptions}: ${t.title || ''}` },
      h('span', { 'aria-hidden': 'true' }, '…'),
    );
    more.addEventListener('click', () => openRowMenu(t, more));
    return h('li', { class: 'chat-li', 'data-slot': 'nav-item', 'data-id': t.id }, b, more);
  };

  // ---- the menu of one chat in the list -------------------------------------------------------------------
  const rowMenu = $('#row-menu') as HTMLElement & { showPopover(): void; hidePopover(): void };
  let menuFor: Thread | null = null;
  /** The thread a menu acts on: the open one is the live object, so a change is never written over by a stale copy. */
  const menuThread = (): Thread | null => (menuFor && menuFor.id === thread.id ? thread : menuFor);
  // Closed (by an action, Escape or a click away): forget the chat, and the "..." is no longer expanded.
  rowMenu.addEventListener('toggle', (e) => {
    if ((e as Event & { newState?: string }).newState === 'closed') {
      menuFor = null;
      document.querySelectorAll('.row-more[aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    }
  });
  /** After the list is drawn again, focus goes back to that chat's "..." (or the first row), not to the top of the page. */
  const focusRow = (id: string) =>
    setTimeout(() => {
      const more = [...document.querySelectorAll<HTMLElement>('#chat-sidebar li.chat-li')].find((li) => li.dataset.id === id)?.querySelector<HTMLElement>('.row-more');
      (more ?? document.querySelector<HTMLElement>('#side-new'))?.focus();
    }, 50);
  const openRowMenu = (t: Thread, anchor: HTMLElement) => {
    const s = strings();
    menuFor = t;
    const pin = $('#row-pin');
    pin.textContent = t.pinned ? s.unpin : s.pin;
    pin.setAttribute('aria-pressed', String(!!t.pinned));
    const sel = $<HTMLSelectElement>('#row-project');
    sel.replaceChildren(h('option', { value: '' }, s.noProject), ...projectsNow.map((p) => h('option', { value: p.id }, p.name)));
    sel.value = t.projectId && projectsNow.some((p) => p.id === t.projectId) ? t.projectId : '';
    anchor.setAttribute('aria-expanded', 'true');
    showMenuBeside(rowMenu, anchor, 'below');
    $('#row-pin').focus();
  };
  const togglePin = async (t: Thread) => {
    t.pinned = !t.pinned;
    await save(t);
    void renderHistory();
  };
  const moveToProject = async (t: Thread, id: string) => {
    if (id) t.projectId = id;
    else delete t.projectId;
    await save(t);
    void renderHistory();
  };
  /** Delete one chat, after asking. The open one is replaced by a fresh chat. A chat that is still sending is not deleted. */
  const deleteThread = async (t: Thread): Promise<boolean> => {
    if (t.id !== thread.id && t.messages.some((m) => inflight.has(m.id) || m.status === 'queued')) {
      $('#toast').textContent = strings().deleteWait; // its answer would bring it back
      return false;
    }
    if (!confirm(t.synced ? strings().deleteSavedChatConfirm : strings().deleteChatConfirm)) return false;
    // Written down before anything else, so it reaches the account even when there is no connection now. A chat that may
    // still be on its way there counts too.
    if (store.key && (t.synced || (savedState(store.key).on && t.place !== 'device'))) {
      changeSaved(store.key, (x) => void x.deletes.push(t.id));
      void sync()?.then((k) => k?.soon());
    }
    live.delete(t.id);
    void store.removeFilesOf(t.id).catch(() => undefined); // its attachments go with it
    const wasOpen = t.id === thread.id;
    if (wasOpen) attach.clear();
    t.messages = [];
    await save(t); // an empty thread is removed from the store
    forgetDraft(t.id);
    if (wasOpen) {
      thread = fresh();
      rebuild();
      input.focus();
    }
    void renderHistory();
    return true;
  };

  $('#row-pin').addEventListener('click', async () => {
    const t = menuThread();
    if (!t) return;
    rowMenu.hidePopover();
    await togglePin(t);
    focusRow(t.id);
  });
  $('#row-project').addEventListener('change', async () => {
    const t = menuThread();
    if (!t) return;
    rowMenu.hidePopover();
    await moveToProject(t, $<HTMLSelectElement>('#row-project').value);
    focusRow(t.id);
  });
  $('#row-delete').addEventListener('click', async () => {
    const t = menuThread();
    if (!t) return;
    rowMenu.hidePopover();
    if (!(await deleteThread(t))) focusRow(t.id);
  });

  /** Loose chats under Today / Yesterday / Previous 7 days / Older, newest first. */
  const groupedChats = (chats: Thread[], s: ReturnType<typeof strings>): HTMLElement[] => {
    const buckets: [string, Thread[]][] = [
      [s.groupToday, []],
      [s.groupYesterday, []],
      [s.groupWeek, []],
      [s.groupOlder, []],
    ];
    for (const t of chats) {
      const days = daysAgo(t.updatedAt);
      buckets[days <= 0 ? 0 : days === 1 ? 1 : days < 7 ? 2 : 3]![1].push(t);
    }
    return buckets
      .filter(([, list]) => list.length)
      .map(([name, list]) => h('li', { class: 'side-date-group' }, h('h2', { class: 'side-date', 'data-slot': 'nav-group-label' }, name), h('ul', { class: 'side-list' }, ...list.map(threadButton))));
  };

  const saveProject = async (p: Project) => {
    p.updatedAt = Date.now();
    try {
      await store.putProject(p);
      return true;
    } catch {
      $('#toast').textContent = strings().storageFailed;
      return false;
    }
  };

  let projectsNow: Project[] = [];

  const renderHistory = async () => {
    const s = strings();
    const gen = store.generation;
    const all = (await listThreads()).filter((t) => t.messages.length);
    let unread = false;
    projectsNow = await store.projects().catch(() => {
      unread = true;
      return [] as Project[];
    });
    if (gen !== store.generation) return; // a switch happened while this was reading: the next render is the right one

    // Pinned: pinned projects, then pinned chats that are not already inside a project.
    const pinnedProjects = projectsNow.filter((p) => p.pinned);
    const pinnedChats = all.filter((t) => t.pinned);
    $('#pinned-list').replaceChildren(
      ...pinnedProjects.map((p) => projectItem(p, all)),
      ...pinnedChats.map(threadButton),
    );
    $('#side-pinned').hidden = pinnedProjects.length + pinnedChats.length === 0;

    // Loose chats: not pinned, not in a project (or in one that cannot be read now). The one on screen is among them, marked as the current one.
    const loose = all.filter((t) => !t.pinned && (unread || !t.projectId));
    $('#history-list').replaceChildren(...groupedChats(loose, s));
    $('#side-chats').hidden = loose.length === 0;
    const none = loose.length + pinnedProjects.length + pinnedChats.length === 0;
    const unavailable = !store.durable || historyReadFailed || store.adoptionPending;
    $('#history-unavailable').hidden = !unavailable;
    $('#history-unavailable').textContent = s.historyUnavailable;
    $('#chats-empty').hidden = !none || unavailable;
    $('#chats-empty').textContent = s.chatsEmpty;

    refreshPages();
    syncChatTools();
  };

  /** A pinned project in the side menu: a way to its page. */
  const projectItem = (p: Project, all: Thread[]): HTMLElement =>
    h('li', { 'data-slot': 'nav-item' }, h('a', { class: 'side-row chat-row', 'data-nav-row': '', href: `#projects/${p.id}` }, h('span', { 'data-slot': 'nav-label' }, p.name), h('span', { 'data-slot': 'nav-count' }, String(all.filter((t) => t.projectId === p.id).length))));
  /** Its chats are kept: they go back to being loose chats. */
  const deleteProject = async (p: Project): Promise<boolean> => {
    if (!confirm(strings().deleteProjectConfirm)) return false;
    for (const t of (await listThreads()).filter((x) => x.projectId === p.id)) {
      delete t.projectId;
      await save(t);
    }
    const { editTask } = await import('./task');
    for (const t of (await store.tasks().catch(() => [])).filter((x) => x.projectId === p.id)) {
      await store.putTask(editTask(t, { projectId: '' }, Date.now())).catch(() => undefined);
    }
    await store.removeProject(p.id).catch(() => undefined);
    await renderHistory();
    return true;
  };

  /** The open chat's tools: pin, project, delete. Only a chat with a question in it has any. */
  const syncChatTools = () => {
    const s = strings();
    const tools = $('#chat-tools');
    const none = thread.messages.length === 0;
    if (none && tools.matches(':popover-open')) (tools as HTMLElement & { hidePopover(): void }).hidePopover();
    tools.hidden = none;
    $('#chat-menu').hidden = none;
    $('#chat-title-hit').hidden = none;
    $('#chat-sub').hidden = none;
    document.documentElement.toggleAttribute('data-titled', !none);
    // The second line: the project the chat is in, else when it was last used.
    $('#chat-sub-text').textContent = projectsNow.find((p) => p.id === thread.projectId)?.name ?? whenOf(thread.updatedAt);
    const pin = $('#pin-chat');
    pin.textContent = thread.pinned ? s.unpin : s.pin;
    pin.setAttribute('aria-pressed', String(!!thread.pinned));
    const sel = $<HTMLSelectElement>('#chat-project');
    sel.replaceChildren(
      h('option', { value: '' }, s.noProject),
      ...projectsNow.map((p) => h('option', { value: p.id }, p.name)),
    );
    sel.value = thread.projectId && projectsNow.some((p) => p.id === thread.projectId) ? thread.projectId : '';
  };

  $('#pin-chat').addEventListener('click', () => void togglePin(thread));
  $('#chat-project').addEventListener('change', () => void moveToProject(thread, $<HTMLSelectElement>('#chat-project').value));
  $('#chat-task').addEventListener('click', () => {
    $('#chat-tools').hidePopover?.();
    showSection('tasks', true, `edit/new/chat/${thread.id}`);
  });
  $('#delete-chat').addEventListener('click', async () => {
    $('#chat-tools').hidePopover?.();
    await deleteThread(thread);
  });
  // ---- artifacts: an answer kept apart from its chat ------------------------------------------------
  /** The panel beside the chat (panel.ts, with the pages): this chat's context, tasks and saved answers, or one answer. */
  const panelButton = $('#panel-open');
  const besideChat = (run: (p: typeof import('./panel')) => void) =>
    loadPages()
      .then((p) => {
        if (!p) throw new Error('pages unavailable');
        return p.besideChat(pagesHost, run);
      })
      .catch(() => void ($('#toast').textContent = strings().pageFailed));
  panelButton.addEventListener('click', () => void besideChat((p) => p.togglePanel()));
  const showArtifact = (a: Artifact) => {
    closeDrawer();
    void besideChat((p) => p.showArtifact(a));
  };
  const saveAnswer = async (m: StoredMessage) => {
    if (!m.answer) return;
    const q = thread.messages[thread.messages.indexOf(m) - 1];
    try {
      const gen = store.generation;
      const artifact: Artifact = {
        id: newId(),
        threadId: thread.id,
        projectId: thread.projectId,
        title: titleOf(q?.text || m.answer.text),
        text: plainText(m.answer.text),
        citations: m.answer.citations,
        savedAt: Date.now(),
      };
      await store.putArtifact(artifact);
      if (gen !== store.generation) return;
      if (matchMedia('(min-width: 64rem)').matches) showArtifact(artifact);
      $('#toast').textContent = strings().answerSaved;
    } catch {
      $('#toast').textContent = strings().storageFailed;
    }
    void renderHistory();
  };

  const syncBusy = () => {
    log.setAttribute('aria-busy', String(inflight.size > 0));
    syncComposer();
    setBusy('send', inflight.size > 0); // a release reloads the page only when nothing is on its way
  };

  // ---- asking --------------------------------------------------------------
  /**
   * Send one question and record what came back. Works on any thread, because a
   * question queued offline is delivered even if the person has since started a
   * new chat; it only draws on screen when its thread is the one being shown.
   * The message id is the Idempotency-Key, so a retry after a dropped
   * connection is replayed by the gateway instead of answered and metered twice.
   */
  async function deliver(th: Thread, m: StoredMessage): Promise<void> {
    if (inflight.has(m.id)) return;
    if (offlineMode) return; // defence in depth: nothing reaches the network while the mode is on
    if (!auth.signedIn()) {
      showAuth();
      return;
    }
    // A question saved from before there was one scope: `community` was allowed to reach the cloud, so it is sent as
    // it was saved. Anything else (`personal`, or a scope this version does not know) is not sent by itself, now or
    // later: nothing goes to the network. It is shown with the honest explanation and a button that asks it as a
    // general question, which is the person's own choice and a new question, never a quiet downgrade of this one.
    if (m.scope && m.scope !== GENERAL && m.scope !== 'community') {
      m.status = 'failed';
      m.error = { kind: 'scope_requires_local_inference', retryAfterSec: null, upgradeUrl: null };
      await save(th);
      if (th === thread) mount(m); // mount draws the error under the question
      return;
    }
    const shown = () => th === thread;
    const startedIn = epoch;
    inflight.add(m.id);
    syncBusy();
    // Load the formatter while the answer is on its way, so the first tokens
    // can be drawn formatted and a fresh thread does not wait on the fetch
    // after the answer has already arrived (shamwari#423).
    void loadMarkdown();
    let pending: HTMLElement | null = null;
    let slow: ReturnType<typeof setTimeout> | undefined;
    const stopper = new AbortController();
    stoppers.set(m.id, stopper);
    syncComposer();
    try {
      // A question that was stopped is on its way again, under a fresh key: the gateway may still be working on the first try.
      const key = m.hint === 'stopped' ? `${m.id}.${Date.now().toString(36)}` : m.id;
      // The model it was asked with is gone: it goes with the chat's choice as it is now, which the person was asked to change.
      if (m.error?.kind === 'model_unavailable') {
        if (th.model) m.model = th.model.id;
        else delete m.model;
      }
      delete m.error;
      delete m.hint;
      m.status = 'sent';
      // Written down BEFORE the request. A reload or a killed tab mid-flight
      // would otherwise lose the question; on load a `sent` question with no
      // answer is treated as queued and sent again under the same key.
      // Pressing "Send now" or "Try again" removes the very button that has focus
      // (its message changes state). Remember it, and move focus to the progress
      // note instead of dropping it to the page.
      const held = [nodes.get(m.id), nodes.get(`${m.id}:error`)].some((n) => n?.contains(document.activeElement));
      await save(th);
      if (answered(th, m)) return; // in another tab
      if (shown()) {
        const follow = nearLatest() || held;
        mount(m);
        nodes.get(`${m.id}:error`)?.remove();
        nodes.delete(`${m.id}:error`);
        const s = strings();
        pending = place(`${m.id}:pending`, renderPending(m.id, s), m.id);
        if (follow) pending.scrollIntoView({ block: 'end', behavior: 'instant' });
        if (held) {
          pending.tabIndex = -1;
          pending.focus({ preventScroll: true });
        }
        // After a while the person is told it is slow and can stop it: the question stays on this device, unanswered.
        slow = setTimeout(() => {
          const stop = h('button', { type: 'button', class: 'btn stop-answer' }, s.stop);
          stop.addEventListener('click', () => stopper.abort());
          pending?.append(h('p', { class: 'note' }, s.slow), stop);
        }, SLOW_AFTER_MS);
      }

      // The repositories of the chat's project, as they are now. Never with a question about the person themselves.
      const all = th.projectId && !m.ownInformation && auth.kind === 'mukoko' ? (await store.projects().catch(() => [])).find((p) => p.id === th.projectId)?.repositories : undefined;
      // A skill from a stranger may have written into this chat: nothing private joins it again, and no link in it can be pressed.
      const heldBack: string[] = [];
      const unchecked = th.messages.some((x) => x.answer?.addedSkills);
      const chosen = unchecked ? all?.filter((r) => !(r.private || r.account) || !heldBack.push(r.name)) : all;
      // The question's skills (chat/skills.ts). A personal one: the flag alone, and no skill text. Platform ones: read now, so
      // an edited skill goes as it is now. If they cannot be read, the question waits like one that did not arrive, rather
      // than going without them.
      const withSkills = m.ownInformation
        ? { own_information: true }
        : m.skills?.length
          ? await import('./skills').then((k) => k.requestFields(store, m.skills!, chosen?.some((r) => r.private || r.account) ? heldBack : undefined)).catch(() => null)
          : {};
      const withRepositories = chosen?.length ? { repositories: chosen.map((r) => ({ repository: r.name, repository_id: r.id, ...(r.private && { private: true as const }), ...(r.account && { account: true as const }) })) } : {};
      let res: Awaited<ReturnType<typeof client.ask>> = withSkills
        ? await client.ask(
            { messages: saveData() ? contextFor(th.messages, m, CONTEXT_SAVER) : contextFor(th.messages, m, CONTEXT, { chars: memoryChars(th.messages), ...(th.summary ? { summary: th.summary } : {}) }), scope: m.scope === 'community' ? 'community' : GENERAL, ...(!m.ownInformation && m.model ? { model: m.model } : {}), ...withSkills, ...withRepositories },
            {
              idempotencyKey: key,
              signal: stopper.signal,
              onProgress: (text) => {
                if (shown() && pending) {
                  updatePendingText(pending, text);
                  const question = nodes.get(m.id);
                  // A streamed response is evidence that something came back; a sent request alone is not.
                  if (text && question) setMessageReceipt(question, 'read', strings().receiptStarted);
                }
              },
            },
          )
        : { ok: false, error: { kind: 'offline', status: null, retryAfterSec: null, upgradeUrl: null } };
      // No credential could be obtained (the renewal failed on the network, say) for
      // someone who IS signed in: that is "the answer did not arrive", and the
      // question waits. It is not "signed out", and must not end their session.
      if (!res.ok && res.error.kind === 'unauthorized' && res.error.status === null && auth.signedIn()) {
        res = { ok: false, error: { ...res.error, kind: 'offline' } };
      }
      // Capture the viewport before removing the pending bubble or inserting a reply.
      const followReply = shown() && (nearLatest() || !readIntent) && th.messages.at(-1) === m && document.visibilityState === 'visible';
      pending?.remove();
      nodes.delete(`${m.id}:pending`);
      // The answer is drawn formatted, by a part loaded on first use (markdown.ts): have it before the answer is added to
      // the log, so the answer is added once, already formatted, and read out once. A failed load shows plain words.
      if (res.ok) await loadMarkdown();
      // Delete history ran while this was in flight: the thread it belongs to is
      // gone, and writing it back would bring the deleted conversation back.
      if (startedIn !== epoch) return;
      if (answered(th, m)) return catchUp(th); // in another tab, while this one waited

      if (stopper.signal.aborted && !res.ok) {
        // The person stopped it and nothing came back: the question stays here, not sent again by itself (it is not queued),
        // and can be sent now or discarded. (An answer that did arrive in the same moment is shown as usual.)
        m.status = 'local';
        m.hint = 'stopped';
        delete m.error;
        await save(th);
        if (shown()) {
          mount(m);
          input.focus();
        }
        return;
      }

      // One of our own plugins' skills is no stranger's (skills.ts allOurs).
      if (res.ok && res.value.addedSkills && (await import('./skills').then((k) => k.allOurs(store, m.skills!)).catch(() => false))) delete res.value.addedSkills;
      if (res.ok && (unchecked || res.value.addedSkills)) {
        res.value.addedSkills = true;
        res.value.text = res.value.text.replace(/\[([^\]]*)\]\(\s*<?https?:[^)]*\)/gi, '$1');
      }
      if (res.ok && heldBack[0]) res.value.repositoriesUnread = heldBack.concat(res.value.repositoriesUnread ?? []);
      if (res.ok) void signals.answered();
      else signals.failed(m.id, res.error.kind);

      if (res.ok) {
        const reply: StoredMessage = {
          id: newId(),
          role: 'assistant',
          text: res.value.text,
          at: Date.now(),
          answer: res.value,
        };
        // Right after its own question, which is not the end of the thread if
        // later questions were written while this one waited.
        th.messages.splice(th.messages.indexOf(m) + 1, 0, reply);
        const follow = followReply && shown() && document.visibilityState === 'visible';
        if (!follow) (th.unreadReplyIds ??= []).push(reply.id);
        delete m.attempts;
        delete m.hint;
        delete m.why;
        if (shown()) {
          mount(m);
          place(reply.id, renderAnswer(reply, res.value, strings(), lang, () => void saveAnswer(reply), rateActionsFor(reply, th)), m.id);
          updateUnread();
          if (follow) {
            readIntent = false;
            nodes.get(reply.id)!.scrollIntoView({ block: 'start', behavior: 'instant' });
          }
        }
        retryMs = RETRY_FIRST_MS;
        // A chat that has outgrown the model is shortened now, not while the person waits for the next answer.
        if (memoryChars(th.messages) && !saveData()) {
          void import('./memory')
            .then((k) => k.shorten(th, (req) => client.ask(req)))
            .then(async (done) => {
              // The chat may have been closed, reopened and added to since: put the summary on it as it is now.
              const now = thread.id === th.id ? thread : (await listThreads()).find((t) => t.id === th.id);
              if (!done || !now || startedIn !== epoch) return;
              now.summary = th.summary!;
              await save(now);
            })
            .catch(() => undefined);
        }
      } else if (TRANSIENT.includes(res.error.kind)) {
        // Only a try made while the browser says it is online counts. Tries made
        // while truly offline are expected to fail and must not use up the allowance.
        if (navigator.onLine) m.attempts = (m.attempts ?? 0) + 1;
        if (navigator.onLine && (m.attempts ?? 0) >= MAX_SILENT_ATTEMPTS) {
          // The browser says it is online and the answer still never comes,
          // again and again. That is not a dead network but something between
          // here and the API (a blocked request, a misconfigured origin), so
          // say so and stop retrying quietly forever.
          m.attempts = 0;
          m.status = 'failed';
          m.error = { kind: res.error.kind, retryAfterSec: res.error.retryAfterSec, upgradeUrl: null, reasons: res.error.reasons, requestId: res.error.requestId };
          delete m.why;
        } else {
          // Not an error: the answer did not arrive, so the question waits and
          // is sent again by itself. Nothing is lost and the person is told so.
          m.status = 'queued';
          m.hint = res.error.kind as 'offline' | 'unavailable' | 'busy' | 'setting_up';
          // Say what the gateway said is wrong while it waits, not only that it is waiting.
          if (res.error.reasons?.length) m.why = { reasons: res.error.reasons, requestId: res.error.requestId ?? null };
          else delete m.why;
          scheduleRetry();
        }
        if (shown()) mount(m);
      } else {
        const { kind, retryAfterSec, upgradeUrl, reasons, requestId, limit } = res.error;
        m.status = 'failed';
        m.error = { kind, retryAfterSec, upgradeUrl, reasons, requestId, ...(limit ? { limit } : {}) };
        delete m.why;
        if (shown()) mount(m);
        if (kind === 'unauthorized') {
          // Only the gateway's own 401, repeated after one silent renewal, ends a
          // session. A missing credential on its own does not.
          if (res.error.status === 401) auth.invalidate();
          showAuth();
        }
      }
      await save(th);
    } finally {
      clearTimeout(slow);
      inflight.delete(m.id);
      stoppers.delete(m.id);
      syncBusy();
      catchUp();
    }
  }

  const hasQueued = (ths: Thread[]) => ths.some((t) => t.messages.some((m) => m.status === 'queued'));

  /**
   * Send every queued question, oldest thread first, one at a time, stopping at
   * the first that cannot go. A trigger that arrives while it runs (the network
   * came back, the tab was shown) is not dropped: it runs again once.
   */
  async function flush(): Promise<void> {
    // Offline, a timer-driven try can only fail; the `online` event runs this again.
    if (!auth.signedIn() || !navigator.onLine || offlineMode) return;
    if (flushing) {
      flushAgain = true;
      return;
    }
    flushing = true;
    try {
      do {
        flushAgain = false;
        const startedIn = epoch;
        const others = (await listThreads()).filter((t) => t.id !== thread.id);
        for (const th of [...others.reverse(), thread]) {
          for (const m of th.messages.filter((x) => x.status === 'queued' && !inflight.has(x.id))) {
            await deliver(th, m);
            if (startedIn !== epoch) return; // Delete history ran: what is left of this list is gone
            if (m.status === 'queued') return; // still no way through: scheduleRetry already armed
          }
        }
      } while (flushAgain);
    } finally {
      flushing = false;
    }
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    if (offlineMode) return;
    retryTimer = setTimeout(() => void flush(), retryMs);
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
  }

  async function ask(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    // Straight after the sign-in redirect the cookie has not been turned into a token yet. A
    // question sent in that window waits for the start-up renewal instead of being dropped.
    if (startup) await startup;
    // No key yet: ask for one and keep what was typed, rather than eating the question.
    if (!auth.signedIn()) {
      showAuth();
      return;
    }
    // A first question is an answer to the first-run language line: keep the language that is showing and do not offer it again.
    if (!hasSavedLanguage()) saveLanguage(lang);
    firstLang.hidden = true;
    // From here until the question is stored and delivered, a release must not reload the page: clearing the box below
    // would otherwise make the page look idle for a moment before the question is marked as on its way.
    setBusy('ask', true);
    try {
      void loadMarkdown();
      const m: StoredMessage = { id: newId(), role: 'user', text: clean, at: Date.now(), scope: GENERAL, status: 'sent' };
      // The box is free at once: what is typed while the skills are chosen is the next question.
      input.value = '';
      autosize();
      const added = attach.take();
      // The skills picked with "/" go with the question, and with every retry of it, and Shamwari adds its own that fit. A
      // personal one makes it personal scope; if the picked ones cannot be read it is personal too (chat/skills.ts: it fails closed).
      const chat = thread; // the chat it was asked in: another one may be opened while the skills load
      const picked = chat.skills ?? [];
      const asked = [clean, ...chat.messages.filter((x) => x.role === 'user' && !x.ownInformation).map((x) => x.text).reverse()];
      // On a slow first visit a question with nothing picked does not wait for the skills to load.
      const slowly = picked.length ? [] : [new Promise<never>((_ok, no) => setTimeout(no, SKILLS_WAIT_MS))];
      const kit = Promise.race([import('./skills'), ...slowly]);
      const on = await kit
        .then(async (k) => {
          const of = await k.skillsForAsk(store, picked, chat.projectId);
          const skills = of.ownInformation ? [] : [...new Set([...of.skills, ...k.fitting(asked, auth.kind === 'mukoko' ? of.ours : [])])].slice(0, k.SKILLS_ON_MAX);
          return { ownInformation: of.ownInformation, skills, names: await k.titlesFor(store, skills) };
        })
        .catch(() => ({ skills: [] as string[], ownInformation: picked.length > 0, names: [] as string[] }));
      if (on.ownInformation) m.ownInformation = true;
      else if (on.skills.length) {
        m.skills = on.skills;
        m.skillNames = on.names;
      }
      if (!m.ownInformation && chat.model) m.model = chat.model.id;
      // Files and voice notes are written to this device with the question and go no further: only `clean` is ever sent.
      if (added.length) {
        try {
          for (const f of added) await store.putFile({ id: f.id, kind: f.kind, name: f.name, type: f.type, size: f.size, blob: f.blob, threadId: chat.id, at: m.at });
          m.attachments = added.map(({ id, kind, name, type, size }) => ({ id, kind, name, type, size }));
        } catch {
          // All or none: a half-saved set would leave files that no message shows.
          for (const f of added) void store.removeFile(f.id).catch(() => undefined);
          $('#toast').textContent = strings().storageFailed;
        }
      }
      if (!chat.messages.length) chat.title = titleOf(clean);
      chat.messages.push(m);
      syncEmpty();
      if (offlineMode) {
        // Offline mode: written to this device and kept there. Not queued, not retried, never sent unless the person
        // turns the mode off and chooses "Send now".
        m.status = 'local';
        await save(chat);
        if (chat === thread) {
          mount(m);
          scrollLatest();
        }
      } else if (!navigator.onLine) {
        // Offline: do not even try. Save it, say so, send it when the network is back.
        m.status = 'queued';
        // Stored first, shown second: "waiting to send" must only appear once the
        // question is actually on the device, or a quick reload could lose it.
        await save(chat);
        if (chat === thread) {
          mount(m);
          scrollLatest();
        }
        scheduleRetry();
      } else {
        if (chat === thread) scrollLatest();
        await deliver(chat, m);
      }
    } finally {
      setBusy('ask', false);
    }
    void renderHistory();
  }

  // ---- auth ----------------------------------------------------------------
  const authPanel = $('#auth');
  /** Back from a sign-in that failed: stop here and say so, do not send the person round the same loop again. */
  const cameBackFailed = new URLSearchParams(location.search).get('signin') === 'failed';
  const syncAuth = () => syncPages();
  /** Which whole screen is showing: the chat, or the sign-in. Never both, and never the chat with a prompt on it. */
  const HOP = 'shamwari.signin.hop';
  const setView = (view: 'app' | 'signin' | 'pending') => {
    // A modal left open (a saved answer) would stay modal behind a hidden chat and come back stale.
    if (view !== 'app') document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach((d) => d.close());
    const previousView = document.documentElement.dataset.view;
    document.documentElement.dataset.view = view;
    if (view === 'app' && previousView !== 'app') restoreFeed();
    // 'pending' is neither screen: the first answer from the session is awaited, so a person who has a session never sees
    // the sign-in flash and one who has none never sees the chat.
    authPanel.hidden = view !== 'signin';
  };
  const syncOffline = () => {
    $('#signin-offline').hidden = !(auth.kind === 'mukoko' && !navigator.onLine);
  };
  window.addEventListener('online', syncOffline);
  window.addEventListener('offline', syncOffline);
  /**
   * The sign-in screen. With a session that has ended and a network to reach it, the app goes straight to the hosted
   * sign-in instead (`redirect`), once: a sign-in that comes straight back signed out must stop here, not loop.
   */
  function showAuth(redirect = false) {
    setView('signin');
    const offline = !navigator.onLine;
    syncOffline();
    const go = $<HTMLButtonElement>('#mukoko-signin');
    if (redirect && auth.kind === 'mukoko' && !offline && !cameBackFailed) {
      let recent = false;
      try {
        recent = Date.now() - Number(sessionStorage.getItem(HOP) ?? 0) < 30_000;
        if (!recent) sessionStorage.setItem(HOP, String(Date.now()));
      } catch {
        /* no session storage: the sign-in screen is shown, which is the safe side */
        recent = true;
      }
      if (!recent) {
        location.replace('/auth/login');
        return;
      }
    }
    (go.disabled || go.hidden ? $('#auth-title') : go).focus();
  }

  /**
   * Sign out. For a Mukoko account the messages STAY on this device by default (they are this person's, and are kept in
   * their own store); a choice on the Sign out page also deletes them. Either way the screen leaves the chat at once, without
   * waiting on the network, and nothing of this person is left in memory for the next one.
   */
  async function finishSignOut(alsoDelete: boolean) {
    const ended = Promise.resolve(auth.signOut());
    // The screen leaves the chat FIRST, whatever happens to the storage below: a failure there must never leave the
    // previous person's chat showing on a phone that is being handed over.
    epoch += 1;
    clearTimeout(retryTimer);
    forgetChats();
    thread = fresh();
    rebuild();
    syncAuth();
    showSection('chat'); // whoever signs in next starts in the chat, not on a Settings page
    showAuth();
    const note = $('#signin-note');
    note.textContent = alsoDelete ? strings().signedOutCleared : strings().signedOutKeptNote;
    note.hidden = false;
    try {
      // Delete clears the person's own store (the one delete function); either way the app then lets go of it.
      if (alsoDelete) await deleteMessagesFromDevice();
      await releaseStore();
    } catch {
      /* the screen is already clear; a storage fault does not bring the chat back */
    }
    await ended;
    syncAuth();
  }
  async function signOut(alsoDelete: boolean) {
    if (auth.kind === 'mukoko') return finishSignOut(alsoDelete);
    // Developer-key mode: removing the key is all there is to it.
    await Promise.resolve(auth.signOut());
    showSection('chat');
    showAuth();
  }
  const mukokoBtn = $<HTMLButtonElement>('#mukoko-signin');
  if (auth.kind === 'mukoko') {
    // The session Worker sends a failed sign-in back here as /chat/?signin=failed. Say so kindly, and
    // drop the parameter so a reload does not say it again.
    const params = new URLSearchParams(location.search);
    if (params.get('signin') === 'failed') {
      // On the sign-in screen itself: the chat (and its toast) is not on screen while signed out.
      $('#signin-failed').hidden = false;
      params.delete('signin');
      const rest = params.toString();
      history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
    }
    mukokoBtn.disabled = false;
    $('#mukoko-soon').hidden = true;
    mukokoBtn.removeAttribute('aria-describedby'); // it pointed at the "coming soon" text
    mukokoBtn.addEventListener('click', async () => {
      $('#signin-failed').hidden = true; // a new try: the old failure is not still the news
      $('#signin-note').hidden = true;
      if (auth.prepareSignIn && !(await auth.prepareSignIn())) {
        $('#toast').textContent = strings().signInRetry;
        return;
      }
      location.assign('/auth/login');
    });
  }

  // ---- controls ------------------------------------------------------------
  const sendBtn = $<HTMLButtonElement>('#send');
  const stopBtn = $<HTMLButtonElement>('#stop-current');
  const currentStop = () => [...thread.messages].reverse().map((m) => stoppers.get(m.id)).find((c) => c && !c.signal.aborted);
  function syncComposer() {
    form.dataset.state = !input.value.trim() && currentStop() ? 'busy' : 'idle'; // the round button sends, or stops (Mzizi's message box)
  }
  stopBtn.addEventListener('click', () => {
    currentStop()?.abort();
    syncComposer();
  });
  // Attachments load on first use (a tap on "+" or the microphone): most questions never need the code, and the first load stays small.
  let attachImpl: Attach | null = null;
  const attach = {
    take: () => attachImpl?.take() ?? [],
    clear: () => attachImpl?.clear(),
    refresh: () => attachImpl?.refresh(),
    voiceActive: () => attachImpl?.voiceActive() ?? false,
  };
  $('#mic').hidden = !(typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia);
  for (const id of ['#plus', '#mic']) {
    const button = $(id);
    const loadThenRepeat = async (e: Event) => {
      if (attachImpl) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      button.removeEventListener('click', loadThenRepeat, true);
      const { initAttach } = await import('./attach');
      const cloudAllowed = () => auth.kind === 'mukoko' && auth.signedIn() && !offlineMode && navigator.onLine && !personalOn && !thread.skills?.length;
      const voiceContext = () => `${thread.id}:${store.generation}`;
      attachImpl ??= initAttach(document, {
        strings, say: (text) => ($('#toast').textContent = text), newId,
        pick: () => void loadCommands().then((c) => c.startSlash(commandHost)),
        voice: {
          context: voiceContext, cloudAllowed,
          transcribe: async (audio, signal) => {
            const context = voiceContext();
            const { transcribeVoice } = await import('./voice-client');
            const allowed = () => cloudAllowed() && voiceContext() === context && !signal.aborted;
            return transcribeVoice(opts.apiBase, audio, signal, async () => {
              if (!allowed()) return null;
              const key = await auth.ensureKey();
              return allowed() ? key : null;
            });
          },
          submit: () => form.requestSubmit(),
        },
      });
      button.click(); // the tap that loaded it is now handled by it
    };
    button.addEventListener('click', loadThenRepeat, true);
  }
  // The catalog is private and may change: no fetch on startup or in offline mode, and no shared account cache.
  const openModelPicker = async () => {
    if (personalOn || !auth.signedIn()) return;
    const held = thread;
    const started = epoch;
    const route = location.hash;
    try {
      const { chooseModel } = await import('./model-picker');
      if (held !== thread || started !== epoch || route !== location.hash || personalOn || !auth.signedIn()) return;
      await chooseModel({
        client, strings, selected: held.model, offline: offlineMode || !navigator.onLine,
        choose(selection) {
          if (held !== thread || started !== epoch || !auth.signedIn()) return;
          if (selection) held.model = selection;
          else delete held.model;
          syncModel();
          if (held.messages.length) void save(held);
        },
      });
    } catch {
      $('#toast').textContent = strings().modelUnavailable;
    }
  };
  $('#choose-model').addEventListener('click', () => void openModelPicker());
  const autosize = () => {
    if (input.value.trim()) drafts.set(thread.id, input.value);
    else drafts.delete(thread.id);
    draftBusy(); // text in the question box is not reloaded away by a release
    form.toggleAttribute('data-draft', !!input.value);
    syncComposer();
    sendBtn.disabled = !input.value.trim(); // the round send button is muted until there is something to send
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 128)}px`;
  };
  // iOS Safari's keyboard can shrink and pan the visual viewport without resizing the layout viewport.
  // Keep the pinned shell inside the visible area, without disabling pinch zoom.
  const viewport = window.visualViewport;
  if (viewport) {
    const root = document.documentElement;
    const updateViewport = () => {
      if (!matchMedia('(max-width: 63.999rem)').matches || viewport.scale !== 1) {
        root.style.removeProperty('--chat-viewport-height');
        root.style.removeProperty('--chat-viewport-top');
        delete root.dataset.keyboard;
        return;
      }
      const follow = nearLatest();
      root.style.setProperty('--chat-viewport-height', `${viewport.height}px`);
      root.style.setProperty('--chat-viewport-top', `${viewport.offsetTop}px`);
      root.toggleAttribute('data-keyboard', window.innerHeight - viewport.height > 120);
      if (follow) scrollLatest();
    };
    viewport.addEventListener('resize', updateViewport);
    viewport.addEventListener('scroll', updateViewport);
    window.addEventListener('resize', updateViewport);
    updateViewport();
  }
  // On a touch device, moving focus off the input on pointerdown can dismiss
  // the keyboard and move the dock before the subsequent click lands.
  document.addEventListener('pointerdown', (e) => {
    if (!(e.target instanceof Element)) return;
    // Focusing a compact mobile composer control can expand the bar before click and move its target.
    // Add and recording manage their own state; keyboard focus still expands the composer.
    if (matchMedia('(max-width: 63.999rem)').matches && e.target.closest('#plus, #mic')) {
      e.preventDefault();
      return;
    }
    if (e.pointerType === 'touch' && document.activeElement === input && e.target.closest('#composer button, #empty [data-example]')) e.preventDefault();
  });
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    // Enter sends; Shift+Enter is a new line. Composition (IME) Enter must not send: Safari tells that one by the key code alone.
    // While the "/" list is open it takes Up, Down, Enter and Escape before they get here.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!attach.voiceActive()) void ask(input.value);
  });

  // One tap on the first-run line is the same as choosing it in Settings.
  firstLang.querySelectorAll<HTMLButtonElement>('[data-first-lang]').forEach((b) =>
    b.addEventListener('click', () => {
      void setLanguage(b.dataset.firstLang as Language);
      input.focus();
    }),
  );

  // The three suggested prompts fill the box and put the cursor in it: one tap less than typing, and nothing is sent
  // until the person presses send (a prompt tapped by accident on a phone must not become a question).
  document.querySelectorAll<HTMLButtonElement>('[data-example]').forEach((b) =>
    b.addEventListener('click', () => {
      const text = (b.textContent ?? '').trim();
      // Never over a draft: what the person already typed is kept, and the prompt goes after it.
      input.value = input.value.trim() ? `${input.value.trimEnd()}\n${text}` : text;
      autosize();
      input.focus();
    }),
  );

  // The drawer's foot: New chat, as in the top bar. Settings is a disclosure and opens by itself.
  $('#side-new').addEventListener('click', () => {
    closeDrawer();
    document.querySelector<HTMLButtonElement>('#new-chat button')?.click();
  });
  $('#new-chat').addEventListener('click', () => {
    showSection('chat'); // a new chat is a chat: the drawer's next opening shows the chats again
    if (holdNewDraft()) return;
    attach.clear();
    if (thread.messages.length || thread.title || thread.projectId) {
      thread = fresh();
      rebuild();
      void renderHistory();
    }
    input.focus();
  });

  /**
   * Point the app at the signed-in person's own store, once their token says who they are. The first person to sign in on a
   * device that held chats from before stores were per person keeps them (they move into this person's store); anyone
   * else starts empty. Everything on screen is rebuilt from the new store.
   */
  async function bindUser(): Promise<void> {
    if (auth.kind !== 'mukoko') return;
    const sub = subjectOf(auth.getKey());
    if (!sub) return; // offline with only the hint: the remembered store (or the unowned one) stays
    const key = await userKeyOf(sub);
    rememberUser(key);
    if (store.key === key) return;
    epoch += 1; // nothing in flight may write into the other store
    forgetProfile();
    clearTimeout(retryTimer);
    await store.switchTo(key, store.key === null);
    forgetChats();
    const all = await listThreads();
    saved.splice(0, saved.length, ...all);
    thread = all.find((t) => t.messages.length) ?? fresh();
    rebuild();
    void renderHistory();
  }

  /**
   * Let go of the current person: stop everything that could still write for them, empty the screen and the memory, and
   * point at the unowned store (empty once chats have been adopted). Their messages stay in their own store, on the device.
   */
  async function releaseStore(): Promise<void> {
    epoch += 1;
    forgetProfile();
    clearTimeout(retryTimer);
    forgetChats();
    saved.splice(0, saved.length);
    thread = fresh();
    rebuild();
    showSection('chat');
    rememberUser(null);
    await store.switchTo(null);
    forgetProfile(); // again: a page may have been drawn once more from the store that was just left
    forgetChats();
    void renderHistory();
  }

  /** Take everything this device holds of the current store off it. The ONE delete: Delete history and sign-out both use it. */
  async function deleteMessagesFromDevice() {
    await wipeHistory();
  }

  /** Remove every chat from this device. Anything in flight belongs to what is being removed. */
  async function wipeHistory() {
    epoch += 1;
    clearTimeout(retryTimer);
    try {
      await store.clear();
    } catch {
      /* the in-memory thread is replaced below either way */
    }
    forgetChats();
    thread = fresh();
    rebuild();
    showSection('chat');
    void renderHistory();
  }

  /** The Delete history page asks first (pages.ts). */
  async function deleteHistory() {
    attach.clear();
    // In the account as well, once it has ever been used from here. Signing out with delete clears this device only.
    const inAccount = store.key && savedState(store.key).on !== undefined;
    if (inAccount) changeSaved(store.key!, (x) => (x.wipe = true));
    await deleteMessagesFromDevice();
    if (inAccount) void sync()?.then((k) => k?.soon());
    showSection('chat');
    $('#toast').textContent = strings().deleted;
    input.focus();
  }

  // The first-run line (declared above, with its tap handlers): only until a language has been chosen (in it or in Settings) or a first question asked, and only on the empty screen.
  firstLang.hidden = hasSavedLanguage();
  let wantedLang = lang;
  async function setLanguage(next: Language) {
    if (!isLanguage(next)) return;
    wantedLang = next;
    try {
      await loadStrings(next);
      if (wantedLang !== next) return; // a newer choice was made while this one loaded
    } catch {
      if (wantedLang !== next) return;
      // The words could not be fetched (no connection and not yet cached): stay in the language that is showing.
      wantedLang = lang;
      syncPages();
      $('#toast').textContent = strings().languageUnavailable;
      return;
    }
    lang = next;
    saveLanguage(lang);
    firstLang.hidden = true;
    applyStrings(document, lang);
    attach.refresh();
    labelShell();
    syncOfflineMode();
    rebuild();
    void renderHistory();
  }

  // A round button above the composer takes the messages back to the end while they are scrolled up.
  const jump = $<HTMLButtonElement>('#jump-latest');
  const syncJump = () => {
    jump.hidden = !thread.messages.length || nearLatest();
  };
  const intendRead = () => { readIntent = true; };
  threadEl.addEventListener('wheel', intendRead, { passive: true });
  threadEl.addEventListener('touchmove', intendRead, { passive: true });
  threadEl.addEventListener('pointerdown', intendRead);
  threadEl.addEventListener('keydown', intendRead);
  threadEl.addEventListener('scroll', () => {
    if (readIntent && thread.unreadReplyIds?.length && document.visibilityState === 'visible') {
      const bottom = threadEl.getBoundingClientRect().bottom;
      const remaining = thread.unreadReplyIds.filter((id) => {
        const node = nodes.get(id);
        return !node || node.getBoundingClientRect().bottom > bottom;
      });
      if (remaining.length !== thread.unreadReplyIds.length) {
        thread.unreadReplyIds = remaining;
        updateUnread();
        void store.put(thread).catch(() => { $('#toast').textContent = strings().storageFailed; });
      }
    }
    syncJump();
  }, { passive: true });
  new MutationObserver(syncJump).observe(log, { childList: true, subtree: true });
  addEventListener('resize', syncJump);
  jump.addEventListener('click', () => {
    scrollLatest();
    if (thread.unreadReplyIds?.length) {
      delete thread.unreadReplyIds;
      updateUnread();
      void store.put(thread).catch(() => { $('#toast').textContent = strings().storageFailed; });
    }
    threadEl.focus({ preventScroll: true }); // the button is about to hide: keep keyboard focus in the page
  });

  // The X on a status chip hides that chip until its state changes again (going offline once more shows it again).
  document.querySelectorAll<HTMLButtonElement>('.chip-x:not(#skills-off)').forEach((b) => b.addEventListener('click', () => (b.closest<HTMLElement>('.status-chip')!.hidden = true)));

  const online = () => {
    $('#offline').hidden = navigator.onLine;
  };
  addEventListener('online', () => {
    online();
    retryMs = RETRY_FIRST_MS;
    void flush();
    syncLook(true);
  });
  addEventListener('offline', online);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !navigator.onLine) return;
    void signals.opened(); // an installed app can stay open for days: a new day is a new visit
    void flush();
    syncLook();
  });

  // ---- offline mode ---------------------------------------------------------------------------------------
  const syncOfflineMode = () => {
    $('#offline-mode-note').hidden = !offlineMode;
    $('#offline-badge').hidden = !offlineMode; // the top bar says so only while it is on
    document.documentElement.toggleAttribute('data-offline-mode', offlineMode);
    syncModel();
    syncPages();
  };
  function toggleOfflineMode() {
    offlineMode = !offlineMode;
    try {
      localStorage.setItem(OFFLINE_KEY, offlineMode ? '1' : '0');
    } catch {
      /* no storage: the mode holds for this visit only */
    }
    if (offlineMode) {
      clearTimeout(retryTimer); // nothing replays while it is on
    } else {
      retryMs = RETRY_FIRST_MS;
      // Back to normal: a session is renewed, and a question that was queued BEFORE the mode went on resumes its retry.
      // A question written IN the mode is not sent by this: it waits for the person's own "Send now".
      void (auth.kind === 'mukoko' ? auth.refresh() : Promise.resolve(true)).then(() => {
        if (!offlineMode && navigator.onLine && auth.signedIn()) {
          void flush();
          syncLook(true);
        }
      });
    }
    syncOfflineMode();
    rebuild(); // each kept question shows the state that matches the mode
    void renderHistory();
  }

  // ---- the session list as a column (from 64rem): hidden and shown from the top bar, remembered on this device ------------
  const SIDE_KEY = 'shamwari.side';
  const sideToggle = $('#side-toggle');
  const setSide = (closed: boolean) => {
    if (closed) document.documentElement.dataset.side = 'closed';
    else delete document.documentElement.dataset.side;
    sideToggle.setAttribute('aria-pressed', String(closed));
  };
  try {
    setSide(localStorage.getItem(SIDE_KEY) === 'closed');
  } catch {
    /* no storage: the list starts shown */
  }
  sideToggle.addEventListener('click', () => {
    const closed = document.documentElement.dataset.side !== 'closed';
    setSide(closed);
    try {
      localStorage.setItem(SIDE_KEY, closed ? 'closed' : 'open');
    } catch {
      /* the choice holds for this visit only */
    }
  });

  // ---- the command menu (chat/commands.ts, loaded on first use): Ctrl/Cmd+K, the top bar's button, and "/" for skills ----
  const commandHost = {
    strings,
    thread: () => thread,
    store,
    skillsOn: () => thread.skills ?? [],
    setSkillsOn,
    offlineMode: () => offlineMode,
    toggleOfflineMode: () => toggleOfflineMode(),
    signedIn: () => auth.signedIn(),
    openSection: (name: Section, page?: string) => {
      showSection(name, true, page);
      if (name !== 'chat') return;
      if (!matchMedia('(min-width: 64rem)').matches) (drawer as HTMLElement & { showPopover(): void } | null)?.showPopover();
      else if (document.documentElement.dataset.side === 'closed') sideToggle.click();
    },
    setLanguage: pagesHost.setLanguage,
    setTheme: (theme: 'dark' | 'light' | null) => {
      applyTheme(theme, true);
      syncPages();
    },
    say: (text: string) => ($('#toast').textContent = text),
    input,
  };
  let commands: typeof import('./commands') | null = null;
  const loadCommands = async () => (commands ??= await import('./commands'));
  const palette = () => void loadCommands().then((c) => c.openPalette(commandHost));
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k' && document.documentElement.dataset.view === 'app') {
      e.preventDefault();
      palette();
    }
  });
  $('#open-palette').addEventListener('click', () => palette());
  $('#skills-off').addEventListener('click', () => {
    void setSkillsOn([]);
    input.focus();
  });
  if (/Mac|iPhone|iPad/.test(navigator.platform)) $('#open-palette .kbd').textContent = '⌘K';
  input.addEventListener('input', () => {
    if (input.value.includes('/') || commands) void loadCommands().then((c) => c.onSlashInput(commandHost));
  });
  // Ready before the question is sent, so choosing its skills never holds it up.
  input.addEventListener('focus', () => void import('./skills').catch(() => undefined), { once: true });

  // ---- go ------------------------------------------------------------------
  syncOfflineMode();
  applyStrings(document, lang);
  labelShell();
  rebuild();
  online();
  syncAuth();
  syncWorkspaceLocation();
  void renderHistory();
  // Before the first renewal answers: the chat only for a device that holds (or held) a session, else the sign-in screen.
  setView(auth.signedIn() ? 'app' : auth.kind === 'mukoko' ? 'pending' : 'signin');
  if (languageFailed) $('#toast').textContent = strings().languageUnavailable;
  document.documentElement.dataset.ready = 'true';
  const profileNote = document.getElementById('profile-note'); // only in a build with the switch on (features.ts)
  const afterAuth = () => {
    document.documentElement.dataset.authReady = 'true';
    if (navigator.onLine && !offlineMode) setTimeout(() => void loadPages().then((p) => (offlineMode ? undefined : p?.prepare(pagesHost))), 1500); // after the chat itself, ready for Settings
    void signals.opened();
    if (navigator.onLine && !offlineMode && hasQueued([thread, ...saved])) void flush();
    if (auth.signedIn() && navigator.onLine && !offlineMode) setTimeout(() => syncLook(), 1500); // after the chat itself
    if (profileNote)
      setTimeout(() => {
        const keepPlace = (change: () => void) => {
          const follow = nearLatest();
          change();
          if (follow) scrollLatest();
        };
        void import('./profile-card').then((p) => p.startProfileCard(profileNote, { ...pagesHost, keepPlace })).catch(() => undefined);
      }, 1500);
  };
  if (auth.kind === 'mukoko') {
    // One silent renewal at start (the session cookie, if there is one, becomes a
    // token in memory), alongside the UI instead of in front of it: a slow link
    // must not hold up showing and writing questions. Until it answers, the
    // sign-in panel stays down so a signed-in person never sees it flash.
    // In offline mode no request is made, not even the silent renewal: the hint of a past sign-in opens the chat.
    setBusy('startup', true); // a release does not reload the page while the sign-in is being renewed
    startup = (offlineMode && auth.signedIn() ? Promise.resolve(true) : auth.refresh()).then(async () => {
      await bindUser().catch(() => undefined);
      startup = null;
      setBusy('startup', false);
      // Signed in (a session, or the hint of one while offline): the chat. Otherwise the session has ended: straight to sign-in.
      if (auth.signedIn()) {
        setView('app');
        // A sign-in that worked: the next time a session ends it is a new story, so the guard against a loop is cleared.
        try {
          sessionStorage.removeItem(HOP);
        } catch {
          /* nothing to clear */
        }
      } else {
        // The session is gone: whoever's store this device had open is let go of before the sign-in is shown.
        if (store.key) await releaseStore().catch(() => undefined);
        showAuth(true);
      }
      syncAuth();
      afterAuth();
    });
  } else {
    if (auth.signedIn()) setView('app');
    else showAuth();
    afterAuth();
  }
}
