import { startApp } from './app';
import { LANGUAGES } from './strings';
import { authModeOf } from './auth-mode';
import { isBusy, whenIdle } from './busy';
import { checkForUpdate, reloadOnTakeover, startUpdateChecks } from './update-reload';
import { applyTheme, savedTheme } from './theme';
import { startFonts } from './fonts';

// A theme chosen in the command menu, before anything is drawn.
applyTheme(savedTheme());

// The API origin is fixed at build time (PUBLIC_SHAMWARI_API). It is never read
// from the URL: a link that could repoint the app would send a person's key to
// someone else's server.
const apiBase = document.querySelector<HTMLMetaElement>('meta[name="shamwari-api"]')?.content;

// The language choice is a radio group: every language is in view at once, one tap each (no list to open).
const group = document.querySelector<HTMLElement>('#lang');
if (group) {
  for (const [code, { label }] of Object.entries(LANGUAGES)) {
    const row = document.createElement('label');
    row.className = 'radio-row';
    row.lang = code;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'lang';
    input.value = code;
    const text = document.createElement('span');
    text.textContent = label;
    row.append(input, text);
    group.append(row);
  }
}
// Mukoko unless the build asked for the developer-key screen by name (chat/auth-mode.ts).
const authMode = authModeOf(document.querySelector<HTMLMetaElement>('meta[name="shamwari-auth"]')?.content);
if (apiBase) {
  void startApp({ apiBase, authMode });
}
// The family's typefaces, after the page has painted in the device's own font.
if (document.readyState === 'complete') void startFonts();
else addEventListener('load', () => void startFonts(), { once: true });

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
  const offer = () => {
    updatePending = true;
    note.dispatchEvent(new CustomEvent('update-prompt:show', { detail: { version: offeredVersion, currentVersion: pageBuild } }));
    const title = note.querySelector<HTMLElement>('[data-slot="update-prompt-title"]');
    if (title) {
      title.dataset.i18n = 'updateReady';
      title.textContent = locale().updateReady;
      document.getElementById('update-announcement')!.textContent = title.textContent;
    }
    // The shared component's English body is replaced by the actual, language-neutral build IDs.
    const body = note.querySelector<HTMLElement>('[data-slot="update-prompt-body"]');
    if (body) {
      body.textContent = offeredVersion ? (pageBuild ? `${pageBuild} → ${offeredVersion}` : offeredVersion) : '';
      body.hidden = !offeredVersion;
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
      onReady: offer,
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
  // "Check for updates" in Settings: the answer is one of the status lines under it, in the page's language.
  const showUpdateStatus = (which: string) => {
    for (const el of document.querySelectorAll<HTMLElement>('[data-update-status]')) el.hidden = el.dataset.updateStatus !== which;
  };
  // The release this page is running ("v0.3.1 · 1a2b3c4d"), shown in Settings, so a person can tell which they have.
  const showCurrent = (worker: ServiceWorker | null | undefined) => {
    if (!worker) return;
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => {
      ch.port1.close();
      const running = String(e.data);
      const current = pageBuild || running;
      for (const el of document.querySelectorAll('[data-current-version]')) el.textContent = current;
      for (const el of document.querySelectorAll<HTMLElement>('[data-current-version-line]')) el.hidden = false;
      // A suspended PWA may miss controllerchange. Compare the actual HTML build with its controller.
      if (worker === navigator.serviceWorker.controller && pageBuild && fingerprint(pageBuild) !== fingerprint(running)) {
        offeredVersion = running;
        if (!updatePending) handleTakeover();
        if (!updatePending) offer(); // first claim of a stale document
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
          if (document.visibilityState === 'visible') showCurrent(navigator.serviceWorker.controller);
        });
        addEventListener('pageshow', () => showCurrent(navigator.serviceWorker.controller));
        startUpdateChecks(reg, { document, setInterval: (fn, ms) => setInterval(fn, ms) });
        const button = document.getElementById('check-update') as HTMLButtonElement | null;
        if (button) {
          button.hidden = false;
          button.addEventListener('click', () => {
            button.disabled = true;
            if (updatePending) {
              showUpdateStatus('updating');
              offer();
              button.disabled = false;
              return;
            }
            showUpdateStatus('checking');
            void checkForUpdate(reg).then((result) => {
              showUpdateStatus(updatePending ? 'updating' : result);
              button.disabled = false;
            });
          });
        }
      })
      .catch(() => {
        /* no service worker (private mode, old WebView): the app still works online */
      });
  });
}

// Android/Chrome offers install through this event; iOS has no equivalent, and
// people there use Share, then Add to Home Screen. The button sits in plain view
// (not inside Settings), is never shown to someone already running the installed
// app, and goes away only when the install really happens: a dismissed dialog
// spends the event, and the browser offers a fresh one later.
interface InstallEvent extends Event {
  prompt(): Promise<void>;
}
const installBtn = document.querySelector<HTMLButtonElement>('#install');
const standalone = matchMedia('(display-mode: standalone)').matches;
let offered: InstallEvent | null = null;
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  if (!installBtn || standalone) return;
  offered = e as InstallEvent;
  installBtn.hidden = false;
});
installBtn?.addEventListener('click', () => {
  if (!offered) return;
  const ev = offered;
  offered = null;
  installBtn.hidden = true; // until the browser offers again
  void ev.prompt();
});
addEventListener('appinstalled', () => {
  offered = null;
  if (installBtn) installBtn.hidden = true;
});
