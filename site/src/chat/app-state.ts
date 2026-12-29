/** What the page knows about its own version and installing it (main.ts sets it), for whichever page shows it (pages.ts). */
export interface AppState {
  /** The release this page is running, once the service worker has said. */
  version: string | null;
  update: 'checking' | 'latest' | 'updating' | 'waiting' | 'failed' | null;
  /** Look for a new version. null: there is no service worker, so nothing to update. */
  check: (() => void) | null;
  /** Put the app on the home screen. null: the browser has not offered it. */
  install: (() => void) | null;
}

export const appState: AppState = { version: null, update: null, check: null, install: null };
const changed = new Set<() => void>();
export const onAppState = (fn: () => void): void => void changed.add(fn);
export function setAppState(next: Partial<AppState>): void {
  Object.assign(appState, next);
  changed.forEach((fn) => fn());
}
