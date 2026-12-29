import type { Client } from './client';
import { glyph } from './render';
import type { Strings } from './strings';
import type { Thread } from './store';

type Selection = NonNullable<Thread['model']>;
type CatalogEntry = Selection & { provider: string; capabilities: string[]; kind: 'model' | 'automatic' };
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};
const clean = (v: unknown, limit: number): string =>
  typeof v === 'string' && v.trim() && v.length <= limit ? v.trim() : '';

/** Only explicit and capability-labelled server entries can become choices. Legacy alias-only lists stay automatic. */
export function parseModels(body: unknown): CatalogEntry[] {
  const response = object(body);
  if (response.object !== 'list' || !Array.isArray(response.data)) return [];
  const result: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (const value of response.data) {
    const row = object(value);
    const id = clean(row.id, 256);
    if (!id || seen.has(id) || row.object !== 'model' || (row.kind !== 'model' && row.kind !== 'automatic')) continue;
    const capabilities = Array.isArray(row.capabilities) ? row.capabilities.filter((v): v is string => typeof v === 'string') : [];
    const label = clean(row.display_name, 120) || id;
    const provider = clean(row.provider, 80) || clean(row.owned_by, 80);
    seen.add(id);
    result.push({ id, label, provider, capabilities, kind: row.kind });
  }
  return result;
}

export async function chooseModel(opts: {
  client: Client;
  strings: () => Strings;
  selected: Selection | undefined;
  offline: boolean;
  choose(selection: Selection | undefined): void;
}): Promise<void> {
  const dialog = document.querySelector<HTMLDialogElement>('#model-dialog')!;
  if (dialog.open) return;
  const list = document.querySelector<HTMLElement>('#model-options')!;
  const status = document.querySelector<HTMLElement>('#model-status')!;
  const image = document.querySelector<HTMLElement>('#model-image-status')!;
  const close = document.querySelector<HTMLButtonElement>('#model-close')!;
  const controller = new AbortController();
  const s = opts.strings();
  const button = (label: string, selection?: Selection, provider = '') => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.setAttribute('aria-pressed', String(opts.selected?.id === selection?.id));
    const name = document.createElement('span');
    name.textContent = label;
    const tick = opts.selected?.id === selection?.id && glyph('check');
    if (tick) name.prepend(tick, ' ');
    b.append(name);
    if (provider) {
      const meta = document.createElement('span');
      meta.className = 'model-provider';
      meta.textContent = provider;
      b.append(meta);
    }
    b.onclick = () => {
      opts.choose(selection);
      dialog.close();
    };
    return b;
  };
  list.replaceChildren(button(s.modelAutomatic));
  status.textContent = opts.offline ? s.modelOffline : s.modelLoading;
  image.hidden = true;
  close.onclick = () => dialog.close();
  dialog.addEventListener('close', () => controller.abort(), { once: true });
  dialog.showModal();
  if (opts.offline) return;
  const result = await opts.client.models(controller.signal);
  if (controller.signal.aborted || !dialog.open) return;
  if (!result.ok) {
    status.textContent = s.modelUnavailable;
    return;
  }
  const catalog = parseModels(result.value);
  const available = catalog.filter((m) => m.kind === 'model' && m.capabilities.includes('chat'));
  for (const { id, label, provider } of available) list.append(button(label, { id, label }, provider));
  status.textContent = opts.selected && !available.some((m) => m.id === opts.selected?.id)
    ? s.modelGone
    : available.length ? '' : s.modelNoExplicit;
  // An image-capable model alone isn't an implementation of image generation. The app will expose the action
  // only after its separate request, output rendering and privacy/queue semantics have shipped end to end.
  image.textContent = s.modelImageUnavailable;
  image.hidden = false;
}
