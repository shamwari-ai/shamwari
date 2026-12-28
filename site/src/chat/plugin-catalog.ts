/**
 * The official first-party servers listed on the Plugins and MCP pages (shamwari-ai/shamwari#436). Loaded by work.ts
 * the first time the Plugins section opens, so the chat's first load does not carry it. A list to read and nothing
 * more: chat does not call these servers yet, so there is no switch (a switch that changes nothing misleads).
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

/** Where a person can read about a server: its own site. Mzizi's MCP host has no page of its own. */
export function pluginPage(p: OfficialPlugin): string {
  return p.id === 'mzizi' ? 'https://mzizi.dev' : new URL(p.url).origin;
}
