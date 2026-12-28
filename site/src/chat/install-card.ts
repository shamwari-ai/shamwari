/**
 * Keeping Shamwari on the phone. Android and desktop browsers offer an install through `beforeinstallprompt`; an iPhone has
 * no such event, so there the card names the taps (Share, Add to Home Screen, Add).
 *
 * The card is offered once, from the second visit: on a first visit nobody knows yet whether they want to keep the app.
 * "Later" or an install ends it for good. The button in Settings stays, for as long as an install is possible, so a no is
 * never final for the person. Neither is shown inside the installed app.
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
    /* storage blocked: the card is then never offered (installOffer sees no first visit), and Settings still has the button */
  }
}

export function startInstallCard(): void {
  const el = card();
  const button = document.querySelector<HTMLButtonElement>('#install');
  const yes = document.querySelector<HTMLButtonElement>('#install-yes');
  if (!el || !button || !yes || matchMedia('(display-mode: standalone)').matches) return;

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
    button.hidden = false;
    button.addEventListener('click', () => {
      document.querySelector<HTMLDialogElement>('#settings-dialog')?.close();
      open();
    });
    if (show && !updateShown()) open();
    return;
  }

  let offered: InstallEvent | null = null;
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offered = e as InstallEvent;
    button.hidden = false;
    if (show && !updateShown()) open();
  });
  // A dismissed browser dialog spends the event; the browser offers a fresh one later, and the button comes back with it.
  const install = () => {
    if (!offered) return;
    const event = offered;
    offered = null;
    button.hidden = true;
    answered();
    void event.prompt();
  };
  button.addEventListener('click', install);
  yes.addEventListener('click', install);
  addEventListener('appinstalled', () => {
    offered = null;
    button.hidden = true;
    answered();
  });
}
