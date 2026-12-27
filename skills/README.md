# Shamwari skills

Canonical Agent Skills for Shamwari live here as `<name>/SKILL.md`, following
the [Agent Skills](https://agentskills.io) layout Cursor, Claude Code, and
OpenCode already load.

This directory is the source of truth for the publishable `@shamwari/skills`
package (`package.json` and `index.json`). These starter skills are also loaded in the chat UI (#435); add each new
skill folder here and list it in `index.json`.

Validate the plugin manifests, MCP URLs, and any `SKILL.md` files with:

```bash
node scripts/validate-plugin.mjs
```

## Platform skills

Canonical [Agent Skills](https://agentskills.io) that Shamwari publishes in the
chat Skills tab. Each folder is named after the skill, and the file is always
`SKILL.md` (`site/src/chat/skill.ts` reads the same schema).

The chat loads these files as `PLATFORM_SKILLS` in `site/src/chat/skills.ts`.
They are platform scope, read-only in the tab, and sent with a question only
when the person turns them on (at most three skills on in one chat). A
personal-scope skill stays on the device and is never published here
(AGENTS.md, Rule 1).

The gateway also runs its personal-information rules over a skill's own words
(`gateway/src/skills.ts`). A published skill must not use those words, or every
question asked with it on would be treated as personal scope.

| Folder                                                               | What it is for                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [`zimbabwe-law-and-tax/`](./zimbabwe-law-and-tax/SKILL.md)           | Cite Zimbabwean law, tax and policy from the sources in the prompt |
| [`shona-ndebele-drafting/`](./shona-ndebele-drafting/SKILL.md)       | Draft and translate in Shona, Ndebele and Zimbabwean English       |
| [`shamwari-api-and-opencode/`](./shamwari-api-and-opencode/SKILL.md) | Call the Shamwari API and understand Factory / OpenCode setup      |
