/**
 * Official first-party plugins preinstalled in the chat drawer (shamwari-ai/shamwari#436).
 * Loaded with plugins.ts the first time the Plugins section opens, so the chat's first load does not carry it.
 *
 * Enable/disable is kept on this device. Copyable MCP snippets are for Cursor, Claude Code and OpenCode;
 * they point at the public HTTPS URL, which is what those clients use.
 */

export type PluginAuth = 'public' | 'mukoko';

export interface OfficialPlugin {
  id: string;
  name: string;
  summary: string;
  url: string;
  auth: PluginAuth;
}

export const OFFICIAL_PLUGINS: readonly OfficialPlugin[] = [
  { id: 'kweli', name: 'Kweli', summary: 'Businesses, places and verification.', url: 'https://kweli.mukoko.com/mcp', auth: 'public' },
  { id: 'news', name: 'Mukoko News', summary: 'Pan-African news briefings and articles.', url: 'https://news.mukoko.com/mcp', auth: 'public' },
  { id: 'weather', name: 'Mukoko Weather', summary: 'Weather intelligence for Zimbabwe.', url: 'https://weather.mukoko.com/mcp', auth: 'public' },
  { id: 'events', name: 'Mukoko Events', summary: 'Events discovery. Needs Mukoko sign-in.', url: 'https://events.mukoko.com/mcp', auth: 'mukoko' },
  { id: 'mzizi', name: 'Mzizi', summary: 'Design-system search. Fundi needs sign-in.', url: 'https://mcp.mzizi.dev/mcp', auth: 'public' },
  { id: 'docs', name: 'Shamwari Docs', summary: 'Search the Shamwari documentation.', url: 'https://docs.shamwari.ai/mcp', auth: 'public' },
  { id: 'github', name: 'Shamwari GitHub', summary: 'GitHub reviews and issues. Needs Mukoko sign-in.', url: 'https://github.shamwari.ai/mcp', auth: 'mukoko' },
];

export const PLUGIN_STORE_KEY = 'shamwari.plugins';

/** All official plugins start enabled. A stored `false` turns one off. */
export function readEnabled(storage: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): Record<string, boolean> {
  const on: Record<string, boolean> = {};
  for (const p of OFFICIAL_PLUGINS) on[p.id] = true;
  if (!storage) return on;
  try {
    const raw = storage.getItem(PLUGIN_STORE_KEY);
    if (!raw) return on;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const p of OFFICIAL_PLUGINS) if (parsed[p.id] === false) on[p.id] = false;
  } catch {
    /* blocked or corrupt: keep the defaults */
  }
  return on;
}

export function writeEnabled(id: string, enabled: boolean, storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): Record<string, boolean> {
  const next = readEnabled(storage);
  if (id in next) next[id] = enabled;
  try {
    storage?.setItem(PLUGIN_STORE_KEY, JSON.stringify(next));
  } catch {
    /* not fatal */
  }
  return next;
}

export function cursorSnippet(p: OfficialPlugin): string {
  return JSON.stringify({ mcpServers: { [p.id]: { url: p.url } } }, null, 2);
}

export function claudeSnippet(p: OfficialPlugin): string {
  return `claude mcp add --transport http ${p.id} ${p.url}`;
}

export function opencodeSnippet(p: OfficialPlugin): string {
  return JSON.stringify({ mcp: { [p.id]: { type: 'remote', url: p.url } } }, null, 2);
}
