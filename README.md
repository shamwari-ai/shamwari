<div align="center">

# Shamwari AI

**Research Preview — an AI companion for life, work and building in Africa and emerging markets.**

Built in Zimbabwe. Community pillar of the Bundu Ecosystem.
Shona for _"friend"_ — _"A friend that serves; a friend that does not control."_

[![CI](https://github.com/shamwari-ai/shamwari/actions/workflows/ci.yml/badge.svg)](https://github.com/shamwari-ai/shamwari/actions/workflows/ci.yml)
[![Lint](https://github.com/shamwari-ai/shamwari/actions/workflows/lint.yml/badge.svg)](https://github.com/shamwari-ai/shamwari/actions/workflows/lint.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://www.apache.org/licenses/LICENSE-2.0)
[![Status: Research Preview](https://img.shields.io/badge/status-research%20preview-orange)](#where-this-actually-is-right-now)
[![Contributions welcome](https://img.shields.io/badge/contributions-welcome-brightgreen)](#contributing)

**Live:** [shamwari.ai](https://shamwari.ai) · **Docs:** [docs.shamwari.ai](https://docs.shamwari.ai) · **Contact:** [hello@shamwari.ai](mailto:hello@shamwari.ai)

</div>

---

## Why this exists

Shamwari is a general-purpose AI companion and working platform for Africa and emerging markets, built in Zimbabwe.
Zimbabwe is our first country and proof of the architecture, not its boundary.
The aim is to make AI useful in the places, languages and economic conditions
that general-purpose models often represent poorly.

Shamwari combines conversation, research, projects, persistent agent tasks,
artifacts and building tools with the Nyuchi and Mukoko platform's knowledge
and live services. Agriculture, weather intelligence, news, local places,
trade and the informal economy are central; law and civic information are
one early proof of retrieval with citation and effective dates.

Our knowledge and training programme prioritises African languages,
code-switching, local knowledge, low-bandwidth access and emerging-market
realities. Weather and time-sensitive facts must come from actual sources,
not a model's memory. Coverage and released functionality are verified
separately; where evidence is unavailable, Shamwari says so.

See [Product direction](./docs/product-positioning.md) for the canonical
product, source and evaluation requirements.

Shamwari is a research preview, not a general-availability release. Features,
models and integrations may change or be incomplete. Check important answers
and the [product status](https://www.shamwari.ai/project/) before relying on
them. Published releases and verified production availability are separate.

## Two rules, enforced twice each

**1. Your own data never reaches a third-party model.** Shamwari's world is
three data scopes, not deployment tiers — `personal` (your own data),
`community` (anonymised platform data), `platform` (base shared knowledge).
Personal-scope content is never sent to Cloud inference, full stop. Not a
policy, not a checkbox — a `409` if a request tries. Checked twice
independently (once at the edge, once authoritatively before any
provider I/O), because a single check is one bug away from a leak, and this
leak is a broken promise, not a bug ticket.

**2. Only open-weight output trains Shamwari Mind.** Anthropic's and
OpenAI's terms bar using their outputs to train a competing model. Every
model Shamwari routes to for training-data generation is checked against
that — resolved from what actually served the request, not from what was
merely asked for, because a proxy substituting models behind your back is a
real failure mode this codebase has already hit and fixed once.

Read [`AGENTS.md`](./AGENTS.md) for where each rule is enforced and tested,
and for the repo's build, test, branch and commit conventions. The comments
in the files it names carry the line-level reasoning and the defects each
rule's _second_ check exists because of.

## The three layers

|            | What it is                                                                                                                    | Where your data goes                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| **Mind**   | An on-device, open-weight model, distilled and quantized to run on modest hardware                                            | Never leaves the device                                |
| **Ground** | Regional knowledge, public data and live platform facts with sources and dates                                                | Retrieval only; personal scope stays protected         |
| **Cloud**  | Multi-provider routed inference for community/platform-scope questions, degrading gracefully if any single provider goes down | Community and platform scope only — **never personal** |

Mind is not a someday feature bolted onto a chatbot — if personal-scope
data can never reach Cloud, and personal-scope data is what makes a
companion feel like _your_ companion, then Mind **is** the product. Cloud
is the general-knowledge fallback.

Both Mind and its training corpus are meant to be genuinely open — weights,
data recipe, and eval suite, all publishable, released through Bundu
Foundation (a Zimbabwe CLG) rather than sold. "We train Shamwari Mind. We
route Shamwari Cloud."

## Where this actually is right now

The [workspace](https://shamwari.ai/chat/) is available for testing and use.
Consult the [product status](https://www.shamwari.ai/project/),
[release history](https://github.com/shamwari-ai/shamwari/releases) and
[engineering issues](https://github.com/shamwari-ai/shamwari/issues) for
feature-specific evidence; an implementation or release is not proof of
a successful production path.

- Site and canonical docs source: `site/` and `docs-site/`; retiring the
  previous docs repository depends on verified docs-domain cutover.
- Chat, projects, tasks, artifacts and Factory are one workspace under
  active development. Signed-in persistence and full execution have their
  own acceptance gates.
- The private live Worker includes weather, places, events and news
  adapters. The official Mukoko Weather MCP is also declared in the plugin
  manifests. Service-binding MCP invocation and end-to-end coverage must
  be verified, not inferred from those declarations.
- Core and gateway are migrating to Rust; Cloudflare is the target, with
  data access behind the Nyuchi Servers API. Verify cutover and health
  against the deployed services.
- Mind is in development; training, evaluation and released weights are
  separate milestones.

## Quickstart

The commands below are for the legacy local Python/TypeScript compatibility
components; consult the current service READMEs for the Rust/Cloudflare path.
Do not provision old production infrastructure from this example.

```bash
# 1. Shamwari Core
cd core
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env      # fill in
uvicorn main:app --host 0.0.0.0 --port 8000
curl localhost:8000/health

# 2. Fill Ground — see what's ingestible and licensed
python ingest_ground.py --list
python ingest_ground.py --source "Constitution of Zimbabwe" \
  --file ./constitution-2013.txt \
  --title "Constitution of Zimbabwe Amendment (No. 20) Act 2013" \
  --slug constitution-2013 --effective-from 2013-05-22 --dataset zw-law-v1

# 3. Gateway
cd ../gateway
npm install
wrangler kv namespace create AUTH_CACHE     # paste id into wrangler.jsonc
wrangler queues create shamwari-sink
wrangler queues create shamwari-sink-dlq
cp .dev.vars.example .dev.vars              # fill in
npm run typecheck && npm run dev

# 4. Verify the scope gate actually gates
curl localhost:8787/v1/chat/completions \
  -H "Authorization: Bearer sk_shamwari_..." -H "Content-Type: application/json" \
  -d '{"scope":"personal","messages":[{"role":"user","content":"what did I spend last month"}]}'
# → 409, every time MIND_AVAILABLE=false. That response is the whole point of rule 1.
```

This repo ships [Graft](https://github.com/trailhq/Graft) pre-wired for
Claude Code — a coding agent working here starts with a real map of the
codebase instead of grepping cold. If you use a different agent, `graft
init --agents <yours>` wires it in.

## Official plugin and MCP servers

The repository is the Shamwari plugin. Manifests live in
[`.cursor-plugin/plugin.json`](./.cursor-plugin/plugin.json) and
[`.claude-plugin/plugin.json`](./.claude-plugin/plugin.json). Skills load
from [`skills/`](./skills/). MCP servers are the six first-party public-bundle
endpoints:

| Server         | URL                              | Auth  |
| -------------- | -------------------------------- | ----- |
| Kweli          | `https://kweli.mukoko.com/mcp`   | none  |
| Mukoko News    | `https://news.mukoko.com/mcp`    | none  |
| Mukoko Weather | `https://weather.mukoko.com/mcp` | none  |
| Mukoko Events  | `https://events.mukoko.com/mcp`  | OAuth |
| Mzizi          | `https://mcp.mzizi.dev/mcp`      | none  |
| Shamwari Docs  | `https://docs.shamwari.ai/mcp`   | none  |

Validate the manifests with `node scripts/validate-plugin.mjs`.

The [plugin marketplace](https://github.com/shamwari-ai/marketplace) also
includes reviewed skills-only packages and adaptations of third-party free
plugins. See [Plugin sources and permissions](./docs/plugin-sources-and-permissions.md)
for attribution, formats, permissions and current limitations.

### Cursor

1. Open **Customize → Plugins**.
2. Add a marketplace from `https://github.com/shamwari-ai/shamwari`, or
   import this repository.
3. Install the `shamwari` plugin.

For a local checkout, copy or symlink the repo into
`~/.cursor/plugins/local/shamwari` and reload the window.

### Claude Code

```
/plugin marketplace add shamwari-ai/shamwari
/plugin install shamwari@shamwari
```

Mukoko Events prompts for OAuth on first use.

GitHub for customers is linked in Shamwari, using the person’s own account
and explicitly selected project repositories. The enterprise review MCP
(`https://github.shamwari.ai/mcp`) is reserved for authorized internal
operators. It is not included in this public plugin.

### OpenCode

Install the skills from this repository, then add each MCP server:

```bash
npx skills add shamwari-ai/shamwari -a opencode -g

opencode mcp add kweli --global --url https://kweli.mukoko.com/mcp
opencode mcp add mukoko-news --global --url https://news.mukoko.com/mcp
opencode mcp add mukoko-weather --global --url https://weather.mukoko.com/mcp
opencode mcp add mukoko-events --global --url https://events.mukoko.com/mcp
opencode mcp add mzizi --global --url https://mcp.mzizi.dev/mcp
opencode mcp add shamwari-docs --global --url https://docs.shamwari.ai/mcp
```

If a server lists `needs authentication`, run `/mcps` and sign in.

## Ecosystem

The working code is in this repository, split into Workers so that each part can
fail, and be released, without the others ([`workers/`](./workers/README.md)).
Some parts will move to repositories of their own, one at a time:
[`docs/repo-split.md`](./docs/repo-split.md) has the order and the reasons.

| Repo                                                                                                                           | What it is                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| [`github-app`](https://github.com/shamwari-ai/github-app)                                                                      | Shamwari for GitHub                                                                    |
| [`shamwari-platform`](https://github.com/shamwari-ai/shamwari-platform)                                                        | [admin.shamwari.ai](https://admin.shamwari.ai), where people manage their own entities |
| [`docs`](https://github.com/shamwari-ai/docs)                                                                                  | [docs.shamwari.ai](https://docs.shamwari.ai)                                           |
| [`.github`](https://github.com/shamwari-ai/.github)                                                                            | org defaults, reusable workflows, rulesets                                             |
| [`shamwari-mind`](https://github.com/shamwari-ai/shamwari-mind)                                                                | African-language training pipeline and evaluation harness                              |
| [`shamwari-sandbox`](https://github.com/shamwari-ai/shamwari-sandbox)                                                          | `code.shamwari.ai`, the Rust execution host, a scaffold                                |
| [`shamwari-gateway`](https://github.com/shamwari-ai/shamwari-gateway)                                                          | Rust edge gateway; verify parity and production cutover                                |
| [`shamwari-web`](https://github.com/shamwari-ai/shamwari-web), [`shamwari-core`](https://github.com/shamwari-ai/shamwari-core) | web extraction and Rust Core; see their current repositories                           |

## Contributing

This project needs more than pull requests, and that's part of what makes
it worth joining early:

- **Code** — `gateway/` (TypeScript, Cloudflare Workers), `core/` (Python,
  FastAPI), corpus ingestion tooling. Start with [`AGENTS.md`](./AGENTS.md)
  and the per-directory READMEs; both rules above have tests you should
  read before you touch the files they cover.
- **Corpus review** — high-value agricultural, local knowledge, language and civic
  sources are blocked purely on licence review, not engineering. If you can
  read a licence and tell us whether it permits reuse, that unblocks real
  content faster than a code change would. See the source table in
  `docs/ground-ingest.md` and the corpus section of `docs/launch-plan.md`.
- **Language and annotation** — African-language fluency and code-switching are core to this work;
  Shona and Ndebele are the first languages for review. Shamwari Mind's training
  data is human-corrected, by design and by necessity — that correction
  work is the irreplaceable asset this project is built on, not a
  footnote to it.

Before your first PR: read [`AGENTS.md`](./AGENTS.md) (the two rules, how to
build and test, which branch to target, how to write commits), and this org's
[contribution guidelines](https://github.com/shamwari-ai/.github/blob/main/CONTRIBUTING.md)
and [code of conduct](https://github.com/shamwari-ai/.github/blob/main/CODE_OF_CONDUCT.md).
Questions before that? [hello@shamwari.ai](mailto:hello@shamwari.ai).

## Repo map

```
AGENTS.md                      the two rules, build/test commands, branch and commit conventions
LICENSE  NOTICE                Apache-2.0; third-party model and corpus terms
.cursor-plugin/  .claude-plugin/  official plugin manifests for Cursor and Claude Code
mcp.json  plugin.json          portable MCP list and Agent Plugins manifest
skills/                        canonical Agent Skills and the @shamwari/skills package
.github/workflows/ci.yml       gateway types + tests, Core imports, secret scan, plugin validation
docs/architecture-and-gtm.md   product architecture + go-to-market
docs/repo-split.md             which parts get their own repository, and when
docs/desired-cloudflare-state.md  what should exist in the CF account
docs/scaling-and-memory.md     surfaces, Durable Objects, sandboxes, memory
docs/workers-ai-models.md      verified provider slugs and model ids

docs-site/                     canonical public documentation, Astro + MDX

site/                          shamwari.ai — site and chat workspace

gateway/                       Cloudflare Workers, TypeScript
  src/scope.ts                 the scope gate — read this first
  src/router.ts                tier routing, licenseClass assignment
  src/gateway.ts               AI Gateway with three-step degradation
  src/ground.ts                retrieval via Core
  src/auth.ts                  KV cache + Core verification
  src/sink.ts                  queue consumer → Core
  src/index.ts                 fetch + queue handlers

core/                          FastAPI, runs on Nyuchi infrastructure
  main.py                      owns Mongo · Ground · auth · scope enforcement
  ingest_ground.py             corpus ingestion, heading-aware chunking

workers/core/                  Shamwari Core on Cloudflare: a private Worker, record saving first

db/supabase/                   reference SQL (not run by Core)
db/mongodb/                    reference only — live cluster differs
scripts/                       generator for the gateway, kept for reference
```

## Before deploying to production

- [ ] Verify provider slugs in `gateway/src/router.ts` against the current
      AI Gateway provider list
- [ ] Set a **spend limit** in the AI Gateway dashboard — cheapest insurance available
- [ ] Enable exact-match caching
- [ ] Read the GLM-5.3 LICENSE file directly, not a summary of it
      (<https://huggingface.co/zai-org/GLM-5.3/raw/main/LICENSE>)
- [ ] Confirm ZimLII's licence terms and flip `is_approved` if they permit reuse
- [ ] Schedule a monthly game-day: break the AI Gateway credential and confirm
      the direct and Workers AI fallbacks still answer

## Licence

Platform code: [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)
(`LICENSE`). Shamwari Mind: open weights, Apache-2.0 base.

Third-party model terms and per-source corpus licences are in `NOTICE`.
They are not covered by ours, and Ground eligibility is not training
eligibility.

Shamwari Cloud routes to third-party open-weight and commercial models. It is
**not** "fully open source" — say "open weights". See the Language section
of `AGENTS.md`.

© Bundu Foundation. Shamwari is Bundu Foundation IP, sold commercially under
Nyuchi Africa.
