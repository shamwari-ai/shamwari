import { h } from './render';
import type { PageStrings } from './page-strings';
import type { Strings } from './strings';

/**
 * What every list of things a person has made is built from: Mzizi's own row, copied from the `work-rows` template
 * (app-src/pages/chat/pages), the card that holds rows, and the one way a part says that it could not be opened. Projects, Tasks,
 * Artifacts, Plugins, Search and the panel each stand on this and not on each other.
 */
export type Words = Strings & PageStrings;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
export const wordsIn = (field: HTMLInputElement) => field.value.trim().toLocaleLowerCase();
export const has = (query: string, ...texts: (string | undefined)[]) => !query || texts.join(' ').toLocaleLowerCase().includes(query);

export interface RowWords {
  label: string;
  description?: string;
  note?: string;
  href: string;
  /** What a tap does, when the thing has no address of its own (a chat, a saved answer). */
  open?: () => void;
}
/** One of Mzizi's parts, copied from the template. */
export const copyOf = <T extends HTMLElement>(name: string): T =>
  document.importNode($<HTMLTemplateElement>('work-rows').content.querySelector(`[data-row="${name}"] > *`)!, true) as T;
type RowKind = 'project' | 'chat' | 'artifact' | 'skill' | 'file' | 'source';
/** One row: Mzizi's, copied. */
export function rowOf(kind: RowKind, w: RowWords): HTMLAnchorElement {
  const row = copyOf<HTMLAnchorElement>(kind);
  row.setAttribute('href', w.href);
  for (const part of ['label', 'description', 'note'] as const) {
    const el = row.querySelector(`[data-slot="settings-row-${part}"]`)!;
    if (w[part]) el.textContent = w[part];
    else el.remove();
  }
  if (w.open) {
    const open = w.open;
    row.addEventListener('click', (e) => {
      e.preventDefault();
      open();
    });
  }
  return row;
}
/** Fill a card with rows, or with the line that says why it is empty. A page whose only list is empty says so with a picture: `icon`. */
export const fillRows = (id: string, rows: HTMLElement[], empty: string, icon?: IconName): void =>
  $(id).replaceChildren(...(rows.length ? rows : [icon ? nothingYet(empty, icon) : h('p', { class: 'page-empty' }, empty)]));
type IconName = RowKind | 'done';
function nothingYet(text: string, icon: IconName): HTMLElement {
  const el = copyOf('empty');
  el.querySelector('svg')!.replaceWith(copyOf(icon).querySelector('svg')!);
  el.querySelector('[data-slot="empty-state-title"]')!.textContent = text;
  return el;
}

export const chatCount = (n: number, s: Words) => (n === 1 ? s.oneChat : s.manyChats.replace('{n}', String(n)));

/** Read several kinds of thing, each on its own: one that cannot be read is an empty list, and its name is in `failed`. */
export async function readEach<T extends Record<string, Promise<unknown[]>>>(reads: T): Promise<{ [K in keyof T]: Awaited<T[K]> } & { failed: (keyof T)[] }> {
  const names = Object.keys(reads) as (keyof T)[];
  const got = await Promise.allSettled(names.map((n) => reads[n]!));
  const lists = Object.fromEntries(names.map((n, i) => [n, got[i]!.status === 'fulfilled' ? (got[i] as PromiseFulfilledResult<unknown[]>).value : []]));
  return { ...lists, failed: names.filter((_, i) => got[i]!.status === 'rejected') } as never;
}

const failure = (again: () => Promise<void>): HTMLElement => {
  const box = copyOf('part-failed');
  box.classList.add('part-failed');
  const button = box.querySelector('button')!;
  button.addEventListener('click', async () => {
    const root = box.closest<HTMLElement>('[data-panel], #side-panel');
    button.disabled = true;
    await again();
    button.disabled = false;
    // It is gone, or a new one stands in its place: carry on from there, not from the top of the app.
    if (!box.isConnected) (root?.querySelector<HTMLElement>('[data-page]:not([hidden]) .part-failed button') ?? root?.querySelector<HTMLElement>('h1, #panel-title'))?.focus({ preventScroll: true });
  });
  return box;
};
/** Cards say in the markup what they hold (`data-of`). Those whose things could not be read say so, and the rest stay as they are. */
export function showFailed(root: ParentNode, failed: readonly PropertyKey[], again: () => Promise<void>): void {
  for (const card of root.querySelectorAll<HTMLElement>('[data-of]')) {
    if (!failed.includes(card.dataset.of!)) continue;
    card.replaceChildren(failure(again));
    card.closest<HTMLElement>('[data-slot="mzizi-settings-group"]')!.hidden = false;
  }
}
/** A page that cannot be drawn at all says so in place of what is on it (pages.css). Null: it can. */
export function pageFailed(page: HTMLElement, again: (() => Promise<void>) | null): void {
  page.querySelector(':scope > .part-failed')?.remove();
  if (again) page.append(failure(again));
}
