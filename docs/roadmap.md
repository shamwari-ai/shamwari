# Roadmap: the `shamwari-ai` org, and the API gateway build-out

> **Current direction (30 December 2026):** [Product direction](./product-positioning.md)
> supersedes geographic and law-first positioning in this dated record.
> Zimbabwe is the first country, not the product boundary. Deployment,
> corpus, commercial and architecture states below are historical unless
> independently verified.

Tracking: #103. Companion pages: `docs/launch-plan.md` (the 2026-10-31 launch
plan and its recorded decisions), `docs/repo-split.md` (the monorepo extraction
plan). Written 2026-12-26.

The 2026-12-27 product direction and release ordering is recorded in
[Workspace convergence](./workspace-convergence.md). It builds on this audit;
issue and deployment states below are the dated snapshot, not current claims.

**How to read this.** This page is the current map. `docs/launch-plan.md` is
kept as the launch record: its tables still describe 2026-10-31, and several of
those rows have moved since. Facts about this repo were checked on `main`
(`e144196`) and, where marked, live that day. Facts about other repos
(`nyuchi/nyuchi-servers-api`, `shamwari-ai/github-app`, the scaffold repos) are
read from those repos' own files and issues. Numbers stay unmeasured until
measured. Nothing on this page is deployed, released or paid for by writing it.

The two rules in `AGENTS.md` still govern every row below. Personal-layer
content never reaches a third-party inference provider. Only open-weight
output may train Shamwari Mind, and storing is not consent.

## 1. Four-layer org architecture

The working code lives in this monorepo (`shamwari-ai/shamwari`). Which parts
move to repositories of their own, and when, is in `docs/repo-split.md`. The
four layers below are how the org is arranged today.

### Products

What a person opens.

| Piece                   | Where it lives     | State on 2026-12-26                                                                                                                                                                        |
| ----------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Marketing site and Chat | `shamwari/site`    | `www.shamwari.ai` is the marketing site. Chat is at `shamwari.ai/chat/` (`docs/domains-and-deploy.md`). Live check: `www.shamwari.ai` answered 200; `/chat/` redirected to Mukoko sign-in. |
| Mobile app              | `shamwari/mobile`  | Expo SDK 59 chat (R1). Talks only to `api.shamwari.ai`. Markdown, multi-turn history and copy/share are #421.                                                                              |
| Apex extraction target  | `shamwari-web`     | Scaffold. Its own README says the live site is still built from `shamwari/site`.                                                                                                           |
| Public docs             | `shamwari-ai/docs` | Mintlify, live at `docs.shamwari.ai` (checked 2026-12-26, HTTP 200). `shamwari/docs-site` is the stale Astro mirror; retiring it is #23.                                                   |

### Backend

What holds state and authoritative checks.

