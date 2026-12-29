/**
 * Official MCP plugins the mobile chat can turn on. The URLs are the live
 * servers named for #438. Selection stays on this device: the gateway chat
 * endpoint does not take a plugins field today, so a toggle never leaves
 * the phone as a new request key.
 */

export interface OfficialPlugin {
  id: string;
  name: string;
  url: string;
  oauth: boolean;
}

export const OFFICIAL_PLUGINS: readonly OfficialPlugin[] = [
  { id: 'kweli', name: 'Mukoko Kweli', url: 'https://kweli.mukoko.com/mcp', oauth: false },
  { id: 'mukoko-news', name: 'Mukoko News', url: 'https://news.mukoko.com/mcp', oauth: false },
  { id: 'mukoko-weather', name: 'Mukoko Weather', url: 'https://weather.mukoko.com/mcp', oauth: false },
  { id: 'mukoko-events', name: 'Mukoko Events', url: 'https://events.mukoko.com/mcp', oauth: true },
  { id: 'mzizi', name: 'Mzizi', url: 'https://mcp.mzizi.dev/mcp', oauth: false },
  { id: 'shamwari-docs', name: 'Shamwari Docs', url: 'https://docs.shamwari.ai/mcp', oauth: false },
  { id: 'shamwari-github', name: 'Shamwari GitHub', url: 'https://github.shamwari.ai/mcp', oauth: true },
];

export function parsePluginIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    const known = new Set(OFFICIAL_PLUGINS.map((p) => p.id));
    return v.filter((id): id is string => typeof id === 'string' && known.has(id));
  } catch {
    return [];
  }
}

/** Turn one official plugin on or off. Unknown ids are ignored. */
export function togglePlugin(on: readonly string[], id: string): string[] {
  if (!OFFICIAL_PLUGINS.some((p) => p.id === id)) return [...on];
  return on.includes(id) ? on.filter((x) => x !== id) : [...on, id];
}
