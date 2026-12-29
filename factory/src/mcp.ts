/**
 * Official Shamwari MCP servers the factory may reach, and the OpenCode
 * `mcp` map built from them. Untrusted plugins stay off (`plugin: []` in
 * opencode.ts); only these remote servers are named.
 *
 * OpenCode 1.19.4 reads `ConfigMCPV1`: each entry is `{ type: "remote", url,
 * enabled?, oauth? }`. OAuth servers leave `oauth` unset so the binary can
 * auto-detect; the others set `oauth: false`. No credential is written here.
 *
 * Ground MCP is not listed: issue #438 allows it when it is live, and it is
 * not live yet.
 */

export interface OfficialMcp {
  /** OpenCode mcp key. */
  id: string;
  name: string;
  url: string;
  host: string;
  oauth: boolean;
}

export const OFFICIAL_MCP: readonly OfficialMcp[] = [
  { id: "kweli", name: "Mukoko Kweli", url: "https://kweli.mukoko.com/mcp", host: "kweli.mukoko.com", oauth: false },
  { id: "mukoko-news", name: "Mukoko News", url: "https://news.mukoko.com/mcp", host: "news.mukoko.com", oauth: false },
  { id: "mukoko-weather", name: "Mukoko Weather", url: "https://weather.mukoko.com/mcp", host: "weather.mukoko.com", oauth: false },
  { id: "mukoko-events", name: "Mukoko Events", url: "https://events.mukoko.com/mcp", host: "events.mukoko.com", oauth: true },
  { id: "mzizi", name: "Mzizi", url: "https://mcp.mzizi.dev/mcp", host: "mcp.mzizi.dev", oauth: false },
  { id: "shamwari-docs", name: "Shamwari Docs", url: "https://docs.shamwari.ai/mcp", host: "docs.shamwari.ai", oauth: false },
  { id: "shamwari-github", name: "Shamwari GitHub", url: "https://github.shamwari.ai/mcp", host: "github.shamwari.ai", oauth: true },
];

export const MCP_HOSTS: readonly string[] = OFFICIAL_MCP.map((s) => s.host);

export interface RemoteMcpConfig {
  type: "remote";
  url: string;
  enabled: true;
  oauth?: false;
}

/** The OpenCode 1.19.4 `mcp` object: one remote entry per official server. */
export function opencodeMcp(): Record<string, RemoteMcpConfig> {
  const out: Record<string, RemoteMcpConfig> = {};
  for (const s of OFFICIAL_MCP) {
    out[s.id] = s.oauth
      ? { type: "remote", url: s.url, enabled: true }
      : { type: "remote", url: s.url, enabled: true, oauth: false };
  }
  return out;
}

export function isOfficialMcpHost(host: string): boolean {
  return MCP_HOSTS.includes(host);
}
