/**
 * Filter only the catalog rows already on this device. Typing never asks the
 * gateway, installs a plugin, or changes its enabled state.
 */
const normal = (text: string) => text.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();

export function pluginSearchText(...parts: (string | undefined)[]): string {
  return normal(parts.filter(Boolean).join(' '));
}

export function matchesPluginSearch(query: string, text: string): boolean {
  const words = normal(query);
  return !words || words.split(' ').every((word) => text.includes(word));
}

/** Scope the filter to this page, not Skills, MCP or private repository choices. */
export function refreshPluginFilter(noMatch: string): void {
  const field = document.getElementById('plugin-filter') as HTMLInputElement | null;
  const page = field?.closest<HTMLElement>('[data-page]');
  if (!field || !page) return; // an older cached page has no filter
  const query = field.value;
  let visible = 0;
  for (const row of page.querySelectorAll<HTMLElement>('[data-plugin-search]')) {
    row.hidden = !matchesPluginSearch(query, row.dataset.pluginSearch ?? '');
    if (!row.hidden) visible += 1;
  }
  const status = page.querySelector<HTMLElement>('#plugin-filter-status');
  if (status) status.textContent = query.trim() && !visible && !page.querySelector('#checked-list[aria-busy="true"], #added-list[aria-busy="true"]') ? noMatch : '';
}
