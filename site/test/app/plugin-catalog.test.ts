import { describe, expect, it } from 'vitest';
import { OFFICIAL_PLUGINS, pluginPage } from '../../src/chat/plugin-catalog';

describe('official plugin catalog', () => {
  it('preinstalls the seven first-party servers with their public MCP URLs', () => {
    expect(OFFICIAL_PLUGINS.map((p) => p.id)).toEqual(['kweli', 'news', 'weather', 'events', 'mzizi', 'docs', 'github']);
    expect(OFFICIAL_PLUGINS.find((p) => p.id === 'kweli')?.url).toBe('https://kweli.mukoko.com/mcp');
    expect(OFFICIAL_PLUGINS.find((p) => p.id === 'events')?.auth).toBe('mukoko');
    expect(OFFICIAL_PLUGINS.find((p) => p.id === 'github')?.auth).toBe('mukoko');
    expect(OFFICIAL_PLUGINS.find((p) => p.id === 'mzizi')?.url).toBe('https://mcp.mzizi.dev/mcp');
  });

  it('links each server to an https page of its own, and keeps no switch state', async () => {
    for (const p of OFFICIAL_PLUGINS) expect(pluginPage(p)).toMatch(/^https:\/\/[a-z.]+$/);
    expect(pluginPage(OFFICIAL_PLUGINS.find((p) => p.id === 'kweli')!)).toBe('https://kweli.mukoko.com');
    expect(Object.keys(await import('../../src/chat/plugin-catalog')).sort()).toEqual(['OFFICIAL_PLUGINS', 'pluginPage']);
  });
});
