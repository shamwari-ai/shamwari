import { describe, expect, it } from 'vitest';
import { OFFICIAL_PLUGINS, parsePluginIds, togglePlugin } from '../src/lib/plugins';

describe('official MCP plugins', () => {
  it('lists the live servers, with OAuth on Events and GitHub', () => {
    expect(OFFICIAL_PLUGINS.map((p) => p.url)).toEqual([
      'https://kweli.mukoko.com/mcp',
      'https://news.mukoko.com/mcp',
      'https://weather.mukoko.com/mcp',
      'https://events.mukoko.com/mcp',
      'https://mcp.mzizi.dev/mcp',
      'https://docs.shamwari.ai/mcp',
      'https://github.shamwari.ai/mcp',
    ]);
    expect(OFFICIAL_PLUGINS.filter((p) => p.oauth).map((p) => p.id)).toEqual(['mukoko-events', 'shamwari-github']);
  });

  it('toggles only known ids and survives a corrupt store', () => {
    expect(togglePlugin([], 'shamwari-docs')).toEqual(['shamwari-docs']);
    expect(togglePlugin(['shamwari-docs'], 'shamwari-docs')).toEqual([]);
    expect(togglePlugin([], 'not-a-plugin')).toEqual([]);
    expect(parsePluginIds('{"no":true}')).toEqual([]);
    expect(parsePluginIds(JSON.stringify(['shamwari-docs', 'nope']))).toEqual(['shamwari-docs']);
  });
});
