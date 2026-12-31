import type { initSkills } from './skills-ui';
import type { AddedHost } from './added-plugins';
import { fillRows, type Words } from './rows';
import { partOf } from './task-item';
import { drawMarketplaceGithubAccount } from './github-account-ui';
import { pluginSearchText, refreshPluginFilter } from './plugin-filter';

/**
 * Plugins: what a person can add to Shamwari. Skills are kept on this device (skills-ui.ts); the official servers are a fixed list
 * of our own (plugin-catalog.ts), and under them are the ones a person adds from GitHub (added-plugins.ts). Each is drawn on its own, so one that cannot be leaves the other working.
 */
let skills: ReturnType<typeof initSkills> | null = null;

export async function drawPlugins(item: string, host: AddedHost, words: () => Words): Promise<void> {
  if (document.getElementById('skill-list') && item !== 'plugins' && item !== 'mcp') {
    void import('./plugin-catalog').catch(() => undefined); // the next tab, so opening it asks for nothing
    skills ??= (await import('./skills-ui')).initSkills(document, host, words);
    return skills.show(item);
  }
  const { OFFICIAL_PLUGINS, pluginPage } = await import('./plugin-catalog');
  const s = words();
  const list = (about: 'summary' | 'url') =>
    OFFICIAL_PLUGINS.filter((p) => about !== 'url' || p.mcp !== false).map((p) => {
      // Mzizi's own row for a plugin. It shows no state and no button: chat does not call these servers yet.
      const row = partOf('plugin');
      row.dataset.plugin = p.id;
      if (about === 'summary') row.dataset.pluginSearch = pluginSearchText(p.name, p.summary, p.url);
      const slot = (name: string) => row.querySelector<HTMLElement>(`[data-slot="plugin-${name}"]`)!;
      slot('name').textContent = p.name;
      slot('summary').textContent = p[about];
      slot('note').textContent = s.pluginIncluded;
      for (const [name, value] of [['href', pluginPage(p)], ['target', '_blank'], ['rel', 'noopener noreferrer']] as const) slot('text').setAttribute(name, value);
      return row;
    });
  fillRows('plugin-list', list('summary'), s.pluginsEmpty);
  fillRows('mcp-list', list('url'), s.mcpEmpty);
  const filter = document.getElementById('plugin-filter');
  if (filter) filter.oninput = () => refreshPluginFilter(words().noMatch);
  refreshPluginFilter(s.noMatch);
  if (item === 'plugins' && location.hash === '#plugins/plugins') drawMarketplaceGithubAccount();
  if (item === 'plugins' && document.getElementById('plugin-form')) await (await import('./added-plugins')).drawAddedPlugins(host, words);
}
