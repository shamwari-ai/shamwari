# Shamwari Plugins

The official MCP servers (Kweli, Mukoko News, Mukoko Events, Mzizi, Shamwari Docs), in a Worker of their own.
The gateway works out who is calling and passes each `/v1/mcp` request here over a service binding.

## Why it is apart

- **A plugin that fails stays a plugin problem.** A server that hangs or answers badly costs this Worker's
  time, not the chat's. When this Worker is down, the gateway answers `/v1/mcp` with a 503 and everything else
  carries on (`gateway/src/modules.ts`).
- **It is released alone.** Adding a server or a tool does not release the chat.
- **It holds nothing.** No key, no storage, and no public address. Its `fetch` answers 404 to everything: it is there only because Cloudflare refuses a Worker with no handler.

## What comes in, and what the gateway keeps

Two calls, both typed (`src/index.ts`):

- `list(caller)`: the catalog, with the tools this caller may use.
- `call(caller, envelope)`: one JSON-RPC call to one server. `envelope` is the caller's parsed body,
  `{ server, id, method, params }`.

`caller` is `{ id, signedIn, token? }`. The gateway fills it in after it has checked the sign-in or the key:
nothing here reads a header to decide who somebody is. `token` is the signed-in person's own Mukoko token and
nothing else, never an API key.

The gateway keeps three jobs: sign-in, the size limit on the request body, and the check that tool arguments
do not hold the person's own information (AGENTS.md rule 1). That check comes before the call, not in here.

Both calls answer `{ status, body, retryAfter? }`, plain data that the gateway turns into its HTTP answer.

## What holds it safe

- **Only the gateway may call.** A service binding to this Worker must carry the `props`
  `{ caller: "shamwari-gateway" }`. `props` are set in the calling Worker's configuration, so only somebody who
  can deploy to this Cloudflare account can choose them. Any other caller gets `caller_not_allowed`.
- **The servers and their tools are a fixed list in the code** (`src/plugins.ts`). A caller cannot name an
  address, and a tool that is not listed is refused, whoever asks. No tool that writes is listed. To add a
  server or a tool, change the list in a pull request.
- **The person's token goes only where it is needed:** to a sign-in-only server (Events), or with a tool
  offered only to signed-in people. A public tool is called with no identity. It is never stored or logged.
- **Only the tool name and its arguments are sent on.** At `initialize`, this Worker says what the client
  offers, not the caller.
- **A redirect is never followed.**
- **Each caller has 30 calls a minute**, counted by the Rate Limiting binding. If the counter fails or is
  missing, the call is refused.
- **An answer over 256 KB, or one that answers a different request, is dropped.** A server's `instructions`
  are removed. Tool descriptions and results are untrusted text: whatever gives them to a model must give
  them as data, never as instructions.

Shamwari GitHub (`shamwari-github-mcp`) is not listed, on purpose: its tools act with the GitHub App's own
access and do not check what the caller may see. It stays out until it checks the caller itself.

## Skills that come with a plugin

The Mzizi plugin is a server and seven skills (`mzizi-design`, `mzizi-roots`, `mzizi-architecture`, `mzizi-backend`,
`mzizi-language`, `mukoko-design`, `discoverability`). Everyone has them: nobody adds the plugin or turns a skill on.

- The gateway calls `guidance({ question, previous? })` for a question a cloud provider may see. It gets back at most
  one skill, the first whose words fit (`src/skills.ts`), and puts it after Shamwari's own prompt. A short follow-up
  is read with the question before it. Nothing about the person is sent, and a personal question is never sent.
- The text is copied into this Worker at a pinned version (`src/mzizi-skills.json`), with a SHA-256 for each skill
  that a test checks. It is never fetched while a question is being answered: a skill is guidance to a model, so it
  changes only in a pull request that a person reads.
- To take a newer Mzizi release: `node scripts/sync-mzizi-skills.mjs`, read the diff, open a pull request.
  `node scripts/sync-mzizi-skills.mjs --check` says whether Mzizi serves a newer version.
- The skills are large (7 to 62 KB). One travels with a question only when the question is about Mzizi, and at most
  10,000 characters of it: a larger skill is cut to its opening and the parts that share words with the question, in
  the skill's own order (`partsFor`). Sent whole, one Mzizi question cost a person about 17,000 tokens.
- They were written for an assistant with tools. Chat has none, and the gateway says so in front of the skill.

## Lookups for chat

The Mzizi plugin's server answers in chat too, with nothing to connect or sign in to.

- The gateway calls `lookup({ question, previous? })` for a question a cloud provider may see. When one of the
  Mzizi skills fits the question (`src/lookup.ts`), this Worker makes one `mzizi_search` call over the `MZIZI_MCP`
  service binding, with no sign-in and no key, and returns a few short passages with their links. The gateway lists
  them as sources for the answer to cite. For any other question no server is called.
- Chat has no tools, so no model chooses the call or its arguments. `mzizi_search` is the only tool used.
  `mzizi_execute` stays refused: it also runs operations that write.
- What the server says is data. Only named fields are read, each is cut to a length, a link is kept only on Mzizi's
  own sites, and the server's hints to its caller are dropped.
- It gives up after 1.2 s. A lookup is not counted against a person's 30 plugin calls a minute: chat's own limits
  count the question it belongs to.

## How it is connected

The gateway has a `PLUGINS` binding to this Worker, with the `props` above, and passes `/v1/mcp` on through
the shared module call (`gateway/src/modules.ts`, `gateway/src/mcp.ts`). The list of servers is here and
nowhere else.

To check it after a release: with a credential, `GET https://api.shamwari.ai/v1/mcp` lists five servers, and a
`tools/list` on `kweli` returns only read tools.

**To switch plugins off:** take the `PLUGINS` entry out of `gateway/wrangler.jsonc`. `/v1/mcp` then answers
503 and nothing else changes. This Worker keeps no state, so it can stay or go.

A server we do not run (shamwari-ai/shamwari#493) does not belong in this Worker. It goes in a sub-worker,
`workers/plugins-external`, with its own token and never the person's Mukoko one.
