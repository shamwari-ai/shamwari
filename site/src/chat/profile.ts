import look from '@bundu/ui/styles/pattern/mzizi-profile.css?inline';
import { cleanName, MINERAL_HEXAGONS, profileInitials } from '@bundu/ui/app/identity';

/**
 * The profile card at the top of Settings: Mzizi's own (N13 identity), the same one every Mukoko app shows. This only
 * puts the signed-in person's values into it. It is loaded with Settings, so none of it is part of the first load.
 *
 * The name and email come from the session Worker (GET /auth/me) and are kept in the page only, never in storage. When
 * they cannot be read (offline, an older Worker) the card stays "Your profile": it never shows somebody else's name.
 */
let asked = 0;

const cardOf = () => document.querySelector<HTMLElement>('#settings-dialog [data-slot="mzizi-profile-card"]');

// The shared look travels in this file: a stylesheet imported the plain way is linked from the page and joins the first load.
const sheet = new CSSStyleSheet();
sheet.replaceSync(look);
document.adoptedStyleSheets.push(sheet);

// The band's hexagons, left out of the page (SettingsProfile.astro).
const band = cardOf()?.querySelector('svg[data-slot="profile-band"]');
for (const { points, tone } of MINERAL_HEXAGONS) {
  const hexagon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  hexagon.setAttribute('points', points);
  hexagon.setAttribute('data-mineral', tone);
  band?.append(hexagon);
}
cardOf()?.removeAttribute('hidden');

function draw(card: HTMLElement, name: string, email: string, unknown: string): void {
  const shown = name || email;
  const heading = card.querySelector<HTMLElement>('h1')!;
  // While no person is known the heading is a translated label; a name is never translated.
  if (shown) delete heading.dataset.i18n;
  else heading.dataset.i18n = 'yourProfile';
  heading.textContent = shown || unknown;

  const photo = card.querySelector<HTMLElement>('[data-slot="profile-photo"]')!;
  photo.querySelector('span')?.remove();
  const icon = photo.querySelector('svg');
  if (icon) icon.style.display = shown ? 'none' : '';
  if (shown) {
    const initials = document.createElement('span');
    initials.setAttribute('aria-hidden', 'true');
    initials.textContent = profileInitials(shown);
    photo.append(initials);
  }

  card.querySelector('[data-slot="profile-card-note"]')?.remove();
  if (email && email !== shown) {
    const note = document.createElement('p');
    note.dataset.slot = 'profile-card-note';
    note.textContent = email;
    card.querySelector('[data-slot="profile-card-text"]')!.append(note);
  }
}

/** Nobody is known: after a sign-out, or when another person's chats are opened. An answer still on its way is dropped. */
export function clearProfile(unknown: string): void {
  asked += 1;
  const card = cardOf();
  if (card) draw(card, '', '', unknown);
}

export async function showProfile(unknown: string): Promise<void> {
  const card = cardOf();
  if (!card) return; // a developer-key build has no person to show
  const mine = ++asked;
  try {
    const res = await fetch('/auth/me', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const body = (await res.json()) as { name?: unknown; email?: unknown } | null;
    if (mine !== asked) return;
    const text = (v: unknown) => (typeof v === 'string' ? cleanName(v) : '');
    draw(card, text(body?.name), text(body?.email), unknown);
  } catch {
    /* offline: what the card already shows stays */
  }
}
