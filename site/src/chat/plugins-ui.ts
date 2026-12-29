import type { initSkills, SkillsHost } from './skills-ui';
import { fillRows, rowOf, type Words } from './rows';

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
  const outside = (row: HTMLAnchorElement) => (row.setAttribute('target', '_blank'), row.setAttribute('rel', 'noopener noreferrer'), row);
  const list = (about: 'summary' | 'url') =>
    OFFICIAL_PLUGINS.map((p) => outside(rowOf('skill', { label: p.name, description: p[about], note: p.auth === 'mukoko' ? s.pluginSignIn : s.pluginPublic, href: pluginPage(p) })));
  fillRows('plugin-list', list('summary'), s.pluginsEmpty);
  fillRows('mcp-list', list('url'), s.mcpEmpty);
}
