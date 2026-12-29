import type { initSkills, SkillsHost } from './skills-ui';
import { fillRows, type Words } from './rows';
import { partOf } from './task-item';

/**
 * Plugins: what a person can add to Shamwari. Skills are kept on this device (skills-ui.ts); the official servers are a fixed list
 * of our own (plugin-catalog.ts). Each is drawn on its own, so one that cannot be leaves the other working.
 */
let skills: ReturnType<typeof initSkills> | null = null;

export async function drawPlugins(item: string, host: SkillsHost, words: () => Words): Promise<void> {
  if (document.getElementById('skill-list') && item !== 'plugins' && item !== 'mcp') {
    void import('./plugin-catalog').catch(() => undefined); // the next tab, so opening it asks for nothing
    skills ??= (await import('./skills-ui')).initSkills(document, host, words);
    return skills.show(item);
  }
  const { OFFICIAL_PLUGINS, pluginPage } = await import('./plugin-catalog');
  const s = words();
  const list = (about: 'summary' | 'url') =>
    OFFICIAL_PLUGINS.map((p) => {
      // Mzizi's own row for a plugin. It shows no state and no button: chat does not call these servers yet.
      const row = partOf('plugin');
      row.dataset.plugin = p.id;
      const slot = (name: string) => row.querySelector<HTMLElement>(`[data-slot="plugin-${name}"]`)!;
      slot('name').textContent = p.name;
      slot('summary').textContent = p[about];
      slot('note').textContent = p.auth === 'mukoko' ? s.pluginSignIn : s.pluginPublic;
      for (const [name, value] of [['href', pluginPage(p)], ['target', '_blank'], ['rel', 'noopener noreferrer']] as const) slot('text').setAttribute(name, value);
      return row;
    });
  fillRows('plugin-list', list('summary'), s.pluginsEmpty);
  fillRows('mcp-list', list('url'), s.mcpEmpty);
}
