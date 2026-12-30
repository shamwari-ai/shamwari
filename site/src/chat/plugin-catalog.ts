/**
 * The official first-party servers listed on the Plugins and MCP pages (shamwari-ai/shamwari#436). Loaded by plugins-ui.ts
 * the first time the Plugins section opens, so the chat's first load does not carry it. A list to read and nothing
 * more: chat does not call these servers yet, so there is no switch (a switch that changes nothing misleads).
 * They are ours and come with Shamwari: a person never connects or signs in to one. `auth` says only whether the
 * gateway passes the Shamwari sign-in on, which it does by itself.
 */

export type PluginAuth = 'public' | 'mukoko';

export interface OfficialPlugin {
  id: string;
  name: string;
  summary: string;
  url: string;
  auth: PluginAuth;
  /** Internal service integration; its public site is not an MCP endpoint. */
  mcp?: false;
}

export const OFFICIAL_PLUGINS: readonly OfficialPlugin[] = [
  { id: 'kweli', name: 'Mukoko Kweli', summary: 'Businesses, places and verification.', url: 'https://kweli.mukoko.com/mcp', auth: 'public' },
  { id: 'news', name: 'Mukoko News', summary: 'Pan-African news briefings and articles.', url: 'https://news.mukoko.com/mcp', auth: 'public' },
  { id: 'weather', name: 'Mukoko Weather', summary: 'Forecasts and current weather when live data is available.', url: 'https://weather.mukoko.com', auth: 'public', mcp: false },
  { id: 'events', name: 'Mukoko Events', summary: 'Events discovery.', url: 'https://events.mukoko.com/mcp', auth: 'mukoko' },
  { id: 'mzizi', name: 'Mzizi', summary: 'The Mzizi design system. Its skills answer in chat.', url: 'https://mcp.mzizi.dev/mcp', auth: 'public' },
  { id: 'docs', name: 'Shamwari Docs', summary: 'Search the Shamwari documentation.', url: 'https://docs.shamwari.ai/mcp', auth: 'public' },
];

/** Where a person can read about a server: its own site. Mzizi's MCP host has no page of its own. */
export function pluginPage(p: OfficialPlugin): string {
  return p.id === 'mzizi' ? 'https://mzizi.dev' : new URL(p.url).origin;
}
