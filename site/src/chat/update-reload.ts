/**
 * Updates are forced: the service worker of a new release takes over the moment it is installed (sw.js calls
 * skipWaiting and claims every page), and the page then reloads ONCE to run the new files. An app
 * that was opened a moment ago and not touched yet just moves to the new release; later than that it asks. Three guards:
 *
 *  - the first install claiming a page that had no worker is not an update, and does not reload;
 *  - never mid-send or mid-draft: the reload waits for `whenIdle` (chat/busy.ts). Messages live in IndexedDB, so
 *    nothing stored is lost either way, offline mode included;
 *  - never a loop: the time of the last update reload is kept in sessionStorage, and a second takeover within
 *    RELOAD_GUARD_MS of it waits out the rest of that window before reloading (a worker that kept replacing itself
 *    would otherwise reload as fast as it could; this way it is at most once a minute, and a real hotfix that follows
 *    straight after a release still reaches the page).
 */
export const RELOAD_GUARD_MS = 60_000;
export const RELOAD_KEY = 'shamwari.updateReload';

export interface ReloadDeps {
  reload: () => void;
  now: () => number;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  whenIdle: (fn: () => void) => void;
  setTimeout: (fn: () => void, ms: number) => void;
  /** Called once a new release has taken over: the page shows "a new version is available" and offers it now. */
  onReady?: () => void;
  /**
   * While the page is in view the reload waits for the person (their "Update now", or the page going to the
   * background), so nothing they are looking at changes under them. Without these two the reload is automatic.
   */
  visible?: () => boolean;
  onHidden?: (fn: () => void) => void;
  /** The app was opened a moment ago and the person has not touched it yet: a new release applies at once, with nothing to press. */
  opening?: () => boolean;
}

/** Returns the handler for the service worker container's `controllerchange`. */
export function reloadOnTakeover(hadController: boolean, deps: ReloadDeps): () => void {
  let scheduled = false;
  // A page opened with no worker is claimed by the first install (one controllerchange, nothing to replace); from then
  // on it has a worker, so every later takeover is an update.
  let had = hadController;
  return () => {
    if (!had) {
      had = true;
      return;
    }
    if (scheduled) return;
    let last = 0;
    try {
      last = Number(deps.storage.getItem(RELOAD_KEY)) || 0;
    } catch {
      /* storage blocked: the once-per-page flag below still holds */
    }
    scheduled = true;
    const wait = Math.min(RELOAD_GUARD_MS, RELOAD_GUARD_MS - (deps.now() - last)); // a clock set back never waits longer than the guard
    const go = () =>
      deps.whenIdle(() => {
        try {
          deps.storage.setItem(RELOAD_KEY, String(deps.now()));
        } catch {
          /* as above */
        }
        deps.reload();
      });
    const start = () => {
      if (wait > 0) deps.setTimeout(go, wait);
      else go();
    };
    if (wait <= 0 && deps.opening?.()) return start();
    deps.onReady?.();
    if (deps.visible?.() && deps.onHidden) deps.onHidden(start);
    else start();
  };
}

/** Every two minutes in the foreground: sw.js is a few KB, fetched no-cache, so a check is cheap and a release reaches an open tab soon. */
export const UPDATE_CHECK_EVERY_MS = 2 * 60 * 1000;

export type UpdateCheck = 'latest' | 'updating' | 'failed';

/**
 * The person asked "is there a newer version?". `latest`: the browser fetched sw.js and nothing changed. `updating`: a
 * newer worker is installing or waiting; it takes over by itself (sw.js skipWaiting) and the page reloads. `failed`:
 * offline, or the check could not reach the server.
 */
export async function checkForUpdate(reg: Pick<ServiceWorkerRegistration, 'update' | 'installing' | 'waiting'>): Promise<UpdateCheck> {
  try {
    await reg.update();
  } catch {
    return 'failed';
  }
  return reg.installing || reg.waiting ? 'updating' : 'latest';
}

/**
 * How a new worker's installation ended. A worker whose files could not all be fetched is thrown away by the browser without a
 * word, so whoever told the person "updating" has to watch for it and say so.
 */
export function settled(worker: Pick<ServiceWorker, 'state' | 'addEventListener' | 'removeEventListener'> | null): Promise<'active' | 'failed'> {
  return new Promise((done) => {
    const look = () => {
      if (worker && worker.state !== 'activated' && worker.state !== 'redundant') return;
      worker?.removeEventListener('statechange', look);
      done(worker?.state === 'redundant' ? 'failed' : 'active');
    };
    worker?.addEventListener('statechange', look);
    look();
  });
}

/**
 * Ask for a newer worker now, whenever the tab comes back to the front, and every two minutes while visible. The browser fetches sw.js
 * itself (served no-cache, and registered with updateViaCache: 'none'), so a check is never answered from a stale copy.
 */
export function startUpdateChecks(
  reg: { update: () => Promise<unknown> },
  env: { document: Pick<Document, 'addEventListener' | 'visibilityState'>; setInterval: (fn: () => void, ms: number) => unknown },
): void {
  const check = () => {
    void reg.update().catch(() => {
      /* offline, or signed out (the gated shell cannot be fetched): the worker in charge keeps serving */
    });
  };
  check();
  env.document.addEventListener('visibilitychange', () => {
    if (env.document.visibilityState === 'visible') check();
  });
  env.setInterval(() => {
    if (env.document.visibilityState === 'visible') check();
  }, UPDATE_CHECK_EVERY_MS);
}
