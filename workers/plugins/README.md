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

## Putting it in front of people

This Worker is connected to nothing when it is first deployed, so deploying it changes nothing. In this order:

1. This Worker is live.
2. A second pull request gives the gateway a `PLUGINS` binding to it (with the `props` above), points
   `/v1/mcp` at it through the shared module call (`gateway/src/modules.ts`), and removes
   `gateway/src/mcp.ts`, the gateway's four MCP bindings and its `MCP_LIMITER`. The gateway cannot be deployed
   with a binding to a Worker that does not exist, which is why this is a second step.
3. With a credential, `GET https://api.shamwari.ai/v1/mcp` lists five servers, and a `tools/list` on `kweli`
   returns only read tools.

**To undo it:** revert the second pull request. This Worker keeps no state, so it can stay or go.

Until step 2, the list of servers is in two places: here and in `gateway/src/mcp.ts`. Change both.

A server we do not run (shamwari-ai/shamwari#493) does not belong in this Worker. It goes in a sub-worker,
`workers/plugins-external`, with its own token and never the person's Mukoko one.
