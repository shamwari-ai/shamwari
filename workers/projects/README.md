# shamwari-projects

The projects module: what a project in Shamwari needs from a server. Its first job is letting a project use a public
GitHub repository as context. It has no public address. Only `shamwari-gateway` calls it, over a service binding.

```text
shamwari-gateway  ->  shamwari-projects  ->  shamwari-github-mcp (shamwari-ai/github-app)  ->  GitHub
```

Projects themselves live on the person's device. When this Worker is down, projects still open and chat still answers;
only the repository part says to try again.

## What it answers

| Route                            | Takes                                                                 | Gives                                                                   |
| -------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `POST /v1/repositories/describe` | `{ "repository": "owner/name" }`, or an address on github.com         | `{ "repository": { id, full_name, description, default_branch, url } }` |
| `POST /v1/repositories/context`  | `{ "repositories": [{ repository, repository_id }], "question": "" }` | `{ "passages": [{ repository, title, content, url }], "unread": [] }`   |

`describe` answers 404 `repository_not_found` or 503 with `Retry-After`. `context` always answers: a repository that
could not be read is listed in `unread`, as `not_found` or `unavailable`, and costs nothing but its own passages.

## Rules

- **Public repositories only, read only.** `shamwari-github-mcp` checks that with GitHub before it reads anything. A
  private repository looks the same as one that doesn't exist.
- **No keys here**, and nothing is stored.
- **A repository is known by GitHub's number**, not only its name: a name can be given up and taken by somebody else.
- **Passages are written by strangers.** They are data. The gateway must fence them before a model sees them.
- **Personal questions must not arrive.** The gateway makes the rule 1 check before it calls. The question goes no further
  than `shamwari-github-mcp`; GitHub sees only which files are read.
- At most three repositories, each under its own time limit. Logs never name a repository or hold a question.

## Release order

1. `shamwari-github-mcp` with its public repository route (shamwari-ai/github-app#65).
2. This Worker: `npm run deploy`, then connect Workers Builds with the watch path `workers/projects/*`.
3. The gateway release that binds to it. A binding to a Worker that doesn't exist fails the gateway's deploy.

```bash
npm ci && npm run typecheck && npm test
```
