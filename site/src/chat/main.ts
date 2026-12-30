import { startApp } from './app';
import { takeGithubReturn } from './github-return';
import { LANGUAGES } from './strings';
import { authModeOf } from './auth-mode';
import { isBusy, whenIdle } from './busy';
import { checkForUpdate, reloadOnTakeover, settled, startUpdateChecks } from './update-reload';
import { setAppState } from './app-state';
import { applyTheme, savedTheme } from './theme';
import { hideInstallCard, startInstallCard } from './install-card';

takeGithubReturn();
// A theme chosen in the command menu, before anything is drawn.
applyTheme(savedTheme());

// The API origin is fixed at build time (PUBLIC_SHAMWARI_API). It is never read
// from the URL: a link that could repoint the app would send a person's key to
// someone else's server.
const apiBase = document.querySelector<HTMLMetaElement>('meta[name="shamwari-api"]')?.content;

// Mukoko unless the build asked for the developer-key screen by name (chat/auth-mode.ts).
const authMode = authModeOf(document.querySelector<HTMLMetaElement>('meta[name="shamwari-auth"]')?.content);
if (apiBase) {
  void startApp({ apiBase, authMode });
}
// The family's typefaces, after the page has painted in the device's own font.
// Defer the loader itself as well, so this optional work does not compete with the initial app shell.
const loadFonts = () => void import('./fonts').then(({ startFonts }) => startFonts()).catch(() => {
  document.documentElement.dataset.fonts = 'device';
});
if (document.readyState === 'complete') loadFonts();
else addEventListener('load', loadFonts, { once: true });