| Piece                | Where it lives                                                            | State on 2026-12-26                                                                                                                                                                                                                                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Core                 | `shamwari/core`                                                           | Python / FastAPI. Deploy target is Fly app `shamwari-core` (`core/fly.toml`). The gateway's `CORE_URL` is `https://shamwari-core.fly.dev`. Core holds no database login; it reaches Ground through `/v1/shamwari/*`. A TLS handshake to that host and to `core.shamwari.ai` failed from this session (`SSL_ERROR_SYSCALL`); treat Core's live health as unverified here. |
| Reference schema     | `shamwari/db`                                                             | SQL and Mongo setup. Not run by Core. Travels with Core if that extraction happens (`docs/repo-split.md`).                                                                                                                                                                                                                                                               |
| Factory              | `shamwari/factory`                                                        | OpenCode per person in a Cloudflare Container (#330). Built and tested, not live (`docs/factory.md`).                                                                                                                                                                                                                                                                    |
| Unmigrated scaffolds | `shamwari-core`, `shamwari-mind`, `shamwari-platform`, `shamwari-sandbox` | Repos exist. Working Core code is still `shamwari/core`. Mind, the customer console and the sandbox host are not extracted.                                                                                                                                                                                                                                              |

### Services

What answers an API call.

| Piece              | Where it lives              | State on 2026-12-26                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live edge gateway  | `shamwari/gateway`          | TypeScript on Cloudflare Workers. Live at `https://api.shamwari.ai` (`/health` answered `ok`, `mind: false`). Routes today: `/health`, `/v1/models`, `/v1/ground/context`, `/v1/chat/completions`, `/v1/responses`, `/v1/channels/sms`, `/v1/channels/ussd`. `GET /v1/usage` is still missing (#106, #61).                                                                                                                                                                                                                       |
| Rust parity port   | `shamwari-gateway`          | The extracted gateway repo, now a Rust port of the TypeScript Worker. Cutover is #66 and `shamwari-ai/shamwari-gateway#26` (open; queue and cron stay unbound until cutover).                                                                                                                                                                                                                                                                                                                                                    |
| GitHub App and MCP | `shamwari-ai/github-app`    | Reviews pull requests and triages issues. Live check: `https://github.shamwari.ai/health` answered `{"status":"ok","server":"shamwari-github-mcp"}`. GLM-5.3 review settings are `shamwari-ai/github-app#59`.                                                                                                                                                                                                                                                                                                                    |
| Servers API        | `nyuchi/nyuchi-servers-api` | External dependency, not a `shamwari-ai` repo. Now exposes `POST /v1/shamwari/ground/search` (and `GET /v1/shamwari/guardrails`) — see that repo's `docs/shamwari-ground.md`. Shamwari has not cut over: `gateway/wrangler.jsonc` still has `SERVERS_API_ENABLED: "false"`, and `core/fly.toml` still leaves `SERVERS_API_URL` unset, so Core still uses the Nyuchi API client. Tracking: #266. The Core `fly.toml` change is draft #287, held until the Servers API internal listener is on. Key and usage cutover remains #91. |

### Supportive / infra

What the other layers share.

| Piece           | Where it lives          | State on 2026-12-26                                                                          |
| --------------- | ----------------------- | -------------------------------------------------------------------------------------------- |
| Org defaults    | `shamwari-ai/.github`   | Contribution rules, reusable workflows, rulesets.                                            |
| Design notes    | `shamwari/docs`         | This directory. Public architecture pages for `docs.shamwari.ai` live in `shamwari-ai/docs`. |
| Scripts         | `shamwari/scripts`      | `e2e.sh` (Worker against real Core) and generators.                                          |
| Catalog entries | `shamwari/integrations` | Entries for outside catalogs (models.dev). Not to be submitted: no public Shamwari API.      |

```
Products          site (/chat/), mobile, shamwari-web (scaffold), shamwari-ai/docs
       │
Services          shamwari/gateway  ── live TS edge at api.shamwari.ai
                  shamwari-gateway  ── Rust parity (#66, shamwari-gateway#26)
                  github-app        ── github.shamwari.ai
                  nyuchi-servers-api (external) ── Ground search exists; Shamwari flag still off
       │
Backend           shamwari/core (Fly), shamwari/db, shamwari/factory
                  scaffolds: shamwari-core, -mind, -platform, -sandbox
       │
Supportive        shamwari-ai/.github, shamwari/docs, scripts, integrations
```

## 2. API Gateway build-out and audit action plan

Priority order from the 2026-12-26 audit. Each item is an open issue; this
page does not close any of them. Work that touches `gateway/`, `site/` or
`mobile/` belongs on those trees, not in this docs change.

### P0

| Issue | What                                                                 | Why it is first                                                                                                                                                          |
| ----- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #417  | Stream `/v1/chat/completions` and `/v1/responses` end-to-end via SSE | Neither route streams today. `stream: true` is absent in `gateway/src/gateway.ts` and rejected in `gateway/src/responses.ts`. Web chat already has an `onProgress` seam. |
| #423  | Preload `markdown.ts` when an ask starts                             | Fresh threads still import the renderer after the first answer arrives (`site/src/chat/app.ts`). Pair with #417 so the first tokens can paint.                           |

### Critical

| Issue | What                                             | Why                                                                                                                                                                                                          |
| ----- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #418  | Bound AI Gateway retries and add a fetch timeout | All three dynamic-route nodes target `@cf/zai-org/glm-5.3` with cascading timeouts (`30s×2 + 20s×2 + 15s = 115s`), and `post()` in `gateway/src/gateway.ts` has no `AbortSignal.timeout()`.                  |
| #331  | Distinct economy / fallback model                | Cloudflare retired `@cf/zai-org/glm-5.3-flash` on 2026-11-20. `ECONOMY_MODEL` and `STANDARD_MODEL` in `gateway/wrangler.jsonc` are both `@cf/zai-org/glm-5.3` until a cheaper model's licence has been read. |

### High

| Issue                                  | What                                          | Why                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #419                                   | Parallelize `rankOwnSites()`                  | Own-site ranking runs after Ground search and triggers a second `@cf/baai/bge-m3` embedding in series.                                                                                                                                                                                                                        |
| #420                                   | Cap conversation history and embedding inputs | `gateway/src/index.ts` only checks that `messages` is non-empty. Long threads can overflow the context window and run unbounded token cost.                                                                                                                                                                                   |
| #266, #91                              | Servers API Ground search cutover             | The Servers API now serves `POST /v1/shamwari/ground/search`. Shamwari still has `SERVERS_API_ENABLED: "false"` and Core still has `SERVERS_API_URL` unset. Draft #287 is the Core `fly.toml` flip, held until the internal listener is on. #91 is the key-verification and usage-metering seam. The flag flip is owner-only. |
| #106, #61                              | `/v1/usage` and API parity                    | CORS, `/v1/models` and Open Responses exist. `GET /v1/usage` does not. #61 is the developer-platform goal those routes serve.                                                                                                                                                                                                 |
| #66, `shamwari-ai/shamwari-gateway#26` | Rust gateway cutover                          | The TypeScript Worker is what `api.shamwari.ai` serves. The Rust port's last wiring PR is open; cutover moves the route, cron and queue, then soaks.                                                                                                                                                                          |
| #421                                   | Mobile Markdown and multi-turn                | Mobile chat sends only the current question, renders raw Markdown as unselectable text, and lacks Copy/Share, Stop and auto-scroll.                                                                                                                                                                                           |
| `shamwari-ai/github-app#59`            | GitHub App GLM-5.3 review fix                 | Review models still list retired `glm-5.3-flash`, and GLM-5.3 review calls omit `reasoning_effort` and `max_tokens`.                                                                                                                                                                                                          |

### Medium

| Issue                | What                        | Why                                                                                                                                              |
| -------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| #422                 | Ndebele escalation keywords | `gateway/routing-policy.json` has empty Ndebele escalation keywords, so Ndebele queries miss the English/Shona escalation path.                  |
| #23                  | Docs consolidation          | `docs.shamwari.ai` is Mintlify (`shamwari-ai/docs`). `shamwari/docs-site` is still in this repo as a stale mirror.                               |
| `docs/repo-split.md` | Repo untangling             | Agreed 2026-12-29: plugins, projects, artifacts and tasks move one at a time, each when its changes settle. The pages and the gateway stay here. |

## 3. What this page does not change

- Launch decisions recorded in `docs/launch-plan.md` (Core path B, agriculture
  first, WorkOS sign-in, reviewer gate) stand until the owner revises them.
- Rule 1 and Rule 2 stay enforced in the gateway and again in Core.
- Streaming was cut from the original v1 list in `docs/launch-plan.md` §2.
  #417 reopens that cut as a P0 for the live gateway; shipping it is a
  separate change, with tests, on `gateway/` and `site/`.
- The Servers API flag stays off until the owner turns it on.
