# shamwari-plugins-external

Reads a plugin that somebody else wrote from its public GitHub repository, so that a person can see what is in it and
add its skills to Shamwari (shamwari-ai/shamwari#493). Our own plugins are in `workers/plugins`. It has no public
address, and only `shamwari-gateway` may call it.

**State:** nothing calls it yet. The gateway's half and the page come next.

## What it answers

One typed call, `read(reader, { repository, commit?, path? })`, which gives `{ status, body, retryAfter? }`.

- `repository` is `owner/name` or an address on github.com. `path` is the plugin's folder.
- With no `commit` it reads the repository as it is now and says which commit that was. The device keeps that commit, and
  asks with it from then on, so what a person looked at is what they go on using.
- `reader` is only something to count by. This Worker is never told a question or anything else about the person.

| Status | Body                                        | When                                                   |
| ------ | ------------------------------------------- | ------------------------------------------------------ |
| 200    | `{ plugin }` (`Plugin` in `src/types.ts`)   | It was read                                            |
| 400    | `invalid_request`                           | Not a repository, commit or folder                     |
| 404    | `repository_not_found`                      | Missing, private, or moved                             |
| 404    | `commit_not_kept`                           | That commit was never read here, or too long ago       |
| 409    | `choose_plugin` with `commit` and `choices` | It holds several plugins and none was named            |
| 413    | `repository_too_large`                      | Over 80 MB unpacked, or 20,000 entries                 |
| 422    | `not_a_plugin`                              | No plugin in it                                        |
| 429    | `rate_limited`                              | Over 10 reads a minute for one person, 60 for everyone |
| 503    | `unavailable`                               | GitHub did not answer in 12 seconds, or answered wrong |

A plugin is a folder with `plugin.json` (Agent Plugins), `.claude-plugin/plugin.json` (Claude Code), or
`skills/<name>/SKILL.md` (Agent Skills).

## What holds it safe

- **One host.** It calls `codeload.github.com` and nothing else, with no sign-in, and follows no redirect. A repository's
  name is only ever part of the path. Our GitHub app's allowance is not touched.
- **Nothing is run.** It keeps manifests, MCP settings and `SKILL.md` files as text. Scripts are never read. Commands,
  agents, hooks and MCP servers are counted, so the person can be told that Shamwari does not use them.
- **A commit is never fetched by its number.** GitHub answers for a commit made in anybody's fork under the first
  repository's own address, so a stranger's text would come back under a trusted name. Only what was the newest commit of
  that repository when it was read is ever answered.
- **The archive is not believed.** Sizes are checked as the bytes arrive, links are left out, and at most 1 MB of one
  repository is kept.
- **A skill is left out, and named, when it** hides characters (`hidden_text`), is over 14,000 characters (`too_long`),
  has a name the format does not allow (`bad_name`), or is past the 1 MB (`too_many`). `more` counts those past the
  thirtieth. HTML comments are not looked for, so a page must show a skill's text as it is, never as Markdown.
- **The text is a stranger's.** Whatever gives it to a model must say so, keep it apart from our own instructions, and
  never give it to a model that can call tools.

What was read is kept for 400 days in the KV namespace `READINGS`, under the repository and commit. It was public when it
was read, it does not say who read it, and it can be deleted at any time.

## Checking it

`npm test` and `npm run typecheck`. No key is needed.