// Offline shell. Registered after load so it never competes with the first paint,
// and scoped to /chat/ so the marketing pages are never served from it.
if ('serviceWorker' in navigator) {
  let updatePending = false;
  const pageBuild = document.querySelector<HTMLMetaElement>('meta[name="shamwari-build"]')?.content;
  // "v0.4.0+3 · 1a2b3c4d": the last part says which app this is. The same app deployed again under a later number is not an update.
  const fingerprint = (label: string) => label.split(' · ').pop();
  const note = document.getElementById('update-note')!;
  const updateNow = note.querySelector<HTMLButtonElement>('[data-slot="update-prompt-update"]')!;
  updateNow.id = 'update-now';
  updateNow.dataset.i18n = 'reloadNow';
  const later = note.querySelector<HTMLButtonElement>('[data-slot="update-prompt-later"]')!;
  later.id = 'update-later';
  later.dataset.i18n = 'updateLater';
  const locale = () => LANGUAGES[document.documentElement.lang as keyof typeof LANGUAGES]?.strings ?? LANGUAGES.en.strings;
  const waitLine = document.createElement('p');
  waitLine.id = 'update-wait';
  waitLine.dataset.i18n = 'updateWait';
  waitLine.hidden = true;
  let offeredVersion: string | undefined;
  let reloadRequested = false;
  // An installed app finds out about a release as it opens. Until the first touch or key there is nothing to interrupt.
  const OPENING_MS = 15_000;
  let untouched = true;
  for (const event of ['pointerdown', 'keydown', 'input']) addEventListener(event, () => void (untouched = false), { once: true, capture: true });
  const offer = () => {
    updatePending = true;
    hideInstallCard(); // one card at a time, and the update matters more
    note.dispatchEvent(new CustomEvent('update-prompt:show', { detail: { version: offeredVersion, currentVersion: pageBuild } }));
    const title = note.querySelector<HTMLElement>('[data-slot="update-prompt-title"]');
    if (title) {
      title.dataset.i18n = 'updateReady';
      title.textContent = locale().updateReady;
      document.getElementById('update-announcement')!.textContent = title.textContent;
    }
    // The shared component's body names versions; a person needs to know what happens to their chats. The version is in Settings.
    const body = note.querySelector<HTMLElement>('[data-slot="update-prompt-body"]');
    if (body) {
      body.dataset.i18n = 'updateBody';
      body.textContent = locale().updateBody;
    }
    note.querySelector('[data-slot="update-prompt-text"]')?.append(waitLine);
    waitLine.textContent = locale().updateWait;
    updateNow.textContent = locale().reloadNow;
    later.textContent = locale().updateLater;
  };
  const reload = () => {
    if (reloadRequested) return;
    reloadRequested = true;
    try { sessionStorage.setItem('shamwari.updateReload', String(Date.now())); } catch { /* blocked storage */ }
    location.reload();
  };
  // "Check for updates" was pressed: they have asked for the new release, so nothing more is put to them. It applies as soon as
  // it is here, unless something is being written.
  let asked = false;
  const apply = () => {
    updatePending = true;
    setAppState({ update: isBusy() ? 'waiting' : 'updating' });
    whenIdle(reload);
  };
  // Updates are forced (chat/update-reload.ts): a new release's worker takes over at once and the page reloads once,
  // when nothing is being sent or written. There is no "waiting" worker to offer any more.
  const handleTakeover = reloadOnTakeover(!!navigator.serviceWorker.controller, {
      reload,
      now: Date.now,
      storage: sessionStorage,
      whenIdle,
      setTimeout: (fn, ms) => void setTimeout(fn, ms),
      // The new release is in charge. In view: say so and wait for "Update now". In the background: it applies by
      // itself once nothing is being sent or written, so the person comes back to the new version.
      onReady: () => (asked ? apply() : offer()),
      opening: () => untouched && performance.now() < OPENING_MS,
      visible: () => document.visibilityState === 'visible',
      onHidden: (fn) => {
        const hidden = () => {
          if (document.visibilityState !== 'hidden') return;
          document.removeEventListener('visibilitychange', hidden);
          fn();
        };
        document.addEventListener('visibilitychange', hidden);
      },
    });
  navigator.serviceWorker.addEventListener('controllerchange', handleTakeover);
  note.addEventListener('update-prompt:update', () => {
    if (isBusy()) {
      waitLine.hidden = false;
      updateNow.disabled = true;
      // Cancel the requested automatic refresh if Later is pressed; preserve the draft.
      const request = ++reloadChoice;
      whenIdle(() => { if (request === reloadChoice) reload(); });
    } else reload();
  });
  let reloadChoice = 0;
  note.addEventListener('update-prompt:dismiss', () => {
    reloadChoice++;
    updateNow.disabled = false;
    waitLine.hidden = true;
    document.getElementById('update-announcement')!.textContent = '';
  });
  // The release this page is running ("v0.3.1 · 1a2b3c4d"), shown in Settings, so a person can tell which they have.
  const showCurrent = (worker: ServiceWorker | null | undefined) => {
    if (!worker) return;
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => {
      ch.port1.close();
      const running = String(e.data);
      const current = pageBuild || running;
      setAppState({ version: current });
      // A suspended PWA may miss controllerchange. Compare the actual HTML build with its controller.
      if (worker === navigator.serviceWorker.controller && pageBuild && fingerprint(pageBuild) !== fingerprint(running)) {
        offeredVersion = running;
        if (!updatePending) handleTakeover();
        if (!updatePending && !reloadRequested) offer(); // first claim of a stale document
        if (note.dataset.state === 'open') offer();
      }
    };
    worker.postMessage('version', [ch.port2]);
  };
  addEventListener('load', () => {
    navigator.serviceWorker
      .register('/chat/sw.js', { scope: '/chat/', updateViaCache: 'none' })
      .then((reg) => {
        showCurrent(navigator.serviceWorker.controller ?? reg.active);
        // On a first visit the worker is still installing when it registers, so there is no one to answer yet: ask again
        // once it is ready, and after any takeover, so the version line is never left blank.
        void navigator.serviceWorker.ready.then((ready) => showCurrent(ready.active));
        navigator.serviceWorker.addEventListener('controllerchange', () => showCurrent(navigator.serviceWorker.controller));
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible') return;
          // A phone can freeze the app before the reload it began in the background; coming back finishes it.
          if (updatePending && !isBusy()) reload();
          else showCurrent(navigator.serviceWorker.controller);
        });
        addEventListener('pageshow', () => showCurrent(navigator.serviceWorker.controller));
        startUpdateChecks(reg, { document, setInterval: (fn, ms) => setInterval(fn, ms) });
        // "Check for updates" in Settings (pages.ts shows the answer).
        setAppState({
          check: () => {
            asked = true;
            if (updatePending) return apply();
            setAppState({ update: 'checking' });
            void checkForUpdate(reg).then(async (result) => {
              if (updatePending) return; // it took over meanwhile
              setAppState({ update: result });
              if (result === 'updating' && (await settled(reg.installing ?? reg.waiting)) === 'active') return updatePending ? undefined : apply();
              asked = false;
              if (result === 'updating' && !updatePending) setAppState({ update: 'failed' });
            });
          },
        });
      })
      .catch(() => {
        /* no service worker (private mode, old WebView): the app still works online */
      });
  });
}

startInstallCard();
