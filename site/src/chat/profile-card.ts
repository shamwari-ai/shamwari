/**
 * "Complete your profile": the first row of every page while a name or a username is missing from the person's Mukoko account.
 * The row is Mzizi's Notice, put on the page `hidden` only by a build with the switch on (features.ts); this file is fetched only then.
 *
 * The gateway says what is missing (`GET /v1/profile/missing` -> `{"missing": ["family_name", "username"]}`), and never what the
 * person did fill in. Nothing here can hold up the chat: signed out, offline, an error or an answer this file does not know all leave
 * the row hidden. It has no close button (Fawcee, 2026-12-29): it goes when nothing is missing.
 */
export interface ProfileCardHost {
  apiBase: string;
  /** Signed in with Mukoko and allowed to use the network. */
  canAsk(): boolean;
  renew(): Promise<string | null>;
  /** Makes a change that moves the page, and keeps the newest message in view if it was. */
  keepPlace(change: () => void): void;
}

const TIMEOUT_MS = 15_000;

// In the order the step asks for them. English everywhere until a fluent reader has written the Shona and Ndebele lines.
const WORDS: Record<string, string> = { given_name: 'first name', family_name: 'last name', username: 'username', birthdate: 'date of birth' };

/** The fields still to fill in, or null when this is not such an answer. One this file has no word for still counts. */
export function parseMissing(body: unknown): string[] | null {
  const list = body && typeof body === 'object' ? (body as { missing?: unknown }).missing : null;
  if (!Array.isArray(list)) return null;
  const known = Object.keys(WORDS);
  return [...known.filter((f) => list.includes(f)), ...list.filter((f): f is string => typeof f === 'string' && !known.includes(f))];
}

/** "Add your first name, last name and username." */
export function missingLine(fields: string[]): string {
  const words = fields.flatMap((f) => (Object.hasOwn(WORDS, f) ? [WORDS[f]!] : []));
  if (!words.length) return 'Add the details that are missing.';
  const last = words.pop();
  return `Add your ${words.length ? `${words.join(', ')} and ` : ''}${last}.`;
}

/** The step's address, with the page to come back to. */
export function stepUrl(step: string, page: { origin: string; pathname: string; hash: string }): string {
  const url = new URL(step);
  url.searchParams.set('return_to', page.origin + page.pathname + page.hash);
  return url.href;
}

async function ask(host: ProfileCardHost): Promise<string[] | null> {
  if (!host.canAsk()) return null;
  try {
    const key = await host.renew();
    if (!key) return null;
    const res = await fetch(`${host.apiBase.replace(/\/+$/, '')}/v1/profile/missing`, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return res.ok ? parseMissing(await res.json()) : null;
  } catch {
    return null;
  }
}

export function startProfileCard(card: HTMLElement, host: ProfileCardHost): void {
  const summary = card.querySelector<HTMLElement>('[data-slot="notice-summary"]');
  const link = card.querySelector<HTMLAnchorElement>('a[data-slot="notice-action"]');
  if (!summary || !link) return;
  const step = link.href;
  const aim = () => void (link.href = stepUrl(step, location));

  let latest = 0;
  const check = async () => {
    const mine = ++latest;
    const missing = await ask(host);
    if (mine !== latest) return;
    if (missing?.length) {
      summary.textContent = missingLine(missing);
      aim();
    }
    if (card.hidden === !missing?.length) return;
    host.keepPlace(() => void (card.hidden = !missing?.length));
  };
  // The page they are on when they press it, not the one the row first appeared on.
  link.addEventListener('pointerdown', aim);
  link.addEventListener('focus', aim);
  link.addEventListener('click', aim);
  // They may have filled it in elsewhere, or been offline.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
  addEventListener('online', () => void check());
  addEventListener('offline', () => void check());
  void check();
}
