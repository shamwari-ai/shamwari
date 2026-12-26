import { describe, expect, it } from 'vitest';
import { OFFICIAL_PLUGINS, claudeSnippet, cursorSnippet, opencodeSnippet, readEnabled, writeEnabled } from '../../src/chat/plugin-catalog';

describe('official plugin catalog', () => {
  it('preinstalls the seven first-party servers with their public MCP URLs', () => {
    expect(OFFICIAL_PLUGINS.map((p) => p.id)).toEqual(['kweli', 'news', 'weather', 'events', 'mzizi', 'docs', 'github']);
    expect(OFFICIAL_PLUGINS.find((p) => p.id === 'kweli')?.url).toBe('https://kweli.mukoko.com/mcp');
    expect(OFFICIAL_PLUGINS.find((p) => p.id === 'events')?.auth).toBe('mukoko');
    expect(OFFICIAL_PLUGINS.find((p) => p.id === 'github')?.auth).toBe('mukoko');
    expect(OFFICIAL_PLUGINS.find((p) => p.id === 'mzizi')?.url).toBe('https://mcp.mzizi.dev/mcp');
  });

  it('starts every plugin enabled and remembers a toggle on this device', () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    expect(readEnabled(storage).kweli).toBe(true);
    writeEnabled('news', false, storage);
    expect(readEnabled(storage).news).toBe(false);
    expect(readEnabled(storage).kweli).toBe(true);
  });

  it('writes copyable MCP configs for Cursor, Claude Code and OpenCode', () => {
    const p = OFFICIAL_PLUGINS[0]!;
    expect(JSON.parse(cursorSnippet(p))).toEqual({ mcpServers: { kweli: { url: p.url } } });
    expect(claudeSnippet(p)).toBe(`claude mcp add --transport http kweli ${p.url}`);
    expect(JSON.parse(opencodeSnippet(p))).toEqual({ mcp: { kweli: { type: 'remote', url: p.url } } });
  });
});
