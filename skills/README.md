# Shamwari skills

Canonical Agent Skills for Shamwari live here as `<name>/SKILL.md`, following
the [Agent Skills](https://agentskills.io) layout Cursor, Claude Code, and
OpenCode already load.

This directory is the source of truth for the publishable `@shamwari/skills`
package (`package.json` and `index.json`). Starter platform skills for the
chat UI are tracked separately in
[#435](https://github.com/shamwari-ai/shamwari/issues/435); add each new
skill folder here and list it in `index.json`.

Validate the plugin manifests, MCP URLs, and any `SKILL.md` files with:

```bash
node scripts/validate-plugin.mjs
```
