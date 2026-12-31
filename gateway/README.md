# Shamwari Cloud — edge gateway

TypeScript on Cloudflare Workers. Routing, caching, AI Gateway, scope gate.
Holds no database credentials and never talks to MongoDB.

## Why TypeScript and not Rust

A gateway is I/O-bound: HTTP routing, header rewriting, `fetch`. No CPU-bound
work. workers-rs compiles to WASM, costing bundle size and cold-start time,
and the bindings this depends on — AI Gateway, Queues, KV — are
TypeScript-first. Rust earns its place in the `deno_core` sandbox host and in
queue consumers doing real computation. Not here.

## The scope rule

| Layer       | Content                  | May reach Cloud? |
| ----------- | ------------------------ | ---------------- |
| `personal`  | the user's own pod data  | **No**           |
| `community` | anonymised platform data | Yes              |
| `platform`  | base Mukoko knowledge    | Yes              |

**The system decides the scope, never the user** (#81). The request body's
`scope` is not read, with one exception: an explicit `"scope": "personal"`.
Any other value (`community`, `platform`, garbage, absent) is ignored, and the
effective scope is the narrowest cloud-safe scope the key's grants hold:
`platform`, else `community`. `src/scope.ts` `resolveScope` is the one place that
decides, and it does so from the question plus the caller's grants. There is no
scope control in any client. A WorkOS person can only ever be granted `community`
and `platform` (`FIXED_GRANT`); `personal` is never grantable to a person for Cloud.

An explicit personal-scope request to a Cloud endpoint returns **409
`scope_requires_local_inference`**, whatever `MIND_AVAILABLE` says. It is not
silently downgraded.

**A question that looks like it needs the person's own information** ("my
payslip", "I earn…", Shona `-ngu`, Ndebele `-mi`; `src/personal.ts`, a short list
of deterministic rules, no model, leaning towards yes) is treated as personal
scope (owner decision, shamwari#291): it is sent to no hosted model, the
Cloudflare-hosted embedding included, and the answer is the cited Ground passage
with nothing generated (the extractive rung; no conversation is stored). If Ground
cannot be reached the reply is a retryable 503, never a model answer. The answer
says so. Every chat and retrieval
response carries, in `shamwari`:

```json
{
  "answered_without_own_information": true,
  "notice": {
    "code": "answered_without_your_own_information",
    "message": "Answered without your own information, from public sources only. It looks personal, so it was not sent to an AI model."
  }
}
```

`answered_without_own_information` is always present; `notice` is `null` when
there is nothing to say. A client renders `notice.message` as one line. The
compact envelope carries `notice` (a string) only when true, and SMS/USSD replies
append a short plain-ASCII version inside the character limit. This is never a
silent downgrade, never a retry that hides it, and never a personal-scope call to
a provider (the Mind endpoint never carries the notice: the device holds the information; and a conversation flagged this way is never `trainingEligible`): the scope on the wire stays `platform` or `community`. The rules are an
**honesty control, not the privacy control**: a miss costs the notice on one
answer and cannot send personal content anywhere, because Cloud holds none and
`providerScope` (below) stops anything personal at the call.

Enforced in `src/scope.ts` (fast fail) and again in Core's `resolve_scope`
(authoritative). Two checks, because one is a single bug away from a leak. The
decision is passed to everything that touches a provider: `ground()` and `infer()`
take it, and `providerScope` is called at the embedding, at `viaGateway` and at
`viaWorkersAI`, so a personal scope or a Mind destination that reaches one stops
there. The gateway sends Core `granted_scopes` and its own `needs_own_information`;
Core decides again, answers with the scope it was asked for and its own
`needs_own_information`, and the notice shows if either says yes. Core answering
for a different scope than the one asked, or with a chunk carrying one, is not used.
Tests that count provider calls: `test/scope-decision.test.ts`.

**Agent Skills** (`src/skills.ts`; the Lite chat's Skills tab, `docs/chat-app.md`). Two
optional fields on `/v1/chat/completions`, read nowhere else:

- `"own_information": true` says the request carries the person's own information (a
  personal-scope skill is on). It is handled exactly as a question the rules above flag:
  personal scope, no edge embedding, no completion, the cited passage, and Core is told.
  It can only add that flag (`false` does not clear a flagged question), and it does not
  change an explicit `"scope": "personal"`, which is still the 409. Not a boolean: 400.
- `"skills": [{ "name", "description", "instructions" }]`, at most 3 (name up to 64
  characters, description up to 1024, instructions up to 12,000): platform-scope skills,
  added after the constant system prompt and the Ground context, never in place of
  them. A personal-scope skill is never sent. The personal rules also run over each
  skill's own words; one that looks personal makes the request personal scope. Malformed
  or over a limit: 400 `invalid_skills`.

## Setup

```
wrangler kv namespace create AUTH_CACHE     # paste id into wrangler.jsonc
wrangler queues create shamwari-sink
wrangler queues create shamwari-sink-dlq

wrangler secret put SHAMWARI_CORE_TOKEN     # shared with Core

npm run dev
```

`CF_ACCOUNT_ID`, `CF_GATEWAY_ID` and `CF_ROUTE_NAME` are plain vars in
`wrangler.jsonc` (an id and a name authorise nothing). There is no provider
key: inference runs on Workers AI and is billed through Cloudflare.

The AI Gateway authentication token is `NYUCHI_AI_GATEWAY_TOKEN` (a stopgap since 2026-11-12: the stored `SHAMWARI_AI_TOKEN` is rejected by the AI Gateway; see `wrangler.jsonc`) in the account's
Secrets Store, bound to the Worker as `CF_AIG_TOKEN` in `wrangler.jsonc`. It is
read at request time with `env.CF_AIG_TOKEN.get()`; there is no `wrangler secret
put` for it.

Shamwari Core must be reachable at `CORE_URL` first.

## Tier routing

`routing-policy.json` holds the tuning surface of the heuristic: the default
tier, the public model aliases, the escalation thresholds, and the hard-task
keyword list bucketed by language. Edit it and redeploy to retune routing
without touching TypeScript.

What is deliberately _not_ in it: tier identity, provider slugs, direct
provider URLs, API key bindings, and `licenseClass`. Those are
provenance-bearing and stay in `src/router.ts`, because Core rejects
restricted rows from the Mind training path on the strength of what that file
stamps. Model ids stay in the `ECONOMY_MODEL` and `STANDARD_MODEL` wrangler
vars, which are already the no-code-edit place to change a model.

`validatePolicy` runs at module load and refuses a policy that parses but
means something different — an unknown tier name, a threshold of zero, an
uppercase keyword the lowercased match could never fire on. The Worker fails
to serve rather than silently routing everything to one tier. `npm test`
validates the shipped file, so that failure lands in CI rather than in
production.

The keyword buckets are `en`, `sn` and `nd`. Each list is the hard-task words
that escalate a turn. The Ndebele list is a draft pending native-speaker
review, like the other Ndebele rules.

### What a person has used: `GET /v1/usage`

`GET /v1/usage` returns a signed-in person's plan, what they have used in the
seven-hour, weekly and monthly windows, and when each starts again. Amounts are
in `usage-limits.json`. See [docs/usage-limits.md](../docs/usage-limits.md).

### What a profile still lacks: `GET /v1/profile/missing`

For the chat app's "Complete your profile" row. `{"missing": ["family_name", "username"]}`: names of fields, never what
is in them, and an empty list when nothing is missing. The Servers API decides who gets an answer; for everybody else
this is a 404, and the app shows nothing. See [docs/chat-app.md](../docs/chat-app.md).

### Saved chats: `/v1/conversations`

A signed-in person's own chats, kept by the private Worker `shamwari-chats`. Off unless `SAVED_CHATS` says otherwise, and
then it answers 404. The rules and how to turn it on: `docs/saved-chats.md`.

### Listing the models: `GET /v1/models`

`GET /v1/models` returns the ids a caller may put in `model`, in OpenAI's list
shape (`{"object": "list", "data": [{"id", "object": "model", "owned_by"}]}`),
so OpenAI-compatible clients can discover them. It needs the same
`Authorization: Bearer` credential as the chat endpoint and answers a bad key
or an auth outage the same way (401, 403, 503), but it is not metered or
quota-checked. The chat app's origin may read it (`src/cors.ts`).

Rows with `"kind": "model"` are the models a person may choose by name, with a
`display_name`, a `provider` and `capabilities` (`CHAT_MODELS` in
`src/router.ts`). One of them answers by itself or not at all: it is called
directly, not through the dynamic route, and the last step tries the same model
again. That also means the route's own spend limit does not see it; a person's
plan limits do. A Workers AI id that is not offered is a 400
`model_not_available`. The response names what answered in `shamwari.model_name`.

The other rows are aliases. That part of the list is derived in `src/models.ts`, not written down: the aliases in
`model_aliases` whose tier has a model configured in `targets()` and is
`open_weight`. Premium is never listed, even if an alias for it is added
(`test/models.test.ts`). `created` is left out because an alias has no creation
date to report. Asking for a model id that is not an alias is not an error: the
heuristic above picks the tier, as before.

## Metrics and AI Gateway logs

`METRICS` writes one Analytics Engine point per request: route, model, tier,
status, cache, scope, Ground hit/miss, latency, TTFB and token counts. Prompt
and answer text never enter a point (`src/metrics.ts`, `docs/analytics-engine.md`).
A missing binding is a no-op.

Every AI Gateway call sends `cf-aig-collect-log: true` and
`cf-aig-collect-log-payload: false`, so metadata logs are kept and payloads
are not stored.

## Public docs AI Search

When `AI_SEARCH` is `on` and a docs instance is bound, `ground()` retrieves
public Shamwari/Bundu doc chunks with `search()` only (`src/ai-search.ts`,
`docs/ai-search.md`). Ground remains the legal citation source. The binding
is optional; default is off.

### Plugins: `GET` and `POST /v1/mcp`

`GET /v1/mcp` lists the official MCP servers (Kweli, Mukoko News, Events,
Mzizi, Shamwari Docs). `POST /v1/mcp` makes one JSON-RPC call
(`{ server, id, method, params }`). Both need the same Bearer credential as
chat. The chat path does not call this yet, and a browser cannot (it is not on
the CORS list): today it serves API callers only.

The plugins are a module with a Worker of its own, `shamwari-plugins`,
and a repository of its own, [shamwari-ai/plugins](https://github.com/shamwari-ai/plugins)
(its README has the rules that hold it safe). The
gateway reaches it over the `PLUGINS` service binding, with typed calls and no
key. Every call, an example answer and the limits both sides count on are in
`test/contract/plugins.json`, and that repository tests its side against the same
file: change the Worker there first, then this one. What the gateway keeps
(`src/mcp.ts`, `test/mcp.test.ts`):

- **Who is calling.** The gateway checks the sign-in or the key and passes the
  caller as an argument. A signed-in person's own token goes with it; an API
  key never does.
- **The size of the request:** 32 KB, counted as it is read.
- **Rule 1.** Parameters that look like the person's own information are
  refused here, before anything is sent.
- **What happens when plugins are down.** If the plugins Worker is missing,
  throws or takes over 10 seconds, `/v1/mcp` answers 503 with
  `module_unavailable` and nothing else is affected. When one MCP server is
  down, the answer names that server instead.

### Skills that come with a built-in plugin

A question that fits a skill of a built-in plugin (Mzizi's seven today) gets that skill after the constant prompt,
without the person turning anything on (`src/plugin-skills.ts`). The plugins Worker holds the text and picks the
skill; the gateway sends it the last question and the one before it, only after the personal-scope branch has
returned, and waits 400 ms at most. Without the `PLUGINS` binding, or when that Worker fails, the question is
answered without the skill. See the README of `workers/plugins` in shamwari-ai/plugins.

The same question also gets what the plugin's server says about it, as sources to cite (`src/plugin-lookup.ts`,
called from `ground()` under the gate that our own sites and live services use). The plugins Worker makes the one
read-only search; the gateway waits 1.5 s at most and goes on without it when there is no answer.

### Plugins a person adds from GitHub

`POST /v1/plugins/read` with `{ "repository": "owner/name" }`, and `"path"` when the repository holds several plugins,
shows what is in a plugin before a person adds it: its skills word for word, what was left out, and what Shamwari does
not use. `GET /v1/plugins/checked` lists the plugins on [Shamwari's marketplace](https://github.com/shamwari-ai/marketplace),
each with the commit we checked; sent as `"commit"` it shows that very version. Being checked changes what the page says, and
nothing below. A chat request may then carry `added_skills: [{ repository, commit, path, name }]`. They count with `skills`,
at most three together. Both are for signed-in people; an API key gets 403. The reading is done by
`workers/plugins-external` in shamwari-ai/plugins, over the `PLUGINS_EXTERNAL` binding.

What holds it safe (`src/added-skills.ts`, `test/added-skills.test.ts`):

- A request says where a skill is, never what it says. The text comes from what the Worker kept of that commit, so it
  is the text the person was shown, and it is public.
- Nothing is loaded for a question about the person themselves, by our rules or by Core's (rule 1).
- The text is a stranger's. Every line is quoted, after all our own instructions, with a note on what it may not do,
  and it is refused on a request that can call tools or that names a private repository.
- An answer written with one is never training material, is not stored as a conversation, and AI Gateway is told to
  keep no copy of it. A request with an `Idempotency-Key` still has its answer kept for ten minutes, for that person only,
  so that a retry gets the same one.
- An answer names the skills it was written with (`shamwari.added_skills.used`) and those it was not, and why (`unread`,
  with `gone`, `unavailable` or `own_information`). A summary and a compact answer take none.
- When the Worker fails or takes over 1.5 seconds, the question is answered without the skill.

### A project's GitHub repositories

`POST /v1/projects/repositories` with `{ "repository": "owner/name" }` checks one
before a project keeps it and answers with its number, name and description. A
chat request may then carry `repositories: [{ repository, repository_id }]`, at
most three, and the answer can draw on them. Both are for signed-in people; an
API key gets 403. The reading is done by the Projects module
(`workers/projects`).

A repository with `"account": true` (or the older `"private": true`) is read with the asking person's own GitHub account.
The account marker applies to public and private repositories selected from GitHub; `private` records visibility, not authorization. They manage that account with
`POST /v1/projects/github/<status|start|finish|repositories|remove>` (what each gives: `workers/projects/README.md`).
The person is always the one in the checked sign-in; a request cannot name another. Linking is off until
`shamwari-github-mcp` is set up for it, and `status` then answers `available: false`.

What holds it safe (`src/repositories.ts`, `test/repositories.test.ts`):

- Nothing is read when the question is about the person themselves, by our rules or
  by Core's (rule 1). The question's words never go to GitHub, but which files are
  read would hint at it.
- A repository's text is written by other people. Every line of it is quoted in
  the prompt, the model is told not to follow it, and it is refused on a request
  that can call tools. It is never given word for word as a fallback answer.
- An answer that used a repository is never training material, is not stored as a
  conversation, and AI Gateway is told to keep no copy of it.
- An account-marked repository (or an older private-marked one) is not read when Core could not be asked whether the
  question is about the person. Its question excludes externally authored skills and tools.
- Each person has 6 repository reads a minute (`REPOSITORY_LIMITER`), and everybody
  together 9 (`REPOSITORY_TOTAL_LIMITER`). With no counter nothing is read, and
  the chat still answers.
- `shamwari.repositories.unread` names what could not be read and why, so the
  app never passes an answer off as having used it.

## AI Gateway dynamic route

`dynamic-route.json` specifies the target route for AI Gateway's Dynamic
Routing; `dynamic-route-phase1.json` is the subset that needs no guesswork.
It validates against Cloudflare's own `POST /routes` schema, and its graph
is checked by `test/dynamic-route.test.ts` — one start, one end, no dangling
`elementId`, every element reachable, and no restricted provider anywhere.

```
start → budget_month (cost cap)
          success  → tier_check
          fallback → economy_glm
        tier_check (metadata.tier == "standard")
          true  → standard_glm → fallback → economy_glm
          false → economy_glm  → fallback → workers_ai → done
```

The feature is in Beta.

**The dashboard has no JSON import.** The Create dialog takes only a name
and a template, and the Editor is a visual canvas. So `dynamic-route.json`
is the _specification_ — the record of what the route should be, guarded by
the tests — and the route itself is built by hand from the table below.
Keep the two in step: if you change the route in the dashboard, change the
JSON to match, or the next person reads a file that lies.

### Paste it into the editor's JSON view

The route Editor has a JSON view, and it takes the bare `elements` array —
not the `{name, elements}` wrapper the API wants. Creating a route from
scratch seeds it with a skeleton whose conventions are worth matching:
`START` and `END` in caps, `outputs: {}` on the end node, and a blank model
node at `provider: ""`, `timeout: 0`, `retries: 0`.

Do it in two passes, because two fields have no published shape:

**Pass 1 — `dynamic-route-phase1.json`.** Paste that array. Every node is
on `workersai`, the only provider slug these model families have natively,
so it needs no custom provider and no API key:

| Node          | Model                 | Why                                                                                                                               |
| ------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `economy`     | `@cf/zai-org/glm-5.3` | was GLM-5.3-Flash until Cloudflare retired it on 2026-11-20; GLM-5.3 until a cheaper model is cleared                             |
| `standard`    | `@cf/zai-org/glm-5.3` | GLM-5.3 flagship; both tiers are natively on Workers AI, unlike Kimi K3 before it                                                 |
| `last_resort` | `@cf/zai-org/glm-5.3` | same weights as `economy`, Cloudflare-hosted — deliberately redundant, matches `WORKERS_AI_FALLBACK_MODEL` in `src/provenance.ts` |

Save and deploy; it is a working route.

It is also behaviourally identical to the full route today. `tier_check`
would take its `false` branch on every request until `src/gateway.ts` sends
`tier` as custom metadata, and `false` goes to economy — so pass 1 gives up
nothing real, it just defers the spend cap.

`docs/workers-ai-models.md` has the verified list if a newer GLM point
release is worth swapping in.

**Pass 2 — the two unknown nodes.** Add `tier_check` (Conditional) and
`budget_month` (Budget Limit) in the visual editor, wire them per
`dynamic-route.json`, and point START at `budget_month`. Then re-open the
JSON view and copy what the dashboard wrote for `properties.conditions` and
`rate.key` into `dynamic-route.json`. That is the moment the spec stops
being a guess.

**Pass 3 is not needed.** `dynamic-route.json` runs every node on
`workers-ai`: both GLM tiers are natively on Workers AI and billed through
Cloudflare, so there is no custom `zai` provider and no gateway-side key to
manage (owner decision, 2026-10-21, tracked on #53). There is also no direct
third-party step any more: the Worker calls the route, and falls back to the
Workers AI binding.

### One command, if you have an API token

The dashboard has no JSON import, but the REST API does accept the payload
— despite the docs page saying Dynamic Routing is not on the REST API, it is
in Cloudflare's OpenAPI schema. This creates the route, finds its version
and deploys it, which is the step that is easy to miss by hand:

```bash
export CF_ACCOUNT_ID=... CF_API_TOKEN=...   # token needs AI Gateway edit
./scripts/create-dynamic-route.sh
```

It checks `success` in the response body rather than the status code,
because Cloudflare returns 200 with `success: false` for domain errors, and
it prints the read-back command for the two undocumented fields. Build by
hand only if you would rather not mint a token.

### Build it by hand

Create the route: name it `shamwari` (so calls read
`model: "dynamic/shamwari"`) and choose **Start from scratch**.

Do _not_ choose "Start from example", despite the RECOMMENDED badge — it
wires a `gpt-4o` OpenAI node, which is rule 2 broken before the route
serves a single request. See the open-weight section below.

The name is fixed in the UI. `PATCH /routes/{id}` takes a `name`, so a
misnamed route is still recoverable.

Then add six nodes. Add them in this order so each one's target already
exists when you wire its output:

| #   | Node           | Type         | Settings                                                              | Wire outputs to                                  |
| --- | -------------- | ------------ | --------------------------------------------------------------------- | ------------------------------------------------ |
| 1   | `done`         | End          | —                                                                     | —                                                |
| 2   | `workers_ai`   | Model        | Workers AI · `@cf/zai-org/glm-5.3` · timeout 5000 · retries 0         | success → `done`, fallback → `done`              |
| 3   | `economy_glm`  | Model        | Workers AI · `@cf/zai-org/glm-5.3` · timeout 7000 · retries 0         | success → `done`, fallback → `workers_ai`        |
| 4   | `standard_glm` | Model        | Workers AI · `@cf/zai-org/glm-5.3` · timeout 10000 · retries 0        | success → `done`, fallback → `economy_glm`       |
| 5   | `tier_check`   | Conditional  | `metadata.tier` equals `standard`                                     | true → `standard_glm`, false → `economy_glm`     |
| 6   | `budget_month` | Budget Limit | cost · key `metadata.ownerEntityId` · limit 50 · window 2592000 (30d) | success → `tier_check`, fallback → `economy_glm` |

Finally point **Start** at `budget_month`, then **Save** the version and
**Deploy** it — saving alone does not make it live.

Node names are for your own legibility; the editor may not let you set the
ids. What matters is the shape of the graph.

Two settings the UI will phrase its own way. The conditional's field/
operator/value builder is the one part of `dynamic-route.json` that was a
guess — the JSON shape is unpublished upstream
([cloudflare-docs#27334](https://github.com/cloudflare/cloudflare-docs/issues/27334))
— so build it in the UI and treat the UI as correct. Same for the budget
key: whether it accepts a metadata path at all is undocumented, so if
`metadata.ownerEntityId` is not offered, use whatever per-key option it
gives you and note it here.

Worth doing once the route exists, so the file stops being a guess:

```bash
ACC=$CF_ACCOUNT_ID; GW=shamwari
API=https://api.cloudflare.com/client/v4/accounts/$ACC/ai-gateway/gateways/$GW
curl -sS "$API/routes" -H "Authorization: Bearer $CF_API_TOKEN" | jq .
```

That returns the route exactly as the dashboard stored it. Copy the real
`conditions` and `key` shapes into `dynamic-route.json` and the spec becomes
accurate rather than approximate.

Then call it with `model: "dynamic/shamwari"` on `/compat/chat/completions`.

### It is step 1 of two

`src/gateway.ts` degrades AI Gateway route → Workers AI binding. A dynamic
route lives _inside_ AI Gateway, so if the Gateway is down the route is down
with it; the binding is called directly, with no Gateway in the path. Keep
the second step in `gateway.ts`. The route makes step 1 smarter; it does not
make the binding redundant.

### Every node must stay open-weight — this is rule 2

The Worker stamps `licenseClass` from the tier it _intended_ to call, in
`targets()`. A route's fallback chain can serve the response from a
different provider than the one the Worker picked, and the Worker will not
know. Every node here is open-weight (GLM-5.3, GLM-5.3-Flash, Workers AI), so
every path through the graph is `open_weight` and the stamp stays true
whichever node answers.

Add a Claude or GPT node and that stops holding: the Worker would stamp
`open_weight` on restricted output, and Core would accept it into the Mind
training path. If premium is ever routed here, the Worker must first read
the `cf-aig-provider` and `cf-aig-model` response headers, which name the
provider that actually served the request, and stamp from those instead of
from `target`.

### Two fields to confirm in the editor

`properties.conditions` on the conditional is typed `unknown` in
Cloudflare's OpenAPI schema and in their SDKs — the shape is not published
anywhere ([cloudflare-docs#27334](https://github.com/cloudflare/cloudflare-docs/issues/27334)).
The value here is modelled on the `user_plan == "paid"` example in the docs
and is the one part of this file that is a guess. Same for what `rate.key`
accepts: the field is typed `string`, but whether it resolves a metadata
path is not documented.

Fastest way to settle both: build one conditional and one budget node in the
visual editor, then read back what the dashboard wrote —

```bash
curl -sS "$API/routes/$ROUTE" -H "Authorization: Bearer $CF_API_TOKEN" | jq .
```

and copy its exact shape into this file.

### Metadata the Worker must send

The route branches on `metadata.tier`, and the budget node keys on
`metadata.ownerEntityId`. Neither is sent today — `src/gateway.ts` posts
`model`, `messages`, `temperature` and `max_tokens` only. Wire them through
AI Gateway custom metadata before pointing traffic at the route, or
`tier_check` will always take the `false` branch and every request will go
to economy.

## System prompt wording

The AI Gateway route runs a prompt guard (P1: BLOCK). It rejected our system prompt with a 424 when the prompt opened "You are Shamwari..." or told the model that a figure "must be verified". `ground.ts` states the persona as a fact about the conversation instead, and `test/prompt-wording.test.ts` keeps both phrasings out. Reword before you add a persona line or a verify-this instruction, and check a live request through the route.

The route's models are reasoning models, so both model calls send `reasoning_effort: "low"`. Without it a normal question can spend the whole token limit thinking and return no text.

## Timeouts, retries, and payload bounds

The chat client gives up at 45 s. The Worker therefore bounds every upstream wait:

- AI Gateway `fetch` uses `AbortSignal.timeout` (`GATEWAY_TIMEOUT_MS`, 24 s). A hung gateway degrades to the Workers AI binding instead of stalling past the client.
- Streaming uses the same bound only to open the stream (headers and the first content token). Once tokens are flowing the abort is released, so a long SSE answer is not cut off. Non-streaming JSON keeps the signal for the whole body read.
- Workers AI `env.AI.run` has no abort signal, so the Worker stops waiting after `WORKERS_AI_TIMEOUT_MS` (10 s) and falls through to extractive Ground.
- `dynamic-route.json` node timeouts are 10 s / 7 s / 5 s with **retries 0**. The previous 30 s×2 + 20 s×2 + 15 s chain could run 115 s. The live dashboard route must be updated to match this file.

Conversation history is windowed in `src/limits.ts` before the scope gate: at most 24 messages and 24 000 characters, oldest turns dropped first, system messages and the latest user turn kept. A latest user turn longer than 8 000 characters is `413 message_too_large`. Embedding input is capped at 2 000 characters; Core still receives the windowed question for lexical search.

## Verify before deploy

- Provider slugs in `src/router.ts` against the current AI Gateway provider list
- A spend limit set in the AI Gateway dashboard — cheapest insurance available
- Exact-match caching enabled
- The GLM-5.3 LICENSE file, read directly
  (<https://huggingface.co/zai-org/GLM-5.3/raw/main/LICENSE>)

## Degradation

AI Gateway route → Workers AI binding. Both are Cloudflare, so Cloudflare is
the dependency; the second step only takes the AI Gateway out of the path.
`inference_path` in every response tells you which was used — watch it,
because step 2 rots silently if never exercised.

A third rung sits beneath both: **extractive**. Ground's cited passage is
returned with no generation, either because the caller sent
`"mode": "extractive"` or because every inference path failed and Ground had a
hit (`shamwari.degraded: true`). It makes no inference call, cannot invent a
citation, and is metered as a usage event only: no conversation row is
written, because it has no teacher model to stamp a `licenseClass` from and the
quoted chunks carry their own `mind_eligible` terms. The scope gate runs
first, so personal scope is still a 409. It does not judge relevance: Ground
returns the nearest passage whether or not it answers the question, so the
citation reads "Closest source", and `shamwari.truncated` says when a passage
was cut. If Core cannot be reached, `mode: "extractive"` returns 503
`ground_unavailable` rather than claiming the corpus has nothing. A model
reply with no text counts as a failure at both inference steps, so the next
rung engages. See `docs/tiered-access-design.md`.

## Reach

How the caller reaches Shamwari, sent as `"reach": "r0" | "r1" | "r2"` on
`/v1/chat/completions` (r0 SMS/USSD, r1 chat app, r2 Lite PWA; see
`docs/tiered-access-design.md`). An unknown value is a 400 `invalid_reach`, and
a request with no reach behaves exactly as before. For the model tier and the
generation length, reach is a **ceiling, never a floor**, set in
`routing-policy.json`:

- `max_tier` clamps the routed model tier down (r0 cannot reach `standard`).
  `premium` is never a reach ceiling: the policy validator rejects it, so a
  channel alone cannot choose a model with different terms and cost. The tier
  it was routed to before the clamp is recorded as `routedTier`.
- `max_output_tokens` caps generation. It can only lower the 2048 default (the
  validator rejects more), and `finish_reason: "length"` and
  `shamwari.truncated` say when the cap cut an answer off.
- `extractive_max_chars` is different: it is the **length budget of that
  channel** for an extractive answer, not a ceiling over a default (a request
  with no reach keeps the 450-character default, so r1 and r2 may return
  more). On r0 the text is also plain: typographic quotes, dashes and the
  ellipsis become ASCII, because one such character forces an SMS into UCS-2.

The response carries `shamwari.reach` and `shamwari.reach_clamped`, and the
usage event and conversation record the reach, so per-tier cost can be read
from `usageEvents`. Reach changes nothing about scope: r0 to r2 all hand text to
a provider, so personal scope is still a 409 on every one of them. The clamped
tier's `licenseClass` still comes from `router.ts`, never from the policy file.

## Streaming

`"stream": true` on `/v1/chat/completions` returns `Content-Type: text/event-stream`.
Chunks are OpenAI `chat.completion.chunk` objects as `data: {...}\n\n`, and the
stream ends with `data: [DONE]\n\n`. The last chunk carries `usage` and the
same `shamwari` object as the JSON body. Tokens are forwarded from AI Gateway
(or the Workers AI fallback) as they arrive. Omitting `stream`, or sending
`false`, is the JSON body this endpoint has always returned. Errors before any
token is produced stay JSON (401, 409, 429, 503). `/v1/responses` with
`"stream": true` uses the Open Responses event sequence and the same `[DONE]`.

## Factory / agentic path

Public chat stays grounded: Ground sets the system prompt, a caller system
turn is dropped, and `tools` / `tool_choice` are refused with 403
`agentic_scope_required`. The factory path (#429) is the same
`POST /v1/chat/completions`, opened only when the data-scope gate has already
chosen `platform` and the caller is authorised:

- `X-Shamwari-Channel: factory` (the Factory Worker stamps this), or
- an API key whose verify response lists `factory:run` or `agents:build`.

On that path the gateway forwards `tools`, `tool_choice` and `stream`
(including SSE `tool_calls` deltas), keeps the caller's system prompt rather
than Ground's, still runs authentication, quota, `resolveScope` and the
own-information rule first, and stores no conversation document. A question
that needs the person's own information is still the extractive rung: no
model, no tools. `/v1/responses` still refuses tools.

## Idempotent requests and the compact envelope

Two opt-ins on `/v1/chat/completions` for callers on weak networks, where a
request is often retried and every byte is paid for.

**`Idempotency-Key`** (1 to 64 of `A-Za-z0-9_.:-`; otherwise 400
`invalid_idempotency_key`). A retry with the same key and the same request
returns the stored answer with `Idempotent-Replayed: true` and runs no Ground,
no inference and no usage event. The same key with a different request
(messages, model, scope, mode, reach or format) is a 422
`idempotency_key_reuse`. A request still running is a 409 `request_in_progress`
with `Retry-After`. Only a 200 is stored; a failure is released so the retry
runs. Keys are scoped to the calling entity. A replay skips the quota check (the
caller already earned that answer), and a degraded answer (every inference path
failed, Ground answered) is not stored, so the retry can get a proper one.

- It fails open: a KV error is logged and the request runs unprotected. It is
  best-effort, not exactly-once. It uses the existing KV namespace, which
  is eventually consistent, so two simultaneous first attempts in different
  locations can both run. It stops the common retry; it does not make billing
  exact. For that the sink must also dedupe on the request id.
- What is stored is the response body for ten minutes, under a hash of the key.
  **Personal scope stores nothing**: it is refused before this code runs, and a
  stored answer would be a second copy of the user's data outside their pod.

**`"format": "compact"`** (minified; on r0 the labels are plain ASCII) returns
`{id, answer, cites: [{n, label, url?}], scope, via, truncated, degraded}`
instead of the OpenAI-shaped body. Every channel adapter reads this one shape.
An unknown format is a 400 `invalid_format`. It is applied last, so the
extractive rung and a replay agree with the inference rung.

## Open Responses: `/v1/responses`

`POST /v1/responses` speaks [Open Responses](https://www.openresponses.org),
pinned to the dated specification **2026-04-24**
(`src/specifications/2026-04-24.mdx` and `public/openapi/2026-04-24/openapi.json`
in `openresponses/openresponses`; shamwari#291, "Model wire shape"). It is a
translator, not a second chat path: `src/responses.ts` turns the request into a
chat request and calls `/v1/chat/completions` in-process with the caller's own
`Authorization`, as the channel adapters do. Auth, quota, the scope gate and the
own-information rule (rule 1), provenance and training consent (rule 2),
idempotency, metering and usage events and the Ground citations are therefore
the chat endpoint's, unchanged. `test/responses.test.ts` sends the same question
both ways and asserts the provider calls, Core calls and stored rows are the
same.

```bash
curl localhost:8787/v1/responses \
  -H "Authorization: Bearer sk_shamwari_..." -H "Content-Type: application/json" \
  -d '{"model":"shamwari","input":"What does section 56 of the Constitution say?"}'
```

**Request.** `input` is a string (one user turn) or an array of `message` items:
`user` content as a string or `input_text` parts (joined with a newline),
`assistant` content as a string or `output_text` parts. `model` is passed to the
router as on the chat endpoint. `metadata` (at most 16 string pairs) is checked
and echoed, never stored. `truncation` (`auto` or `disabled`; nothing is
truncated here), `tool_choice` `auto` or `none` with no tools, `store: false`,
`stream` (`true` or `false`), `parallel_tool_calls`, `max_tool_calls`, `safety_identifier`
and `prompt_cache_key` are accepted and echoed. Shamwari's own request fields
`scope`, `reach` and `mode` are forwarded exactly as on the chat endpoint: an
explicit `"scope": "personal"` is the same 409.

**Response.** A `ResponseResource` with every field the 2026-04-24 schema
requires: `id` (`resp_...`, derived from the chat request id, so an idempotent
replay is the same id), `object: "response"`, `status`, `output` (one assistant
`message` item with one `output_text` part), `usage` (input, output and total
tokens), and the request's echoed settings. An answer cut off by the token
budget is an `incomplete` item in an `incomplete` response, with
`incomplete_details.reason: "max_output_tokens"` ("Items are state machines").
The extractive rung answers in the same shape with `model:
"shamwari-extractive"`.

**Citations and provenance** ride in one optional `shamwari` object on the
response, the same object the chat endpoint returns (`citations`, `scope`,
`model_served`, `model_substituted`, `inference_path`,
`answered_without_own_information`, `notice`, ...). This is the spec's
"Extending existing schemas": optional, documented, and no core field changes
meaning. `output_text.annotations` stays empty, because a `url_citation` needs a
character span and a URL, and Ground citations have no span and not always a URL.

**Streaming.** `"stream": true` is accepted. The response is
`Content-Type: text/event-stream`: Open Responses events (`response.created`,
`response.output_text.delta`, `response.completed` or `response.incomplete`)
and a terminal `data: [DONE]`. Errors before the stream starts stay JSON.
`"stream": false` or omitting it is the JSON `ResponseResource` as before.

**Refused, never silently dropped** (400, `invalid_request`,
`code: "unsupported_parameter"` with the `param`): `background: true`,
`previous_response_id` (the spec says a server MUST load it, and nothing is
stored), `store: true`, `conversation`, any `tools`, a `tool_choice` of
`required`, a named function or `allowed_tools` (the spec makes each a MUST the
gateway cannot meet), `instructions` and `system` or `developer` messages
(Ground sets the system prompt; the chat endpoint does not use a caller's
either), `include`, a `text.format` other than `text`, `text.verbosity`,
`reasoning`, `temperature`, `top_p`, `presence_penalty`, `frequency_penalty`,
`max_output_tokens`, a non-zero `top_logprobs`, a `service_tier` other than
`auto` or `default`, and the chat endpoint's `format`. Input items other than
messages (`function_call_output`, `reasoning`, `item_reference`, vendor items)
are `unsupported_input_type`; image, file and video parts are
`unsupported_content_type`.

**Errors** use the spec's shape, `{"error": {"type", "code", "message",
"param"}}`, keeping the chat endpoint's status and code: 401 `invalid_api_key`,
403 `scope_not_permitted_for_key`, 409 `scope_requires_local_inference`, 409
`request_in_progress`, 422 `idempotency_key_reuse` (all `invalid_request`), 429
`quota_exceeded` (`too_many_requests`), 503 `auth_unavailable` or
`ground_unavailable` (`server_error`, with `Retry-After`), and 500
`model_unavailable` (`model_error`) when no inference path answered and Ground
had nothing. CORS is the chat endpoint's (`src/cors.ts`, `CORS_PATHS`).

## Channels: SMS and USSD

`POST /v1/channels/sms` and `POST /v1/channels/ussd` take a message from an
operator and answer in that channel's own limit (459 characters for SMS, three
GSM-7 segments; 182 for a USSD screen), as plain ASCII, with one source line.
They are clients of the gateway, like Mind: the adapter calls
`/v1/chat/completions` in-process with the channel's own key, so quota,
scope, provenance and idempotency are the ones every API caller gets.

- **The operator is verified first.** The body is signed with HMAC-SHA256 in
  `X-Signature`. A bad or missing signature is a 401, and a channel missing
  either secret below is a 503. Nothing is called in either case.
- **Rule 1.** The scope belongs to the adapter (`platform`), never to the
  message, so a person cannot declare `personal`. An adapter that carried it
  would be refused at the adapter, before the chat path, with a short message
  that points to the app. The chat path checks again.
- **The sender is never forwarded.** A phone number is not in the chat
  request, the idempotency key, the stored conversation or a log line; the
  tests scan every outbound call for it. The operator's message id and the text
  are hashed into the idempotency key, so an operator retry is the same answer.
- **Replies are GSM-7 clean.** Accents, the euro sign, emoji and the
  extension characters (`[ ] { } ^ ~ | \\`) are folded or removed, because one of
  them puts the whole message in UCS-2. An answer with no source says so
  ("No source found") rather than going out unsourced, and an extractive answer
  keeps its hedged "Closest source" line.
- **Channel traffic is never training material.** The adapter marks its calls
  with `X-Shamwari-Channel`, and the chat path stores those conversations with
  `trainingEligible: false`. These are people who have not been asked, in the
  channel where they are most likely to type something personal. Whether to
  seek consent is the owner's call.
- **Refusals are logged**, with the status and error code and never the
  sender, so a rotated `CHANNEL_API_KEY` shows up in the log instead of looking
  like a polite "busy" to every user.
- **Known limit:** the placeholder signature covers the body only, so a
  captured signed request can be replayed after the idempotency entry expires.
  A real operator's scheme (usually a timestamp or nonce in the signature)
  replaces `hmacOk` when one is chosen.
- **The wire formats are placeholders** (`{id, from, text}` to `{reply}`;
  `{sessionId, msisdn, input}` to `{message, end}`) until an operator or
  aggregator is chosen. A real one changes `parse` and `render` in
  `src/channels/sms.ts` or `ussd.ts` and nothing else.

Secrets, set by the owner (not in `wrangler.toml`): `CHANNEL_WEBHOOK_SECRET`
(shared with the operator) and `CHANNEL_API_KEY` (a customer-style key for the
entity that pays for the channel).

## Provenance

`licenseClass` is stamped on every conversation and usage event at generation
time. Only `open_weight` may become Shamwari Mind training data; Anthropic and
OpenAI terms bar using their outputs to train competing models. Core rejects
any conversation missing a valid `licenseClass`, and Postgres
`training_examples` carries a CHECK constraint that a restricted row cannot
satisfy.

When premium tier is added, `licenseClass` stays `restricted` in
`src/router.ts`. Do not change it.

## Not in this phase

Semantic caching, premium tier, self-serve billing, Shamwari Mind,
`code.shamwari.ai` sandboxes. Meter usage now and invoice the first ten
customers by hand — you want to be talking to them anyway.

## Opt-in voice transcription (bounded pilot)

[`#21`](https://github.com/shamwari-ai/shamwari/issues/21) implements the next
speech-input slice on the live gateway contract. It is not a WebRTC session;
TURN/SFU and live output remain [#432](https://github.com/shamwari-ai/shamwari/issues/432).
Whisper is a **batch** model; a recorder may present incremental text from
sequential, independently decodable pieces, but must not call it streaming ASR.

`POST /v1/transcribe` accepts the user's own verified WorkOS bearer token
(not an API key), `Content-Type: audio/wav`, and a recording-specific declaration
`X-Shamwari-Audio-Scope: platform` (or `community`) and explicit user opt-in
`X-Shamwari-Audio-Consent: true`. Unknown/missing scope, personal scope, missing
consent, or nonmatching key grants are refused before audio is read; the
server fixes the effective scope from the granted scopes and checks it again
at the provider. The client must obtain that opt-in before any bytes leave the
device, never enable it for personal-scope skills or private speech, and retain
local recording only otherwise. The gateway cannot independently classify raw
speech without inference: consent is not a classifier or permission to send
personal information. This is a restricted pilot, disabled by default.

Use canonical RIFF/WAVE PCM signed 16-bit mono, 8–48 kHz, at most 15 seconds
and 1,440,044 bytes. The server checks actual headers, data length and duration;
metadata, compressed codecs, trailing bytes and arbitrary uploads are not
accepted. Send sequential nonoverlapping independent WAV clips (e.g. 10 s each),
not MediaRecorder timeslices that lack a header, and assemble text in order.
The server does not retain audio or results; it uses the direct Cloudflare
Workers AI binding (no AI Gateway cache or prompt logging) with fixed
[`@cf/openai/whisper-large-v3-turbo`](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo),
whose published model card states zero data retention and batch support.
Response: `{text, model, scope, trainable:false}`. Empty text is valid silence.
Transcription does not publish a chat message or authorize training; consent
to speak does not imply consent to submit or train on the text.

The existing edge rate limiters use distinct `voice:<person>` and `voice`
keys for this feature (6 clips/person/minute and 9 total per location/minute,
not a global budget guarantee). Missing/broken counters fail closed.
The body is time/size bounded, model wait is capped, and there is no automatic
retry/fallback. Aborting before dispatch stops the request; aborting during
inference discards the output if detected, but the Workers AI binding has no
guaranteed provider-side cancellation, so a dispatched call may still cost.
The UI must ignore stale responses from discarded/changed recordings.
Metrics record route/status/latency only (fixed model id on success);
no transcript body is cloned or read for metrics. Successful and error
responses are not cached.

`VOICE_TRANSCRIPTION` defaults to `off`. A scoped owner-approved rollout may
enable a comma-separated `sha256:<canonical person id digest>` allowlist; `on`
is broad release and must be separately qualified. No live language benchmark
or real speech-model call was used for the local tests. Verify actual
Shona/Ndebele accuracy, device microphone lifecycle, model latency/cost and
privacy approval before broad release. No claim of personal/local ASR.
