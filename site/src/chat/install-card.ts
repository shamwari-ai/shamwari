import { setAppState } from './app-state';

/**
 * Keeping Shamwari on the phone. Android and desktop browsers offer an install through `beforeinstallprompt`; an iPhone has
 * no such event, so there the card names the taps (Share, Add to Home Screen, Add).
 *
 * The card is offered once, from the second visit: on a first visit nobody knows yet whether they want to keep the app.
 * "Later" or an install ends it for good. The Install page in Settings (pages.ts) keeps the button, or on an iPhone the taps, so a
 * no is never final for the person. Neither is shown inside the installed app.
 */
const KEY = 'shamwari.installCard';

interface InstallEvent extends Event {
  prompt(): Promise<void>;
}

/** Whether to offer the card on this visit, and what to remember for the next. Pure, so the rule is tested on its own. */
export function installOffer(saved: string | null): { show: boolean; next: string } {
  if (saved === 'answered') return { show: false, next: 'answered' };
  return { show: saved === 'visited', next: 'visited' };
}

/** An iPhone or iPad, including an iPad that calls itself a Mac. */
export const isAppleTouch = (ua: string, touchPoints: number): boolean => /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);

const card = () => document.getElementById('install-note');

export function hideInstallCard(): void {
  const el = card();
  if (el) el.dataset.state = 'closed';
}

function remember(value: string): void {
  try {
    localStorage.setItem(KEY, value);
  } catch {
    /* storage blocked: the card is then never offered (installOffer sees no first visit), and Settings still has its page */
  }
}

export function startInstallCard(): void {
  const el = card();
  const yes = document.querySelector<HTMLButtonElement>('#install-yes');
  if (!el || !yes || matchMedia('(display-mode: standalone)').matches) return;

  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    /* as above */
  }
  const { show, next } = installOffer(saved);
  remember(next);

  const updateShown = () => document.getElementById('update-note')?.dataset.state === 'open';
  const open = () => {
    el.dataset.state = 'open';
  };
  const answered = () => {
    hideInstallCard();
    remember('answered');
  };
  document.querySelector('#install-later')?.addEventListener('click', answered);

  if (isAppleTouch(navigator.userAgent, navigator.maxTouchPoints)) {
    document.getElementById('install-note-ios')!.hidden = false;
    yes.hidden = true;
    if (show && !updateShown()) open();
    return;
  }

  let offered: InstallEvent | null = null;
  // A dismissed browser dialog spends the event; the browser offers a fresh one later, and the button comes back with it.
  const install = () => {
    if (!offered) return;
    const event = offered;
    offered = null;
    setAppState({ install: null });
    answered();
    void event.prompt();
  };
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offered = e as InstallEvent;
    setAppState({ install });
    if (show && !updateShown()) open();
  });
  yes.addEventListener('click', install);
  addEventListener('appinstalled', () => {
    offered = null;
    setAppState({ install: null });
    answered();
  });
}
