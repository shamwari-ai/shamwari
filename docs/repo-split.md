# Which parts get their own repository

> **Current direction (30 December 2026):** [Product direction](./product-positioning.md)
> supersedes geographic and law-first positioning in this dated record.
> Zimbabwe is the first country, not the product boundary. Deployment,
> corpus, commercial and architecture states below are historical unless
> independently verified.

Agreed 2026-12-29. This replaces the plan of 2026-08-27, which would have moved
the gateway, the site and the old Python Core into repositories of their own.
The older text is in this file's history.

Two different splits are easy to confuse:

- **A Worker of its own** keeps a failure in one part from reaching the others,
  and lets that part be released alone. Folders under `workers/` already do
  this, from inside this repository. See [`workers/README.md`](../workers/README.md).
- **A repository of its own** gives a part its own issues, pull requests and
  checks. It adds no protection against failure, and a change that touches two
  parts then needs two pull requests. So a part moves only when it has stopped
  changing together with the gateway.

## What moves, and in what order

One at a time, each when its daily changes have settled.

| Order | Repository                | Holds                                               | Starts when                                                           |
| ----- | ------------------------- | --------------------------------------------------- | --------------------------------------------------------------------- |
| 1     | `shamwari-ai/marketplace` | The checked list of plugins, skills and MCP servers | Now. It is to be public, because people propose additions to it.      |
| 2     | `shamwari-ai/plugins`     | `workers/plugins`, `workers/plugins-external`       | Done 2026-12-29.                                                      |
| 3     | `shamwari-ai/projects`    | `workers/projects`                                  | Private GitHub repositories work as project context.                  |
| 4     | `shamwari-ai/artifacts`   | The artifacts Worker                                | Its first server job is built. It starts there, with nothing to move. |
| 5     | `shamwari-ai/tasks`       | The tasks Worker, with the board                    | Its first server job is built. It starts there, with nothing to move. |

## What stays here

- **The pages** (`site/`, `mobile/`), including the pages for projects, tasks,
  artifacts and plugins. They share one design, one first load with a fixed size
  limit, and one release.
- **The gateway** (`gateway/`): sign-in, the scope gate, limits and the answer
  itself.
- **Core, live facts and saved chats** (`workers/core`, `workers/live`,
  `workers/chats`). They change together with the gateway.
- `docs/`, `AGENTS.md` and the two rules, which govern every repository.

`shamwari-web`, `shamwari-gateway` and `shamwari-core` exist from the older plan.
Nothing more moves into them.

## How a part moves

1. **Write down the calls that cross.** Only typed calls over a service binding
   may cross, never an import. Put them in a small contract with a test, and run
   that test in both repositories. Without it, each side's tests pass while the
   two disagree.
2. **Copy the folder with its history**, using `git filter-repo` on a separate clone, and set up
   the same checks in the new repository.
3. **Point the Worker's build at the new repository.** The Worker keeps its
   name, so the gateway's binding does not change. A build trigger cannot be
   pointed at another repository: make a new one and remove the old one. Release once from there and
   check it.
4. **Delete the old folder, its CI job and its Dependabot entry in the same
   week.** Two copies that can both be edited will drift apart.

To undo a move before step 4, point the build back at this repository.

## What must not break

- **The scope gate stays in two places on purpose.** The gateway checks first,
  and Core checks again before a record is saved. Do not move either into a
  shared package: that would turn two checks into one.
- **A part never becomes something the chat waits for.** The gateway limits how
  long it waits and answers without the part. That stays true wherever the
  part's code is.
- **A part is live before the gateway release that binds to it.**
- **`licenseClass` and training consent are defined here**, and the other
  repositories link to that text instead of repeating it.
- **`db/` does not move on its own.** The record of what was applied stays next
  to the code that depends on it.
