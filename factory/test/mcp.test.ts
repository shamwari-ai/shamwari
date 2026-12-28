import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MCP_HOSTS, OFFICIAL_MCP, opencodeMcp } from "../src/mcp";
import { PLATFORM_SKILLS_PATH, PROJECT_SKILLS_PATHS, opencodeConfig } from "../src/opencode";

describe("official MCP registry", () => {
  it("lists the live servers named for Factory, with OAuth only where required", () => {
    expect(OFFICIAL_MCP.map((s) => s.url)).toEqual([
      "https://kweli.mukoko.com/mcp",
      "https://news.mukoko.com/mcp",
      "https://weather.mukoko.com/mcp",
      "https://events.mukoko.com/mcp",
      "https://mcp.mzizi.dev/mcp",
      "https://docs.shamwari.ai/mcp",
      "https://github.shamwari.ai/mcp",
    ]);
    expect(OFFICIAL_MCP.filter((s) => s.oauth).map((s) => s.id)).toEqual([
      "mukoko-events",
      "shamwari-github",
    ]);
    expect(MCP_HOSTS).toEqual(OFFICIAL_MCP.map((s) => s.host));
  });

  it("builds OpenCode 1.19.4 remote entries and never writes a credential", () => {
    const mcp = opencodeMcp();
    expect(mcp.kweli).toEqual({
      type: "remote",
      url: "https://kweli.mukoko.com/mcp",
      enabled: true,
      oauth: false,
    });
    expect(mcp["mukoko-events"]?.oauth).toBeUndefined();
    expect(JSON.stringify(mcp)).not.toMatch(/Bearer |clientSecret|apiKey/i);
  });
});

describe("platform and project skills", () => {
  it("points OpenCode at the image skills and the workspace skill folders", () => {
    const cfg = opencodeConfig("https://api.shamwari.ai");
    expect(cfg.skills.paths[0]).toBe(PLATFORM_SKILLS_PATH);
    expect(cfg.skills.paths.slice(1)).toEqual([...PROJECT_SKILLS_PATHS]);
  });

  it("ships a platform SKILL.md the image copies in", () => {
    const md = readFileSync(join(process.cwd(), "skills/shamwari-factory/SKILL.md"), "utf8");
    expect(md).toMatch(/^---\nname: shamwari-factory\n/);
    expect(md).toContain("Shamwari Factory");
  });
});
